/** @typedef {{name?:string,givenName?:string,familyName?:string,email?:string,picture?:string}} AccountProfile */
/** Bounded display data only; never an identity or permission decision.
 * @param {unknown} value
 * @returns {AccountProfile | undefined}
 */
export function accountProfile(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return undefined;
    /** @type {AccountProfile} */ const result = {};
    for (const key of ['name', 'givenName', 'familyName', 'email']) {
        const text = value[key];
        if (typeof text !== 'string' || [...text].length > (key === 'email' ? 254 : 200))
            continue;
        const clean = text.replace(/[\u0000-\u001f\u007f]/g, '').trim();
        if (clean)
            result[key] = clean;
    }
    if (typeof value.picture === 'string' && value.picture.length <= 2048) {
        try {
            const url = new URL(value.picture);
            if (url.protocol === 'https:' && !url.username && !url.password)
                result.picture = url.href;
        }
        catch { }
    }
    return Object.keys(result).length ? result : undefined;
}
/** @param {unknown} value */
export function accountLabel(value) {
    const profile = accountProfile(value);
    return profile?.name || [profile?.givenName, profile?.familyName].filter(Boolean).join(' ') || profile?.email || 'Signed in';
}
