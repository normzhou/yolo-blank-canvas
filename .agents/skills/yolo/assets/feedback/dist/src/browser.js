export { LIBRARY_VERSION } from './version.js';
import { API, UUID } from './contract.js';
import { animateYoloMark, renderMark } from './brand.mjs';
import { accountProfile, accountLabel } from './profile.mjs';
const TRACKING = 'yolo-tracking-v1';
/** Mount only in the supplied root. No API access or write occurs before open(). */
export function mountFeedback(root, options) {
    return createFeedback(root, options, false);
}
/** A complete opt-in launcher. Existing app identity/bridge permissions still apply. */
export function mountFeedbackLauncher(root, options) {
    return createFeedback(root, options, true);
}
function createFeedback(root, options, withLauncher) {
    if (!root || root.childNodes.length || !/^[A-Za-z0-9_-]{1,80}$/.test(options.app.id))
        throw new Error('Provide an empty mount root and a stable app ID.');
    const apiBase = new URL(options.apiBase ?? '/yolo/api/v1', location.href);
    const stylesheet = new URL(options.stylesheet ?? '/yolo/feedback/styles.css', location.href);
    const hostedStyle = options.stylesheet !== undefined && stylesheet.origin === 'https://yolo-dev.ai' && !stylesheet.username && !stylesheet.password && (!stylesheet.search || /^\?retry=\d{1,8}$/.test(stylesheet.search)) && !stylesheet.hash && /^\/feedback\/releases\/\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?\/styles\.css$/.test(stylesheet.pathname);
    if (apiBase.origin !== location.origin || (stylesheet.origin !== location.origin && !hostedStyle) || apiBase.search || apiBase.hash)
        throw new Error('Feedback API must be same-origin; select local or canonical hosted CSS.');
    const tag = 'yolo-feedback-v1';
    if (!customElements.get(tag))
        customElements.define(tag, class extends HTMLElement {
            constructor() { super(); this.attachShadow({ mode: 'open' }); }
        });
    const host = document.createElement(tag), shadow = host.shadowRoot;
    root.append(host);
    shadow.innerHTML = `<link rel="stylesheet"><dialog aria-labelledby="feedback-heading"><header><div><h2 id="feedback-heading">Feedback</h2><div class="account" data-account hidden></div></div><div class="header-actions"><button type="button" class="refresh" data-refresh hidden aria-label="Refresh" title="Check for new replies and status updates"></button><button type="button" class="signout" data-logout hidden>Sign out</button><button type="button" data-close autofocus aria-label="Close feedback">✕</button></div></header><nav hidden aria-label="Feedback navigation"><button type="button" class="back" data-history aria-label="Back to My requests">← My requests</button><button type="button" data-work hidden>Work →</button></nav><p class="notice" role="status" aria-live="polite"></p><section class="signin" hidden aria-labelledby="signin-title">${renderMark({ decorative: true })}<h3 id="signin-title">Good ideas start here.</h3><p data-signin-copy>Sign in to share an idea, report a problem, or pick up a conversation.</p><button class="signin-action" type="button" data-login hidden>Continue with Google</button><button type="button" data-retry hidden>Try again</button><p class="signin-note">A little feedback can set things in motion.</p></section><main></main></dialog>`;
    // Set the fetch mode before href can start a stylesheet request.
    if (stylesheet.origin !== location.origin || hostedStyle)
        shadow.querySelector('link').crossOrigin = 'anonymous';
    shadow.querySelector('link').href = stylesheet.href;
    const dialog = shadow.querySelector('dialog'), main = shadow.querySelector('main'), status = shadow.querySelector('.notice');
    const login = shadow.querySelector('[data-login]'), logout = shadow.querySelector('[data-logout]');
    const entry = shadow.querySelector('.signin'), navigation = shadow.querySelector('nav'), heading = shadow.querySelector('h2');
    const backButton = shadow.querySelector('[data-history]'), workButton = shadow.querySelector('[data-work]');
    const entryTitle = shadow.querySelector('#signin-title'), entryCopy = shadow.querySelector('[data-signin-copy]'), retry = shadow.querySelector('[data-retry]');
    if (options.onLogin)
        login.textContent = 'Sign in';
    let launcher, loginForm;
    let motion;
    const entryMotion = animateYoloMark(entry.querySelector('svg'));
    dialog.id = 'feedback-dialog';
    const icons = {
        refresh: 'M20 7v5h-5M4 17v-5h5M6.1 7a7 7 0 0 1 11.6-1.6L20 8M4 16l2.3 2.6A7 7 0 0 0 17.9 17',
        problem: 'M9 3h6M12 3v4M6 10l-3-2M18 10l3-2M5 15H2M19 15h3M6 20l-3 2M18 20l3 2M8 8h8l2 4v5a6 6 0 0 1-12 0v-5z',
        idea: 'M9 18h6M9 21h6M8 14a6 6 0 1 1 8 0l-1 2H9z',
        question: 'M9.1 8a3 3 0 0 1 5.8 1c0 2-3 2-3 4M12 17v.1M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
        feedback: 'M21 11a8 8 0 0 1-8 8H6l-4 3V11a9 9 0 0 1 18-4M7 10h8M7 14h5',
        arrow: 'M5 12h14M13 6l6 6-6 6',
        public: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M3 12h18M12 3a18 18 0 0 1 0 18 18 18 0 0 1 0-18',
        lock: 'M7 10V7a5 5 0 0 1 10 0v3M5 10h14v11H5zM12 14v3'
    };
    function icon(name) {
        const holder = document.createElement('template');
        holder.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icons[name] ?? icons.feedback}"/></svg>`;
        return holder.content.firstElementChild;
    }
    shadow.querySelector('[data-refresh]').append(icon('refresh'));
    let screenRevision = 0;
    let prefetchTimer, prefetching;
    const prefetched = new Set();
    const cancelPrefetch = () => { clearTimeout(prefetchTimer); prefetchTimer = undefined; };
    function setView(next) {
        cancelPrefetch();
        main.removeAttribute('aria-busy');
        screenRevision++;
        if (next !== view)
            main.scrollTop = 0;
        view = next;
        main.dataset.view = next;
        notice('');
        heading.textContent = next === 'new' ? 'Share feedback' : next === 'requests' ? 'My requests' : next === 'work' ? 'Work' : 'Conversation';
        shadow.querySelector('[data-refresh]').hidden = next === 'new';
        syncNavigation();
    }
    function hasCapability(name) { return !!session && Array.isArray(session.capabilities) && session.capabilities.includes(name); }
    function syncNavigation() {
        const work = hasCapability('work:read');
        navigation.hidden = !session || (view === 'requests' && !work);
        backButton.hidden = view === 'requests';
        workButton.hidden = view !== 'requests' || !work;
    }
    const phaseLabel = (phase) => phase === 'sent' ? 'Submitted' : phase === 'rejected' ? 'Not submitted' : 'Awaiting confirmation';
    function progress(item) {
        if (item.phase !== 'sent')
            return { label: phaseLabel(item.phase), key: item.phase === 'rejected' ? 'rejected' : 'pending' };
        if (item.status === undefined)
            return { label: 'Submitted', key: 'submitted' }; // Older receipt-only backend.
        if (!item.status)
            return { label: 'Status unavailable', key: 'unavailable' };
        const { state, workflow, managed } = item.status;
        const states = { queued: 'Planned', active: 'In progress', waiting: 'Waiting', deferred: 'Postponed' };
        if (!['open', 'closed'].includes(state) || !Array.isArray(workflow) || workflow.length > 1 || workflow.some(v => typeof v !== 'string' || !v.startsWith('yolo:state:') || !Object.hasOwn(states, v.slice(11))) || state === 'closed' && workflow.length || managed === true && state === 'open' && workflow.length !== 1 || managed === false && workflow.length)
            return { label: 'Status needs reconciliation', key: 'unavailable' };
        if (state === 'closed')
            return { label: 'Closed', key: 'closed' };
        const key = workflow[0]?.slice(11);
        return key ? { label: states[key], key } : { label: 'Received', key: 'received' };
    }
    function stamp(created) {
        if (!created || !Number.isFinite(new Date(created).getTime()))
            return document.createTextNode('');
        const t = document.createElement('time');
        t.dateTime = new Date(created).toISOString();
        t.textContent = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(created);
        return t;
    }
    const changeOpen = (open) => {
        launcher?.setAttribute('aria-expanded', String(open));
        options.onOpenChange?.(open);
    };
    const startLogin = options.onLogin ?? (withLauncher ? () => {
        if (!loginForm) {
            loginForm = document.createElement('form');
            loginForm.method = 'post';
            loginForm.action = new URL('/auth/yolo/login', location.origin).href;
            loginForm.target = '_self';
            loginForm.hidden = true;
            shadow.append(loginForm);
        }
        loginForm.submit();
    } : undefined);
    const endSession = options.onLogout ?? (withLauncher ? async () => {
        const response = await fetch(new URL('/auth/yolo/logout', location.origin), {
            method: 'POST', credentials: 'same-origin', redirect: 'error',
            headers: { Origin: location.origin }, signal: AbortSignal.timeout(15000)
        });
        if (response.status !== 204)
            throw new Error('Sign-out could not be confirmed.');
        // The whole app must observe its revoked session, including other private UI.
        location.reload();
    } : undefined);
    let signingOut = false;
    const account = shadow.querySelector('[data-account]');
    function clearAccount() { account.hidden = true; account.replaceChildren(); account.removeAttribute('aria-label'); delete account.dataset.profile; }
    function showAccount(current) {
        const profile = accountProfile(current.viewer);
        if (!profile) {
            clearAccount();
            return;
        }
        const key = JSON.stringify([current.owner, profile]);
        if (account.dataset.profile === key)
            return;
        account.replaceChildren();
        account.dataset.profile = key;
        account.hidden = false;
        const label = accountLabel(profile), avatar = document.createElement('span'), initials = document.createElement('span');
        avatar.className = 'avatar';
        initials.textContent = (label.includes('@') ? label[0] : label.split(/\s+/).slice(0, 2).map(v => v[0]).join(''))?.toLocaleUpperCase() ?? '';
        avatar.append(initials);
        if (profile.picture) {
            const image = document.createElement('img');
            image.alt = '';
            image.referrerPolicy = 'no-referrer';
            image.crossOrigin = 'anonymous';
            image.width = image.height = 28;
            image.onerror = () => { image.remove(); };
            image.src = profile.picture;
            avatar.append(image);
        }
        const name = document.createElement('span');
        name.className = 'account-name';
        name.textContent = label;
        name.title = label;
        account.setAttribute('aria-label', 'Signed in as ' + label);
        account.append(avatar, name);
    }
    let session, selected, formId;
    let view = 'new', destroyed = false, epoch = 0, contextPage = '';
    let abort = new AbortController(), previousFocus = null;
    const drafts = {};
    const notice = (value) => { status.textContent = value; };
    const storageKey = (name) => `yolo-feedback-v1:${options.app.id}:${session.owner}:${name.startsWith('draft:') ? 'context:' + encodeURIComponent(contextPage) + ':' : ''}${name}`;
    function load(name) { try {
        const value = sessionStorage.getItem(storageKey(name));
        return value ? JSON.parse(value) : undefined;
    }
    catch {
        return undefined;
    } }
    function save(name, value) { try {
        sessionStorage.setItem(storageKey(name), JSON.stringify(value));
    }
    catch {
        notice('Draft storage is unavailable. Keep this page open until sending is confirmed.');
    } }
    function showEntry(code) {
        clearAccount();
        entry.hidden = false;
        navigation.hidden = heading.hidden = true;
        shadow.querySelector('[data-refresh]').hidden = true;
        main.replaceChildren();
        main.removeAttribute('aria-busy');
        notice('');
        const denied = code === 'feedback_forbidden', unavailable = code === 'unavailable';
        logout.hidden = !endSession || !denied;
        entryTitle.textContent = unavailable ? 'A brief pause.' : denied ? 'Try another account.' : 'Good ideas start here.';
        entryCopy.textContent = unavailable ? 'Feedback could not be reached. Please try again in a moment.' : denied ? 'This account does not have access to feedback here. You can choose a different Google account.' : 'Sign in to share an idea, report a problem, or pick up a conversation.';
        login.hidden = !startLogin || unavailable;
        retry.hidden = !unavailable;
        login.textContent = denied ? 'Use another account' : options.onLogin ? 'Sign in' : 'Continue with Google';
    }
    async function api(path, body, force = false) {
        const started = epoch;
        const response = await fetch(apiBase.href.replace(/\/$/, '') + '/' + path, { credentials: 'same-origin', redirect: 'error', signal: abort.signal,
            headers: { ...(body === undefined ? { 'X-Yolo-Read-Cache': 'v1' } : {}), ...(force && body === undefined ? { 'Cache-Control': 'no-cache' } : {}), ...(session ? { 'X-Feedback-Owner': session.owner, 'X-Feedback-Visibility': session.visibility } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
            ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) });
        const value = await response.json();
        if (!response.ok) {
            if (started === epoch && !destroyed && dialog.open && (response.status === 401 || (response.status === 403 && value.code !== 'tracking_unavailable') || (response.status === 409 && value.code !== 'visibility_changed'))) {
                epoch++;
                screenRevision++;
                abort.abort();
                abort = new AbortController();
                main.replaceChildren();
                cancelPrefetch();
                prefetched.clear();
                for (const key of Object.keys(drafts))
                    delete drafts[key];
                session = undefined;
                selected = undefined;
                view = 'new';
                if (!destroyed && dialog.open)
                    showEntry(value.code);
            }
            throw Object.assign(new Error(value.error ?? 'Feedback unavailable. Keep your saved draft.'), { code: value.code, status: response.status });
        }
        return value;
    }
    const node = (tag, label) => { const element = document.createElement(tag); if (label)
        element.textContent = label; return element; };
    function button(label, action) { const b = node('button', label); b.type = 'button'; b.addEventListener('click', () => { Promise.resolve(action()).catch(error => notice(error.message)); }); return b; }
    const decisionLabels = { received: 'Received', 'needs-details': 'Needs details', tracked: 'Tracked', duplicate: 'Duplicate', answered: 'Answered', deferred: 'Deferred', 'not-planned': 'Not planned' };
    const dispositionLabels = { tracked: 'Tracked', declined: 'Declined', superseded: 'Superseded' };
    const stateLabels = { queued: 'Planned', active: 'In progress', waiting: 'Waiting', deferred: 'Postponed', closed: 'Closed', 'not-planned': 'Not planned', unknown: 'Status unavailable' };
    const deliveryLabel = (delivery) => {
        if (!delivery || delivery.state === 'unknown')
            return 'Availability needs reconciliation';
        if (delivery.state === 'pending')
            return 'Delivery pending';
        if (delivery.state === 'unreleased')
            return 'Not yet released';
        if (delivery.state === 'available')
            return `Available in ${delivery.version}`;
        if (delivery.state === 'unavailable')
            return `Unavailable in ${delivery.version}`;
        return 'Availability needs reconciliation';
    };
    const labeled = (label, value) => { const p = node('p'); p.append(node('strong', label + ': '), document.createTextNode(value)); return p; };
    function workCard(work, fresh = false) {
        const card = node('article');
        card.className = fresh ? 'work-card work-card-new' : 'work-card';
        if (fresh)
            card.tabIndex = -1;
        card.append(node('h4', work.title));
        if (work.summary) {
            const p = node('p', work.summary);
            p.className = 'work-summary';
            card.append(p);
        }
        const facts = node('div');
        facts.className = 'work-facts';
        const state = node('span', stateLabels[work.state] ?? 'Status unavailable');
        state.className = 'work-state';
        state.dataset.state = work.state;
        facts.append(state);
        const delivery = node('span', deliveryLabel(work.delivery));
        delivery.className = 'delivery';
        delivery.dataset.delivery = work.delivery?.state ?? 'unknown';
        facts.append(delivery);
        card.append(facts);
        if (work.stage)
            card.append(labeled('Stage', work.stage));
        if (work.next)
            card.append(labeled('Next', work.next));
        if (Array.isArray(work.milestones) && work.milestones.length) {
            const list = node('ul');
            list.className = 'milestones';
            list.setAttribute('aria-label', 'Milestones');
            for (const m of work.milestones) {
                const item = node('li');
                item.append(stamp(m.at), document.createTextNode(' ' + m.text));
                list.append(item);
            }
            card.append(list);
        }
        if (work.updated) {
            const p = node('p');
            p.className = 'work-updated';
            p.append(document.createTextNode('Updated '), stamp(work.updated));
            card.append(p);
        }
        return card;
    }
    function progressSection(progress) {
        const section = node('section');
        section.className = 'tracking';
        section.setAttribute('aria-label', 'Progress');
        const head = node('div');
        head.className = 'tracking-head';
        head.append(node('h3', 'Progress'));
        const badge = node('span', decisionLabels[progress.decision] ?? 'Needs reconciliation');
        badge.className = 'phase';
        badge.dataset.decision = progress.decision;
        head.append(badge);
        section.append(head);
        if (progress.interpretation) {
            const p = node('p', progress.interpretation);
            p.className = 'tracking-interpretation';
            section.append(p);
        }
        if (progress.reason)
            section.append(labeled('Reason', progress.reason));
        if (progress.next)
            section.append(labeled('Next', progress.next));
        if (Array.isArray(progress.coverage) && progress.coverage.length) {
            const list = node('ul');
            list.className = 'coverage';
            list.setAttribute('aria-label', 'Coverage');
            for (const item of progress.coverage) {
                const entry = node('li');
                entry.className = 'coverage-item';
                const meta = node('div');
                meta.className = 'coverage-meta';
                meta.append(node('span', item.scope));
                const disposition = node('span', dispositionLabels[item.disposition] ?? 'Needs reconciliation');
                disposition.className = 'disposition';
                disposition.dataset.disposition = item.disposition;
                meta.append(disposition);
                entry.append(meta);
                if (item.work)
                    entry.append(workCard(item.work));
                list.append(entry);
            }
            section.append(list);
        }
        if (progress.needsReconciliation) {
            const p = node('p', 'Some linked updates need reconciliation. Refresh later; this does not confirm delivery.');
            p.className = 'reconciling';
            section.append(p);
        }
        if (progress.updated) {
            const p = node('p');
            p.className = 'checked';
            p.append(document.createTextNode('Updated '), stamp(progress.updated));
            section.append(p);
        }
        return section;
    }
    async function readTracking(id, force) {
        const response = await fetch(apiBase.href.replace(/\/$/, '') + '/tracking/requests/' + id, { credentials: 'same-origin', redirect: 'error', signal: abort.signal,
            headers: { 'X-Yolo-Read-Cache': 'v1', ...(force ? { 'Cache-Control': 'no-cache' } : {}), ...(session ? { 'X-Feedback-Owner': session.owner, 'X-Feedback-Visibility': session.visibility } : {}) } });
        if (!response.ok)
            throw new Error('Progress unavailable.');
        return response.json();
    }
    async function trackingProgress(id, started, screen, slot, force) {
        let value;
        try {
            value = await readTracking(id, force);
        }
        catch {
            if (started === epoch && screen === screenRevision && dialog.open && !abort.signal.aborted)
                notice('Progress updates could not be checked; your conversation is unchanged.');
            return;
        }
        if (started !== epoch || screen !== screenRevision || !dialog.open)
            return;
        if (!value || value.tracking !== TRACKING || !value.progress)
            return;
        slot.replaceChildren(progressSection(value.progress));
    }
    const fresh = (template) => ({ id: crypto.randomUUID(), template, input: contextPage ? { context: contextPage } : {} });
    function getDraft() {
        const id = formId ?? session.forms[0].id;
        if (!drafts[id]) {
            const saved = load('draft:' + id);
            drafts[id] = saved && UUID.test(saved.id) && saved.template === id && saved.input && typeof saved.input === 'object' ? saved : fresh(id);
        }
        return drafts[id];
    }
    function compose() {
        setView('new');
        selected = undefined;
        main.replaceChildren();
        const draft = getDraft(), form = session.forms.find(f => f.id === draft.template);
        const fields = node('form'), types = node('div');
        fields.className = 'compose';
        types.className = 'types';
        types.setAttribute('role', 'group');
        types.setAttribute('aria-label', 'Request type');
        const kinds = { 'yolo.bug': { label: 'Problem', icon: 'problem' }, 'yolo.feature': { label: 'Idea', icon: 'idea' }, 'yolo.question': { label: 'Question', icon: 'question' }, 'yolo.feedback': { label: 'Feedback', icon: 'feedback' } };
        for (const f of session.forms) {
            const kind = kinds[f.id];
            const b = button('', () => { formId = f.id; compose(); });
            b.append(icon(kind?.icon ?? 'feedback'), node('span', kind?.label ?? f.title));
            b.setAttribute('aria-pressed', String(f.id === form.id));
            types.append(b);
        }
        main.append(types);
        const addField = (field, parent) => {
            const label = node('label'), caption = node('span', field.label), input = node('textarea'), help = node('p', field.help);
            input.name = field.field;
            input.rows = form.input_schema.required.includes(field.field) ? 5 : 3;
            input.required = form.input_schema.required.includes(field.field);
            input.maxLength = form.input_schema.properties[field.field].maxLength;
            const quietPrompt = form.id === 'yolo.bug' && field.field === 'observed';
            if (quietPrompt)
                caption.className = 'sr-only';
            label.append(caption);
            input.value = draft.input[field.field] ?? '';
            input.disabled = !!draft.sent;
            input.placeholder = form.input_schema.required.includes(field.field) ? 'A little context goes a long way…' : '';
            label.append(input);
            help.className = 'hint';
            input.addEventListener('input', () => { if (input.value)
                draft.input[field.field] = input.value;
            else
                delete draft.input[field.field]; save('draft:' + draft.template, draft); });
            parent.append(label);
            if (!quietPrompt && field.help)
                parent.append(help);
        };
        const details = node('details'), summary = node('summary', 'Add details');
        details.append(summary);
        for (const field of form.form.fields)
            addField(field, (form.input_schema.required.includes(field.field) || (field.field === 'context' && !!draft.input.context)) ? fields : details);
        if (details.children.length > 1)
            fields.append(details);
        if (session.visibility === 'public') {
            const disclosure = node('p', 'Posted publicly — leave out personal information.');
            disclosure.className = 'disclosure';
            disclosure.prepend(icon('public'));
            fields.append(disclosure);
        }
        const send = node('button', draft.sent ? 'Awaiting confirmation' : 'Send request');
        send.type = 'submit';
        send.disabled = !!draft.sent;
        send.className = 'primary-action';
        if (!draft.sent)
            send.append(icon('arrow'));
        fields.append(send);
        main.append(fields);
        if (draft.sent)
            main.append(button('Check saved submission', () => thread(draft.id)));
        fields.addEventListener('submit', async (event) => {
            event.preventDefault();
            if (draft.sent)
                return;
            draft.sent = true;
            save('draft:' + draft.template, draft);
            send.disabled = true;
            notice('Sending…');
            const started = epoch;
            try {
                const result = await api('requests', { id: draft.id, template: draft.template, input: draft.input });
                if (started !== epoch)
                    return;
                if (result.phase === 'sent') {
                    delete drafts[draft.template];
                    save('draft:' + draft.template, fresh(draft.template));
                }
                await thread(result.id, true);
            }
            catch (error) {
                if (started !== epoch)
                    return;
                if (error.code === 'visibility_changed') {
                    draft.sent = false;
                    save('draft:' + draft.template, draft);
                    await reviewVisibility();
                }
                else
                    notice(error.message + ' Draft retained; refresh to reconcile before sending another request.');
            }
        });
    }
    function loading(text, preview) {
        main.replaceChildren();
        main.setAttribute('aria-busy', 'true');
        if (preview)
            main.append(node('h3', preview.preview || preview.title));
        const label = node('p', text);
        label.className = 'view-intro';
        main.append(label);
    }
    function prefetch(id) {
        cancelPrefetch();
        if (!Array.isArray(session?.capabilities) || !session.capabilities.includes('threads:cache') || prefetched.size >= 2 || prefetched.has(id) || prefetching)
            return;
        const started = epoch, screen = screenRevision;
        prefetchTimer = setTimeout(() => {
            if (started !== epoch || screen !== screenRevision || view !== 'requests' || !session || !dialog.open)
                return;
            prefetched.add(id);
            const ticket = {};
            prefetching = ticket;
            void api('requests/' + id).catch(() => { }).finally(() => { if (prefetching === ticket)
                prefetching = undefined; });
        }, 180);
    }
    function startConversation() {
        const start = button('Start conversation', () => { compose(); main.querySelector('textarea')?.focus(); });
        start.className = 'primary-action start-conversation';
        start.dataset.start = '';
        start.append(icon('arrow'));
        return start;
    }
    async function history(force = false) {
        setView('requests');
        selected = undefined;
        loading('Loading requests…');
        main.prepend(startConversation());
        const started = epoch, screen = screenRevision;
        let data;
        try {
            data = await api('requests', undefined, force);
        }
        catch (error) {
            if (started === epoch && screen === screenRevision && session) {
                main.removeAttribute('aria-busy');
                main.replaceChildren(startConversation(), button('Try again', () => history(true)));
                throw error;
            }
            return;
        }
        if (started !== epoch || screen !== screenRevision)
            return;
        main.removeAttribute('aria-busy');
        main.replaceChildren();
        main.append(startConversation());
        if (!data.requests.length) {
            const empty = node('section');
            empty.className = 'empty';
            empty.append(icon('feedback'), node('h3', 'No requests yet.'), node('p', 'Your feedback will appear here.'));
            main.append(empty);
        }
        for (const item of data.requests) {
            const b = button('', () => thread(item.id, false, item));
            b.className = 'request';
            b.addEventListener('pointerenter', () => prefetch(item.id));
            b.addEventListener('focus', () => prefetch(item.id));
            b.addEventListener('pointerleave', cancelPrefetch);
            b.addEventListener('blur', cancelPrefetch);
            const meta = node('span');
            meta.className = 'request-meta';
            const state = progress(item), phase = node('span', state.label);
            phase.className = 'phase';
            phase.dataset.phase = item.phase;
            phase.dataset.status = state.key;
            meta.append(node('span', item.title), phase);
            const title = node('strong', item.preview || item.title);
            title.className = 'request-title';
            const bottom = node('span');
            bottom.className = 'request-bottom';
            bottom.append(stamp(item.created), icon('arrow'));
            b.append(meta, title, bottom);
            main.append(b);
        }
    }
    const codePoints = (value) => [...value].length;
    function validDelivery(delivery) {
        if (!delivery || typeof delivery !== 'object' || Array.isArray(delivery))
            return false;
        if (!['pending', 'unreleased', 'available', 'unavailable', 'unknown'].includes(delivery.state))
            return false;
        if (delivery.state === 'available' || delivery.state === 'unavailable')
            return typeof delivery.version === 'string' && delivery.version.length > 0 && codePoints(delivery.version) <= 100 && Number.isFinite(delivery.verifiedAt) && delivery.verifiedAt > 0;
        return true;
    }
    function validWorkBoard(value) {
        return !!value && value.api === API && value.tracking === TRACKING && Array.isArray(value.work) &&
            value.work.every((work) => !!work && typeof work === 'object' && !Array.isArray(work) &&
                typeof work.title === 'string' && work.title.length > 0 && codePoints(work.title) <= 120 &&
                typeof work.summary === 'string' && codePoints(work.summary) <= 1600 &&
                typeof work.next === 'string' && codePoints(work.next) <= 1000 &&
                typeof work.stage === 'string' && codePoints(work.stage) <= 80 &&
                ['queued', 'active', 'waiting', 'deferred', 'closed', 'not-planned', 'unknown'].includes(work.state) &&
                (work.updated === undefined || Number.isFinite(work.updated) && work.updated > 0) && validDelivery(work.delivery) &&
                Array.isArray(work.milestones) && work.milestones.length <= 12 &&
                work.milestones.every((milestone) => !!milestone && typeof milestone === 'object' && !Array.isArray(milestone) && Number.isFinite(milestone.at) && milestone.at > 0 && typeof milestone.text === 'string' && milestone.text.length > 0 && codePoints(milestone.text) <= 600)) &&
            Number.isFinite(value.checkedAt) && value.checkedAt > 0 &&
            (value.next === null || typeof value.next === 'string' && UUID.test(value.next)) &&
            typeof value.needsReconciliation === 'boolean';
    }
    function workGroupKey(work) {
        if (work.delivery?.state === 'available')
            return 'available';
        if (work.state === 'active' || work.state === 'waiting')
            return 'working';
        if (work.state === 'queued' || work.state === 'deferred')
            return 'planned';
        return 'other';
    }
    function renderWorkBoard(work, next, checkedAt, needsReconciliation) {
        const state = { work: [...work], next, checkedAt, needsReconciliation, fresh: new Set() };
        const draw = () => {
            main.removeAttribute('aria-busy');
            main.replaceChildren();
            if (!state.work.length) {
                const empty = node('section');
                empty.className = 'empty';
                empty.append(icon('feedback'), node('h3', 'No shared work yet.'), node('p', 'App-visible work will appear here.'));
                main.append(empty);
            }
            else {
                const groups = [
                    { key: 'working', label: 'Working on', items: [] },
                    { key: 'planned', label: 'Planned', items: [] },
                    { key: 'available', label: 'Recently available', items: [] },
                    { key: 'other', label: 'Other recorded work', items: [] },
                ];
                for (const item of state.work)
                    groups.find(group => group.key === workGroupKey(item)).items.push(item);
                const board = node('div');
                board.className = 'work-board';
                for (const group of groups) {
                    if (!group.items.length)
                        continue;
                    const section = node('section');
                    section.className = 'work-group';
                    section.dataset.group = group.key;
                    section.setAttribute('aria-label', group.label);
                    section.append(node('h3', group.label));
                    for (const item of group.items)
                        section.append(workCard(item, state.fresh.has(item)));
                    board.append(section);
                }
                main.append(board);
            }
            if (state.needsReconciliation) {
                const p = node('p', 'Some shared work needs reconciliation. This view shows the last safe recorded update, not confirmed delivery.');
                p.className = 'view-intro reconciling';
                main.append(p);
            }
            const checked = node('p');
            checked.className = 'view-intro work-checked';
            checked.append(document.createTextNode('Checked '), stamp(state.checkedAt));
            main.append(checked);
            if (state.next) {
                const cursor = state.next;
                const more = button('Load more', async () => {
                    if (more.disabled)
                        return;
                    more.disabled = true;
                    more.textContent = 'Loading…';
                    const started = epoch, screen = screenRevision;
                    try {
                        const value = await api('tracking/work/page/' + encodeURIComponent(cursor), undefined, false);
                        if (started !== epoch || screen !== screenRevision || view !== 'work' || destroyed || !dialog.open)
                            return;
                        if (!validWorkBoard(value))
                            throw new Error('Incompatible Work response.');
                        const added = value.work.length;
                        state.work.push(...value.work);
                        state.fresh = new Set(value.work);
                        state.next = value.next;
                        state.checkedAt = Math.min(state.checkedAt, value.checkedAt);
                        state.needsReconciliation = state.needsReconciliation || value.needsReconciliation;
                        draw();
                        const focusTarget = main.querySelector('.work-card-new') ?? main.querySelector('.load-more');
                        if (focusTarget)
                            focusTarget.focus();
                        else {
                            heading.tabIndex = -1;
                            heading.focus();
                        }
                        notice(added ? `Loaded ${added} more work ${added === 1 ? 'item' : 'items'}.` : 'No additional work items were returned.');
                    }
                    catch (error) {
                        if (started === epoch && screen === screenRevision && view === 'work' && !destroyed && dialog.open) {
                            const status = error.status;
                            if ((status === 401 || status === 403) && session) {
                                state.work = [];
                                state.next = null;
                                notice('');
                                main.replaceChildren();
                                const checking = node('p', 'Checking Work access…');
                                checking.className = 'view-intro';
                                main.append(checking);
                                await safeRefresh(true);
                                return;
                            }
                            more.disabled = false;
                            more.textContent = 'Load more';
                            notice(error.message || 'More shared work could not be loaded.');
                        }
                    }
                });
                more.className = 'load-more';
                main.append(more);
            }
        };
        draw();
    }
    async function work(force = false) {
        selected = undefined;
        setView('work');
        loading('Loading work…');
        const started = epoch, screen = screenRevision;
        let data;
        try {
            data = await api('tracking/work', undefined, force);
        }
        catch (error) {
            if (started === epoch && screen === screenRevision && session) {
                main.removeAttribute('aria-busy');
                main.replaceChildren();
                const message = node('p', 'Shared work could not be checked.');
                message.className = 'view-intro';
                main.append(message, button('Try again', () => work(true)));
                throw error;
            }
            return;
        }
        if (started !== epoch || screen !== screenRevision || !dialog.open)
            return;
        if (!validWorkBoard(data)) {
            main.removeAttribute('aria-busy');
            main.replaceChildren();
            const message = node('p', 'Work view needs a compatible server. Your requests remain available.');
            message.className = 'view-intro';
            main.append(message, button('Try again', () => work(true)));
            throw new Error('Incompatible Work response.');
        }
        renderWorkBoard(data.work, data.next, data.checkedAt, data.needsReconciliation);
    }
    async function thread(id, force = false, preview) {
        if (!UUID.test(id))
            throw new Error('Invalid request reference.');
        selected = id;
        setView('thread');
        loading('Loading conversation…', preview);
        const started = epoch, screen = screenRevision;
        let data;
        try {
            data = await api('requests/' + id, undefined, force);
        }
        catch (error) {
            if (started === epoch && screen === screenRevision && session) {
                main.removeAttribute('aria-busy');
                main.replaceChildren(button('Try again', () => thread(id, true, preview)));
                throw error;
            }
            return;
        }
        if (started !== epoch || screen !== screenRevision)
            return;
        main.removeAttribute('aria-busy');
        main.replaceChildren(node('h3', Object.values(data.input)[0]?.slice(0, 100) || data.title));
        const state = progress(data), progressBox = node('div');
        progressBox.className = 'progress';
        const badge = node('span', state.label);
        badge.className = 'phase';
        badge.dataset.phase = data.phase;
        badge.dataset.status = state.key;
        const explanation = node('p', data.status ? 'Recorded status · delivery is confirmed separately.' : 'Refresh checks the saved submission without sending it again.');
        progressBox.append(badge, explanation);
        if (data.checkedAt) {
            const checked = node('p');
            checked.className = 'checked';
            checked.append(document.createTextNode('Checked '), stamp(data.checkedAt));
            progressBox.append(checked);
        }
        main.append(progressBox);
        const trackingSlot = node('div');
        trackingSlot.className = 'tracking-slot';
        main.append(trackingSlot);
        if (Array.isArray(session.capabilities) && session.capabilities.includes('tracking:own'))
            void trackingProgress(id, started, screen, trackingSlot, force);
        const messages = [
            { text: Object.values(data.input).join('\n\n'), label: 'Your request', created: data.created, own: true },
            ...data.replies.map(r => ({ text: r.message, label: r.phase === 'sent' ? 'You' : 'You · ' + phaseLabel(r.phase), created: r.created, own: true })),
            ...data.responses.map(r => ({ text: r.message, label: 'Response', created: r.created, own: false }))
        ].sort((a, b) => (a.created ?? Number.MAX_SAFE_INTEGER) - (b.created ?? Number.MAX_SAFE_INTEGER));
        const conversation = node('div');
        conversation.className = 'conversation';
        for (const message of messages) {
            const article = node('article'), meta = node('div'), label = node('strong', message.label), content = node('p', message.text);
            article.className = message.own ? 'message own' : 'message';
            meta.className = 'message-meta';
            meta.append(label, stamp(message.created));
            article.append(meta, content);
            conversation.append(article);
        }
        main.append(conversation);
        const draft = Object.values(drafts).find(d => d.id === id);
        if (data.phase === 'rejected' && draft)
            main.append(button('Review rejected draft as a new request', () => { draft.id = crypto.randomUUID(); draft.sent = false; save('draft:' + draft.template, draft); formId = draft.template; compose(); }));
        if (data.phase !== 'sent')
            return;
        if (draft) {
            delete drafts[draft.template];
            save('draft:' + draft.template, fresh(draft.template));
        }
        let reply = load('reply:' + id) ?? { id: crypto.randomUUID(), message: '' };
        const posted = data.replies.find(r => r.id === reply.id);
        if (posted?.phase === 'sent') {
            reply = { id: crypto.randomUUID(), message: '' };
            save('reply:' + id, reply);
        }
        const form = node('form'), label = node('label', 'Add a reply'), input = node('textarea'), send = node('button', 'Send reply');
        form.className = 'reply';
        input.rows = 3;
        input.placeholder = 'Keep the conversation going…';
        input.maxLength = 4000;
        input.required = true;
        input.value = reply.message;
        input.disabled = !!reply.sent;
        send.type = 'submit';
        send.disabled = !!reply.sent;
        send.className = 'primary-action';
        send.append(icon('arrow'));
        label.append(input);
        form.append(label);
        if (session.visibility === 'public') {
            const disclosure = node('p', 'Posted publicly — leave out personal information.');
            disclosure.className = 'disclosure';
            disclosure.prepend(icon('public'));
            form.append(disclosure);
        }
        form.append(send);
        main.append(form);
        if (posted?.phase === 'rejected')
            main.append(button('Review rejected reply as a new operation', () => { reply = { id: crypto.randomUUID(), message: reply.message }; save('reply:' + id, reply); return thread(id); }));
        input.addEventListener('input', () => { reply.message = input.value; save('reply:' + id, reply); });
        form.addEventListener('submit', async (event) => {
            event.preventDefault();
            if (reply.sent)
                return;
            reply.sent = true;
            save('reply:' + id, reply);
            input.disabled = send.disabled = true;
            try {
                await api('requests/' + id + '/replies', { id: reply.id, message: reply.message });
                if (started === epoch)
                    await thread(id, true);
            }
            catch (error) {
                if (started !== epoch)
                    return;
                if (error.code === 'visibility_changed') {
                    reply.sent = false;
                    save('reply:' + id, reply);
                    await reviewVisibility();
                }
                else
                    notice(error.message + ' Reply retained; refresh to reconcile.');
            }
        });
    }
    async function refresh(force = false) {
        const started = epoch, before = session?.owner, current = await api('session', undefined, force);
        if (started !== epoch || destroyed || !dialog.open)
            return;
        if (current.api !== API || !['public', 'private'].includes(current.visibility) || !Array.isArray(current.forms) || !current.forms.length)
            throw new Error('Incompatible feedback API. Drafts retained.');
        if (before && before !== current.owner) {
            for (const key of Object.keys(drafts))
                delete drafts[key];
            selected = undefined;
            formId = undefined;
            view = 'requests';
            prefetched.clear();
            cancelPrefetch();
            main.replaceChildren();
        }
        session = current;
        showAccount(session);
        logout.hidden = !endSession;
        entry.hidden = true;
        heading.hidden = false;
        login.hidden = true;
        notice('');
        const workUnavailable = view === 'work' && !hasCapability('work:read');
        if (workUnavailable) {
            view = 'requests';
            selected = undefined;
            formId = undefined;
        }
        syncNavigation();
        if (view === 'thread' && selected)
            await thread(selected, force);
        else if (view === 'work')
            await work(force);
        else if (view === 'requests') {
            await history(force);
            if (workUnavailable && started === epoch)
                notice('Work is unavailable for this account.');
        }
        else
            compose();
    }
    async function reviewVisibility() {
        try {
            await refresh();
            notice('Repository visibility changed. Review the updated disclosure, then send explicitly.');
        }
        catch {
            notice('Repository visibility changed. Your draft is retained; reopen feedback to review the current disclosure before sending.');
        }
    }
    const safeRefresh = (force = false) => {
        const started = epoch;
        return refresh(force).catch(error => {
            if (abort.signal.aborted || destroyed || started !== epoch || !dialog.open)
                return;
            if (!session)
                showEntry([401, 403, 409].includes(error.status) ? error.code : 'unavailable');
            else
                notice(error.message);
        });
    };
    retry.addEventListener('click', () => { entry.hidden = true; notice('One moment…'); void safeRefresh(); });
    const openWork = () => { if (hasCapability('work:read'))
        work().then(() => { if (session && view === 'work') {
            heading.tabIndex = -1;
            heading.focus();
        } }).catch(error => notice(error.message)); };
    backButton.addEventListener('click', () => { if (session)
        history().then(() => { if (session && view === 'requests') {
            heading.tabIndex = -1;
            heading.focus();
        } }).catch(error => notice(error.message)); });
    workButton.addEventListener('click', openWork);
    shadow.querySelector('[data-refresh]').addEventListener('click', () => void safeRefresh(true));
    shadow.querySelector('[data-close]').addEventListener('click', () => dialog.close());
    login.addEventListener('click', () => startLogin?.());
    logout.addEventListener('click', async () => {
        if (destroyed || signingOut || !endSession)
            return;
        clearAccount();
        signingOut = true;
        cancelPrefetch();
        prefetched.clear();
        epoch++;
        abort.abort();
        abort = new AbortController();
        // Keep saved owner-scoped drafts/intents for reconciliation after re-login.
        session = undefined;
        selected = formId = undefined;
        view = 'new';
        for (const key of Object.keys(drafts))
            delete drafts[key];
        main.replaceChildren();
        entry.hidden = navigation.hidden = heading.hidden = true;
        logout.disabled = true;
        logout.textContent = 'Signing out…';
        notice('Signing out…');
        try {
            await endSession();
            if (!destroyed)
                showEntry('login_required');
        }
        catch {
            if (!destroyed) {
                showEntry('unavailable');
                logout.hidden = false;
                notice('Sign-out could not be confirmed. Try again.');
            }
        }
        finally {
            signingOut = false;
            logout.disabled = false;
            logout.textContent = 'Sign out';
        }
    });
    dialog.addEventListener('close', () => { cancelPrefetch(); prefetched.clear(); epoch++; abort.abort(); changeOpen(false); if (previousFocus instanceof HTMLElement && previousFocus.isConnected && previousFocus !== document.body && (!launcher || previousFocus.tabIndex >= 0 || previousFocus.hasAttribute('tabindex')))
        previousFocus.focus();
    else
        launcher?.focus(); });
    const containKeys = (event) => { if (withLauncher && dialog.open)
        event.stopPropagation(); };
    for (const type of ['keydown', 'keypress', 'keyup'])
        shadow.addEventListener(type, containKeys);
    const control = {
        open(next = {}) {
            if (destroyed)
                throw new Error('Feedback mount was destroyed.');
            if (next.context) {
                if (typeof next.context.page !== 'string' || next.context.page.length > 160)
                    throw new Error('Use a short nonsecret page label for feedback context.');
                if (contextPage !== next.context.page) {
                    contextPage = next.context.page;
                    for (const key of Object.keys(drafts))
                        delete drafts[key];
                }
            }
            cancelPrefetch();
            prefetched.clear();
            epoch++;
            abort.abort();
            abort = new AbortController();
            view = next.view ?? (next.template ? 'new' : 'requests');
            selected = next.requestId;
            formId = next.template;
            if (!dialog.open) {
                previousFocus = shadow.activeElement ?? document.activeElement;
                dialog.showModal();
                changeOpen(true);
            }
            main.replaceChildren();
            entry.hidden = true;
            navigation.hidden = heading.hidden = true;
            notice(signingOut ? 'Signing out…' : 'One moment…');
            if (!signingOut)
                void safeRefresh();
        },
        close() { if (dialog.open)
            dialog.close(); },
        destroy() {
            if (destroyed)
                return;
            destroyed = true;
            cancelPrefetch();
            prefetched.clear();
            epoch++;
            abort.abort();
            motion?.destroy();
            entryMotion.destroy();
            for (const type of ['keydown', 'keypress', 'keyup'])
                shadow.removeEventListener(type, containKeys);
            if (dialog.open)
                dialog.close();
            host.remove();
        }
    };
    function activateLauncher() {
        control.open(options.getContext ? { context: options.getContext() } : {});
    }
    if (withLauncher) {
        launcher = document.createElement('button');
        launcher.type = 'button';
        launcher.className = 'launcher';
        launcher.setAttribute('aria-label', 'Feedback and requests');
        launcher.setAttribute('aria-haspopup', 'dialog');
        launcher.setAttribute('aria-controls', dialog.id);
        launcher.setAttribute('aria-expanded', 'false');
        launcher.title = 'Feedback and requests';
        launcher.innerHTML = renderMark({ decorative: true });
        shadow.insertBefore(launcher, dialog);
        motion = animateYoloMark(launcher.querySelector('svg'), { trigger: launcher, onActivate: activateLauncher });
    }
    return control;
}
