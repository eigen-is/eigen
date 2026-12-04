// Eigen's rules around the SSO plugin's sign-in. Every SSO login is checked before better-auth writes anything: the
// address is on the provider's own domain, an account takes one login per provider, a guest is never linked, and the
// owner and admins sign in with a password. An existing account is linked only once an admin marked it. Making someone
// an admin clears the mark and takes away every way in their SSO login gave them, as an admin's password reset does,
// and no login keeps the provider's tokens. better-auth's hooks call these, whichever route the sign-in or the role
// change came through.

import type { ValidateUserInfoResult, ValidateUserInfoSource } from '@better-auth/core';
import type { User as AuthUser } from '@better-auth/core/db';
import { and, eq, inArray, ne } from 'drizzle-orm';
import { account, apikey, ssoProvider, user } from '../../../auth-schema';
import { addressDomain } from '../config/server-config';
import { ApiError } from '../core/errors';
import { getOrgRole, getUserById, isGuest, namesAdminRole } from '../user';
import { getAdminUserRows } from '../user/admin-users';
import { auth, getAuthDrizzleDb } from './auth';
import { CREDENTIAL_PROVIDER_ID } from './credential-password';

// The scopes can't bind a sign-in and nothing in Eigen reads a provider's tokens, so better-auth's account hooks write
// these over whatever a login brings.
export const NO_PROVIDER_TOKENS = { accessToken: null, refreshToken: null, idToken: null };

export async function validateSsoLogin(data: {
    user: Partial<AuthUser>;
    source: ValidateUserInfoSource;
}): Promise<ValidateUserInfoResult | undefined> {
    const { user: incoming, source } = data;
    if (!source.sso) return;
    const { providerId } = source.sso;
    const provider = getAuthDrizzleDb().select().from(ssoProvider).where(eq(ssoProvider.providerId, providerId)).get();
    if (!provider || addressDomain(incoming.email ?? '') !== provider.domain) {
        return { error: 'address_not_allowed', errorDescription: "This address is not on the provider's domain" };
    }
    if (source.action === 'create-user' || !incoming.id) return;
    // A guest's account counts as marked, so once the domain is proven the plugin would link it.
    if (isGuest(await getUserById(incoming.id))) {
        return { error: 'address_not_allowed', errorDescription: 'A guest account signs in with an emailed code' };
    }
    if (await holdsAdminRole(incoming.id)) {
        return { error: 'password_required', errorDescription: 'Admins sign in with their password' };
    }
    if (source.action !== 'link-account') return;
    // An unknown sub with the address of an account that already has this provider's login is another person.
    const login = getAuthDrizzleDb()
        .select({ id: account.id })
        .from(account)
        .where(and(eq(account.userId, incoming.id), eq(account.providerId, providerId)))
        .get();
    if (login) return { error: 'account_taken', errorDescription: 'This account is linked to another login' };
}

// The mark is emailVerified, which better-auth requires before it links a login to an account. Only a member whose
// row offers SSO qualifies, so a mark is always given for the provider that is there now, which removing it relies on.
export function allowSso(userIds: readonly string[]): void {
    const qualified = new Set(getAdminUserRows().flatMap((row) => (row.sso ? [row.id] : [])));
    if (!userIds.every((id) => qualified.has(id))) {
        throw new ApiError(400, "Only members on a proven sign-in provider's domain can use SSO");
    }
    getAuthDrizzleDb()
        .update(user)
        .set({ emailVerified: true })
        .where(inArray(user.id, [...userIds]))
        .run();
}

// The mark goes on every write, so a member marked before a promotion isn't linked after a demotion. The rest runs
// only while an SSO login is left, so a later write to an admin's account ends none of their password sessions.
export async function dropSsoOfAdmin(userId: string): Promise<void> {
    if (!(await holdsAdminRole(userId))) return;
    const db = getAuthDrizzleDb();
    db.update(user).set({ emailVerified: false }).where(eq(user.id, userId)).run();
    if (!db.select({ id: account.id }).from(account).where(ssoLoginsOf(userId)).get()) return;
    await revokeSignIns(userId);
}

// Ends every way in but the password: the sessions, the app passwords and the SSO logins. The mark goes too, or the
// provider would link the account again at its next sign-in.
export async function revokeSignIns(userId: string): Promise<void> {
    const db = getAuthDrizzleDb();
    await (await auth.$context).internalAdapter.deleteUserSessions(userId);
    db.delete(apikey).where(eq(apikey.referenceId, userId)).run();
    db.update(user).set({ emailVerified: false }).where(eq(user.id, userId)).run();
    // Last, so a step that fails leaves the login for a retry to find, such as a promotion's next account write.
    db.delete(account).where(ssoLoginsOf(userId)).run();
}

// The admin role lives in two fields, the admin plugin's user.role and the org member's role.
async function holdsAdminRole(userId: string): Promise<boolean> {
    return [(await getUserById(userId))?.role, await getOrgRole(userId)].some(namesAdminRole);
}

function ssoLoginsOf(userId: string) {
    return and(eq(account.userId, userId), ne(account.providerId, CREDENTIAL_PROVIDER_ID));
}
