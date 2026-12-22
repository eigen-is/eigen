// Eigen's rules around the SSO plugin's sign-in. Only a proven provider signs anyone in, and provenSsoDomains names
// their domains. validateSsoLogin checks every SSO login before better-auth writes anything, such as that the login
// system's own address is a plain one on its domain, and an existing account is linked only once an admin marked it.
// A member who signs in by SSO keeps no password: removePassword takes it at the first such sign-in, and the server's
// start calls removePasswordsOfSsoMembers for the accounts of an earlier version.
// revokeSignIns ends every way in but the password, open IMAP sessions included, such as for an admin's password reset.
// No provider tokens are kept.

import type { ValidateUserInfoResult, ValidateUserInfoSource } from '@better-auth/core';
import type { User as AuthUser } from '@better-auth/core/db';
import { CREDENTIAL_PROVIDER_ID } from '@workspace/lib/constants/auth';
import { SSO_REFUSALS } from '@workspace/lib/types/sso';
import { addressDomain, isSsoAddress } from '@workspace/lib/validation';
import { and, eq, inArray, ne } from 'drizzle-orm';
import { account, member, session, ssoProvider, twoFactor, user } from '../../../auth-schema';
import { getServerConfig, isSetupRequired } from '../config/server-config';
import { kickImap } from '../mail/dovecot';
import { writeSecurityLog } from '../security-log/security-log';
import type { User } from '../user';
import { getOrgRole, getUserById, isGuest } from '../user';
import { referenceOfUser } from '../user/references';
import { deleteSignIns, getAuthDrizzleDb } from './auth';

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

const ADDRESS_NOT_ALLOWED = {
    error: SSO_REFUSALS.addressNotAllowed,
    errorDescription: 'This address is not one SSO takes',
};

export async function validateSsoLogin(data: {
    user: Partial<AuthUser>;
    source: ValidateUserInfoSource;
}): Promise<ValidateUserInfoResult | undefined> {
    const { user: incoming, source } = data;
    if (!source.sso) return;
    const { providerId, profile } = source.sso;
    const provider = getAuthDrizzleDb().select().from(ssoProvider).where(eq(ssoProvider.providerId, providerId)).get();
    const claimed = profile?.['email'];
    const email = incoming.email ?? '';
    if (!provider?.domainVerified || typeof claimed !== 'string') return ADDRESS_NOT_ALLOWED;
    if (addressDomain(email) !== provider.domain) {
        return {
            error: SSO_REFUSALS.addressOffDomain,
            errorDescription: "This address is not on the provider's domain",
        };
    }
    // better-auth lower-cases the address and a Kelvin sign becomes k, so the claim is checked as it was sent.
    if (!isSsoAddress(claimed) || claimed.toLowerCase() !== email) return ADDRESS_NOT_ALLOWED;
    if (source.action === 'create-user' || !incoming.id) return;
    const existing = await getUserById(incoming.id);
    if (existing?.deactivatedAt) {
        return { error: SSO_REFUSALS.accountDeactivated, errorDescription: 'This account is deactivated' };
    }
    // A guest's account counts as marked, so once the domain is proven the plugin would link it.
    if (isGuest(existing)) {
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

// The password, the 2FA only a password sign-in asks for, and the sessions they opened go together or not at all. The
// app passwords stay. The owner and admins keep all of it, since a password is their only way in. An account without a
// password keeps its sessions, so a start signs nobody out twice.
export function removePassword(userId: string): void {
    const orgId = getServerConfig()?.orgId;
    const removedFrom = getAuthDrizzleDb().transaction((tx) => {
        // Not getOrgRole, whose await would let a promotion land between the check and the delete.
        const membership = orgId
            ? tx
                  .select({ role: member.role })
                  .from(member)
                  .where(and(eq(member.userId, userId), eq(member.organizationId, orgId)))
                  .get()
            : undefined;
        if (membership && membership.role !== 'member') return;
        const password = tx
            .delete(account)
            .where(and(eq(account.userId, userId), eq(account.providerId, CREDENTIAL_PROVIDER_ID)))
            .returning({ id: account.id })
            .get();
        if (!password) return;
        tx.delete(twoFactor).where(eq(twoFactor.userId, userId)).run();
        tx.delete(session).where(eq(session.userId, userId)).run();
        return tx.update(user).set({ twoFactorEnabled: false }).where(eq(user.id, userId)).returning().get();
    });
    if (removedFrom) writeSecurityLog({ kind: 'password-removed', target: referenceOfUser(removedFrom) });
}

// Deactivated members too, or Reactivate would bring the password back. Only a login a proven provider holds counts,
// since no other signs anyone in and the password would be the last way in.
export function removePasswordsOfSsoMembers(): void {
    // The auth tables only exist once setup has run.
    if (isSetupRequired()) return;
    const db = getAuthDrizzleDb();
    const withPassword = db
        .select({ userId: account.userId })
        .from(account)
        .where(eq(account.providerId, CREDENTIAL_PROVIDER_ID));
    const both = db
        .selectDistinct({ userId: account.userId })
        .from(account)
        .innerJoin(ssoProvider, eq(ssoProvider.providerId, account.providerId))
        .where(and(eq(ssoProvider.domainVerified, true), inArray(account.userId, withPassword)))
        .all();
    for (const { userId } of both) removePassword(userId);
}

// Ends every way in but the password. The mark goes too, or the provider would link the account again at its next
// sign-in.
export async function revokeSignIns(target: User): Promise<void> {
    await deleteSignIns(target.id);
    const db = getAuthDrizzleDb();
    db.update(user).set({ emailVerified: false }).where(eq(user.id, target.id)).run();
    // After the other steps, so one that fails leaves the login for a retry to find, such as a second password reset.
    db.delete(account)
        .where(and(eq(account.userId, target.id), ne(account.providerId, CREDENTIAL_PROVIDER_ID)))
        .run();
    // Last, since it waits on Dovecot: a sign-in meanwhile finds no way in, and a mail app that reconnects meets the
    // new state.
    await kickImap(target);
}
