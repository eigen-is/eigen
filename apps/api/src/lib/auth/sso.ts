// Eigen's rules around the SSO plugin's sign-in. Only a proven provider signs anyone in, and provenSsoDomains names
// their domains. validateSsoLogin checks every SSO login before better-auth writes anything, such as that the login
// system's own address is a plain one on its domain, and an existing account is linked only once an admin marked it.
// revokeSignIns ends every way in but the password, such as for an admin's password reset. No provider tokens are kept.

import type { ValidateUserInfoResult, ValidateUserInfoSource } from '@better-auth/core';
import type { User as AuthUser } from '@better-auth/core/db';
import { CREDENTIAL_PROVIDER_ID } from '@workspace/lib/constants/auth';
import { SSO_REFUSALS } from '@workspace/lib/types/sso';
import { addressDomain, isSsoAddress } from '@workspace/lib/validation';
import { and, eq, ne } from 'drizzle-orm';
import { account, apikey, ssoProvider, user } from '../../../auth-schema';
import { getOrgRole, getUserById, isGuest } from '../user';
import { auth, getAuthDrizzleDb } from './auth';

// The scopes can't bind a sign-in and nothing in Eigen reads a provider's tokens, so better-auth's account hooks write
// these over whatever a login brings.
export const NO_PROVIDER_TOKENS = { accessToken: null, refreshToken: null, idToken: null };

export function provenSsoDomains(): string[] {
    return getAuthDrizzleDb()
        .select({ domain: ssoProvider.domain })
        .from(ssoProvider)
        .where(eq(ssoProvider.domainVerified, true))
        .orderBy(ssoProvider.domain)
        .all()
        .map((row) => row.domain);
}

export async function validateSsoLogin(data: {
    user: Partial<AuthUser>;
    source: ValidateUserInfoSource;
}): Promise<ValidateUserInfoResult | undefined> {
    const { user: incoming, source } = data;
    if (!source.sso) return;
    const { providerId, profile } = source.sso;
    const provider = getAuthDrizzleDb().select().from(ssoProvider).where(eq(ssoProvider.providerId, providerId)).get();
    // Eigen sets no claim mapping, so the plugin reads the email claim, taking the first text in a list.
    const claimed = [profile?.['email']]
        .flat()
        .find((value): value is string => typeof value === 'string' && value !== '');
    const email = incoming.email ?? '';
    if (
        !provider ||
        // better-auth lower-cases the address and a Kelvin sign becomes k, so the claim is checked as it was sent.
        !isSsoAddress(claimed ?? '') ||
        claimed?.toLowerCase() !== email ||
        addressDomain(email) !== provider.domain
    ) {
        return {
            error: SSO_REFUSALS.addressNotAllowed,
            errorDescription: "This address is not on the provider's domain",
        };
    }
    if (source.action === 'create-user' || !incoming.id) return;
    // A guest's account counts as marked, so once the domain is proven the plugin would link it.
    if (isGuest(await getUserById(incoming.id))) {
        return {
            error: SSO_REFUSALS.addressNotAllowed,
            errorDescription: 'A guest account signs in with an emailed code',
        };
    }
    const role = await getOrgRole(incoming.id);
    if (role !== null && role !== 'member') {
        return { error: SSO_REFUSALS.passwordRequired, errorDescription: 'Admins sign in with their password' };
    }
    if (source.action !== 'link-account') return;
    // An unknown sub with the address of an account that already has this provider's login is another person.
    const login = getAuthDrizzleDb()
        .select({ id: account.id })
        .from(account)
        .where(and(eq(account.userId, incoming.id), eq(account.providerId, providerId)))
        .get();
    if (login) return { error: SSO_REFUSALS.accountTaken, errorDescription: 'This account is linked to another login' };
}

// Ends every way in but the password: the sessions, the app passwords and the SSO logins. The mark goes too, or the
// provider would link the account again at its next sign-in.
export async function revokeSignIns(userId: string): Promise<void> {
    const db = getAuthDrizzleDb();
    await (await auth.$context).internalAdapter.deleteUserSessions(userId);
    db.delete(apikey).where(eq(apikey.referenceId, userId)).run();
    db.update(user).set({ emailVerified: false }).where(eq(user.id, userId)).run();
    // Last, so a step that fails leaves the login for a retry to find, such as a second password reset.
    db.delete(account)
        .where(and(eq(account.userId, userId), ne(account.providerId, CREDENTIAL_PROVIDER_ID)))
        .run();
}
