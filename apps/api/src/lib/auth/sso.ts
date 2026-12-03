// Eigen's rules around the SSO plugin's sign-in. Every SSO login is checked before better-auth writes anything: the
// address is on the provider's own domain, an account takes one login per provider, a guest is never linked, and the
// owner and admins sign in with a password. Making someone an admin therefore takes away every way in their SSO login
// gave them. better-auth's hooks call these, whichever route the sign-in or the role change came through.

import type { ValidateUserInfoResult, ValidateUserInfoSource } from '@better-auth/core';
import type { User as AuthUser } from '@better-auth/core/db';
import { and, eq, ne } from 'drizzle-orm';
import { account, apikey, ssoProvider, user } from '../../../auth-schema';
import { getOrgRole, getUserById, isGuest } from '../user';
import { auth, getAuthDrizzleDb } from './auth';

// better-auth's user.validateUserInfo, for every way an identity comes in. Only an SSO login is checked.
export async function validateSsoLogin(data: {
    user: Partial<AuthUser>;
    source: ValidateUserInfoSource;
}): Promise<ValidateUserInfoResult | undefined> {
    const { user: incoming, source } = data;
    if (!source.sso) return;
    const { providerId } = source.sso;
    const provider = getAuthDrizzleDb().select().from(ssoProvider).where(eq(ssoProvider.providerId, providerId)).get();
    const email = incoming.email ?? '';
    if (!provider || !email.endsWith(`@${provider.domain}`)) {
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

// Runs after every better-auth write to a user row or an org role. Someone who then holds the owner's or an admin's
// role and still has an SSO login loses it, the mark that links one, every session and app password, as at a reset.
export async function dropSsoOfAdmin(userId: string): Promise<void> {
    if (!(await holdsAdminRole(userId))) return;
    const db = getAuthDrizzleDb();
    const logins = and(eq(account.userId, userId), ne(account.providerId, 'credential'));
    if (!db.select({ id: account.id }).from(account).where(logins).get()) return;
    await (await auth.$context).internalAdapter.deleteUserSessions(userId);
    db.delete(apikey).where(eq(apikey.referenceId, userId)).run();
    db.update(user).set({ emailVerified: false }).where(eq(user.id, userId)).run();
    // Last, so a step that fails leaves the login, and the next role or account write through better-auth redoes it.
    db.delete(account).where(logins).run();
}

// The admin role lives in two fields, the admin plugin's user.role and the org member's role, and either can hold a
// comma list such as "admin,member", which both plugins read as each of its roles.
async function holdsAdminRole(userId: string): Promise<boolean> {
    const fields = [(await getUserById(userId))?.role ?? '', (await getOrgRole(userId)) ?? ''];
    return fields.flatMap((field) => field.split(',')).some((role) => ['owner', 'admin'].includes(role.trim()));
}
