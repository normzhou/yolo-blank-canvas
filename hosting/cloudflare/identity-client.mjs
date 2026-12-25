import * as oauth from './oauth4webapi.mjs';
export const ISSUER = 'https://login.yolo-dev.ai';
const server = {issuer:ISSUER,authorization_endpoint:ISSUER+'/api/auth/oauth2/authorize',
  token_endpoint:ISSUER+'/api/auth/oauth2/token',jwks_uri:ISSUER+'/api/auth/jwks',
  authorization_response_iss_parameter_supported:true,id_token_signing_alg_values_supported:['RS256']};
const prefix='/auth/yolo/';
const SESSION_IDLE_MS=7*24*60*60*1000;
const SESSION_ABSOLUTE_MS=30*24*60*60*1000;
const SESSION_REFRESH_MS=60*60*1000;
const encoder=new TextEncoder();
export class InvalidLogin extends Error {}
export class IdentityUnavailable extends Error {}
const invalid=()=>{throw new InvalidLogin();};
export async function hash(value){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(value))),n=>n.toString(16).padStart(2,'0')).join('');}
const handle=()=>oauth.generateRandomState();
const validHandle=value=>/^[A-Za-z0-9_-]{43}$/.test(value || '');
export function configuration(env){
  const origin=new URL(env.PUBLIC_ORIGIN),app=origin.hostname.split('.')[0];
  if(env.CLIENT_IDENTITY_ENABLED!=='true'||origin.origin!==`https://${app}.yolo-dev.ai`||
    !/^[a-z](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(app)||origin.pathname!=='/'||origin.search||origin.hash||origin.username||origin.password||
    !env.APP_DB||typeof env.APP_DB.prepare!=='function'||typeof env.APP_DB.batch!=='function')throw new IdentityUnavailable();
  return {origin:origin.origin,app,client:{client_id:'yolo-'+app,id_token_signed_response_alg:'RS256',[oauth.clockTolerance]:0},
    redirect:origin.origin+prefix+'callback',sessionCookie:`__Host-yolo-${app}-session`,loginCookie:`__Host-yolo-${app}-login`};
}
function cookie(request,name){
  const found=(request.headers.get('cookie')||'').split(';').map(v=>v.trim()).filter(v=>v.split('=')[0]===name);
  if(found.length>1)invalid();
  if(!found.length)return null;
  const value=found[0].slice(name.length+1);return validHandle(value)?value:null;
}
function displayProfile(value) {
  if(typeof value==='string'){try{value=JSON.parse(value);}catch{return undefined;}}
  if(!value||typeof value!=='object'||Array.isArray(value))return undefined;
  const result={};
  for(const key of ['name','givenName','familyName'])if(typeof value[key]==='string'&&value[key].length<=200){const text=value[key].replace(/[\u0000-\u001f\u007f]/g,'').trim();if(text)result[key]=text;}
  if(typeof value.picture==='string'&&value.picture.length<=2048)try{const url=new URL(value.picture);if(url.protocol==='https:'&&!url.username&&!url.password)result.picture=url.href;}catch{}
  return Object.keys(result).length?result:undefined;
}
function setCookie(name,value,seconds){return `${name}=${value}; Max-Age=${seconds}; Path=/; Secure; HttpOnly; SameSite=Lax`;}
export function secured(response,sessionCookie){
  const headers=new Headers(response.headers);headers.set('cache-control','private, no-store');headers.set('referrer-policy','same-origin');headers.set('x-content-type-options','nosniff');
  for(const key of [...headers.keys()])if(/^access-control-|^x-yolo-|^cf-access-/i.test(key))headers.delete(key);
  if(sessionCookie&&response.status!==101)headers.append('set-cookie',sessionCookie);
  return new Response(response.body,{status:response.status,headers,...(response.webSocket?{webSocket:response.webSocket}:{})});
}
function result(status,body,headers={}){return secured(new Response(body,{status,headers}));}
async function limitedFetch(url,options){
  if(![server.token_endpoint,server.jwks_uri].includes(String(url)))throw new IdentityUnavailable();
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);
  try{
    const response=await fetch(url,{...options,signal:controller.signal,redirect:'manual'});
    if(response.status>=500||response.status>=300&&response.status<400)throw new IdentityUnavailable();
    const reader=response.body?.getReader(),chunks=[];let length=0;
    if(reader)try{for(;;){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>65536)throw new IdentityUnavailable();chunks.push(value);}}finally{reader.releaseLock();}
    const raw=new Uint8Array(length);let offset=0;for(const value of chunks){raw.set(value,offset);offset+=value.length;}
    return new Response(raw,{status:response.status,headers:response.headers});
  }catch(error){controller.abort();if(error instanceof IdentityUnavailable)throw error;throw new IdentityUnavailable();}
  finally{clearTimeout(timer);}
}
const network = {[oauth.customFetch]:limitedFetch};
async function session(request,env,config,allowRefresh=true){
  const raw=cookie(request,config.sessionCookie);if(!raw)return {identity:null,expires:null};
  const key=await hash(raw),now=Date.now();
  const row=await env.APP_DB.prepare('SELECT * FROM app_session WHERE handle_hash=? AND app=?').bind(key,config.app).first();
  if(!row)return {identity:null,expires:null};
  if(!Number.isSafeInteger(row.expires)||!Number.isSafeInteger(row.issued)||
    row.expires<=row.issued||row.expires-row.issued>SESSION_ABSOLUTE_MS||
    row.issued>now||row.expires-now>SESSION_IDLE_MS+1000||
    typeof row.subject!=='string'||!row.subject||typeof row.email!=='string'||!row.email)throw new IdentityUnavailable();
  if(row.expires<=now){
    await env.APP_DB.prepare('DELETE FROM app_session WHERE handle_hash=? AND app=?').bind(key,config.app).run();
    return {identity:null,expires:null};
  }
  let expires=row.expires,refreshCookie;
  if(allowRefresh){
    const nextExpires=Math.min(now+SESSION_IDLE_MS,row.issued+SESSION_ABSOLUTE_MS);
    if(nextExpires-row.expires>=SESSION_REFRESH_MS){
      const updated=await env.APP_DB.prepare(
        'UPDATE app_session SET expires=? WHERE handle_hash=? AND app=? AND issued=? AND expires=?'
      ).bind(nextExpires,key,config.app,row.issued,row.expires).run();
      if(updated?.meta?.changes===1){
        expires=nextExpires;
        refreshCookie=setCookie(config.sessionCookie,raw,Math.max(1,Math.ceil((nextExpires-now)/1000)));
      }
    }
  }
  const profile=env.CLIENT_PROFILE_ENABLED==='true'?displayProfile(row.profile):undefined;
  return {identity:{issuer:ISSUER,subject:row.subject,email:row.email,emailVerified:true},expires,...(profile?{profile}:{}),...(refreshCookie?{setCookie:refreshCookie}:{})};
}
async function callback(request,env,config){
  const url=new URL(request.url),params=url.searchParams;
  if(url.search.length>4096||[...params.keys()].some(k=>!['code','state','iss','error','error_description'].includes(k)||params.getAll(k).length!==1))invalid();
  const browser=cookie(request,config.loginCookie),state=params.get('state');if(!browser||!validHandle(state))invalid();
  const row=await env.APP_DB.prepare('DELETE FROM app_login WHERE state_hash=? AND browser_hash=? AND app=? AND expires>? RETURNING *')
    .bind(await hash(state),await hash(browser),config.app,Date.now()).first();
  if(!row)invalid();
  const responseParams=oauth.validateAuthResponse(server,config.client,params,state);
  const response=await oauth.authorizationCodeGrantRequest(server,config.client,oauth.None(),responseParams,config.redirect,row.verifier,network);
  const tokens=await oauth.processAuthorizationCodeResponse(server,config.client,response,{expectedNonce:row.nonce,requireIdToken:true});
  // Claim processing alone uses authenticated TLS. Our accepted contract also
  // requires actual signature verification against the fixed issuer JWKS.
  await oauth.validateApplicationLevelSignature(server,response,network);
  const claims=oauth.getValidatedIdTokenClaims(tokens),now=Math.floor(Date.now()/1000);
  if(!claims||claims.iss!==ISSUER||claims.aud!==config.client.client_id||claims.email_verified!==true||
    typeof claims.sub!=='string'||!claims.sub||typeof claims.email!=='string'||claims.email.length>254||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(claims.email)||!Number.isSafeInteger(claims.iat)||!Number.isSafeInteger(claims.exp)||
    claims.iat>now||claims.exp<=claims.iat||claims.exp-claims.iat>180||claims.iat<now-180||claims.exp<=now)invalid();
  const token=handle(),issued=Date.now(),old=cookie(request,config.sessionCookie);
  const statements=[];
  if(old)statements.push(env.APP_DB.prepare('DELETE FROM app_session WHERE handle_hash=? AND app=?').bind(await hash(old),config.app));
  if(env.CLIENT_PROFILE_ENABLED==='true'){
    const profile=displayProfile({name:claims.name,givenName:claims.given_name,familyName:claims.family_name,picture:claims.picture});
    statements.push(env.APP_DB.prepare('INSERT INTO app_session(handle_hash,app,subject,email,issued,expires,profile) VALUES(?,?,?,?,?,?,?)')
      .bind(await hash(token),config.app,claims.sub,claims.email,issued,issued+SESSION_IDLE_MS,profile?JSON.stringify(profile):null));
  }else statements.push(env.APP_DB.prepare('INSERT INTO app_session(handle_hash,app,subject,email,issued,expires) VALUES(?,?,?,?,?,?)')
    .bind(await hash(token),config.app,claims.sub,claims.email,issued,issued+SESSION_IDLE_MS));
  await env.APP_DB.batch(statements);
  const headers=new Headers({location:config.origin+'/'});headers.append('set-cookie',setCookie(config.sessionCookie,token,SESSION_IDLE_MS/1000));headers.append('set-cookie',setCookie(config.loginCookie,'',0));
  return result(303,null,headers);
}
export async function identify(request,env){
  const config=configuration(env),path=new URL(request.url).pathname;
  try{
    if(path===prefix+'callback'){
      if(request.method!=='GET')return {response:result(405,'Method not allowed')};
      try{return {response:await callback(request,env,config)};}
      catch(error){
        const status=error instanceof InvalidLogin||[oauth.OperationProcessingError,oauth.ResponseBodyError,oauth.AuthorizationResponseError,oauth.UnsupportedOperationError].some(kind=>error instanceof kind)?400:503;
        return {response:result(status,'Login could not be completed',{'set-cookie':setCookie(config.loginCookie,'',0)})};
      }
    }
    const allowRefresh=path!==prefix+'login'&&path!==prefix+'logout'&&request.headers.get('upgrade')?.toLowerCase()!=='websocket';
    const current=await session(request,env,config,allowRefresh);
    if(path===prefix+'login'){
      if(request.method!=='POST'||request.headers.get('origin')!==config.origin)return {response:result(403,'Forbidden')};
      const state=handle(),browser=handle(),nonce=oauth.generateRandomNonce(),verifier=oauth.generateRandomCodeVerifier();
      await env.APP_DB.prepare('INSERT INTO app_login(state_hash,browser_hash,app,verifier,nonce,expires) VALUES(?,?,?,?,?,?)')
        .bind(await hash(state),await hash(browser),config.app,verifier,nonce,Date.now()+300000).run();
      const target=new URL(server.authorization_endpoint);target.search=new URLSearchParams({response_type:'code',client_id:config.client.client_id,redirect_uri:config.redirect,
        scope:env.CLIENT_PROFILE_ENABLED==='true'?'openid email profile':'openid email',state,nonce,code_challenge:await oauth.calculatePKCECodeChallenge(verifier),code_challenge_method:'S256'}).toString();
      return {response:result(303,null,{location:target.href,'set-cookie':setCookie(config.loginCookie,browser,300)})};
    }
    if(path===prefix+'logout'){
      if(request.method!=='POST'||request.headers.get('origin')!==config.origin)return {response:result(403,'Forbidden')};
      const old=cookie(request,config.sessionCookie);if(old)await env.APP_DB.prepare('DELETE FROM app_session WHERE handle_hash=? AND app=?').bind(await hash(old),config.app).run();
      return {response:result(204,null,{'set-cookie':setCookie(config.sessionCookie,'',0)})};
    }
    if(path===prefix+'session'){
      if(request.method!=='GET')return {response:result(405,'Method not allowed')};
      const body={identity:current.identity,expires:current.expires,...(current.profile?{profile:current.profile}:{})};
      return {response:secured(Response.json(body),current.setCookie)};
    }
    if(path.startsWith(prefix))return {response:result(404,'Not found')};
    return {...current,config};
  }catch(error){return {response:result(error instanceof InvalidLogin?400:503,'Identity unavailable')};}
}
