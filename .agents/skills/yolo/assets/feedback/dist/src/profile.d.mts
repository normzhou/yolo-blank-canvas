export type AccountProfile = {
    name?: string;
    givenName?: string;
    familyName?: string;
    email?: string;
    picture?: string;
};
/** @typedef {{name?:string,givenName?:string,familyName?:string,email?:string,picture?:string}} AccountProfile */
/** Bounded display data only; never an identity or permission decision.
 * @param {unknown} value
 * @returns {AccountProfile | undefined}
 */
export declare function accountProfile(value: unknown): AccountProfile | undefined;
/** @param {unknown} value */
export declare function accountLabel(value: unknown): string;
