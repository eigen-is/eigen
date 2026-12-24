// A member's account and their role in the default org. createMember makes every member account, such as setup's
// first admin, a waitlist registration or one an admin adds in Admin, through better-auth so its user hooks join the
// org. One an admin adds on an SSO domain may have no password and sign in by SSO alone. allowSso gives the mark
// that lets a member's first SSO sign-in link them, and setMemberRole is the one write of a member's role. An admin
// signs in with a password alone, so promotionNeedsPassword says when making someone an admin must set one first.
// mustSetUpTwoFactor says whose session opens nothing but the 2FA setup while the server requires 2FA.

import { CREDENTIAL_PROVIDER_ID } from '@workspace/lib/constants/auth';
import type { AssignableRole, OrgRole } from '@workspace/lib/types/admin';
import { addressDomain, isSsoAddress, memberAddress, validateEmailAddress } from '@workspace/lib/validation';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { account, member, user as userTable } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../auth/auth';
import { provenSsoDomains } from '../auth/sso';
import { getMailDomain, getServerConfig } from '../config/server-config';
import { getServerSettings } from '../config/server-settings';
import { ApiError } from '../core/errors';
import { checkPasswordLength, resetUserPassword } from './reset-password';
import type { User } from './user';
import { getOrgRole } from './user';

type Login = { userId: string; providerId: string; hasPassword: boolean };

export const TWO_FACTOR_REQUIRED = 'Set up two-factor authentication first';

const SSO_MEMBERS_ONLY =
    'SSO is only for a member, not an admin, whose address is on a proven SSO domain and uses only letters, digits, dots, hyphens and underscores';

// A member without a password signs in only by SSO, which takes a plain address alone, and the mark lets their first
// sign-in open the account. The address is checked as typed, before it gets the one spelling an account has.
export async function createMember({
    name,
    email,
    password,
    role = 'member',
}: {
    name: string;
    email: string;
    password?: string;
    role?: AssignableRole;
}): Promise<User> {
    const typed = email.trim();
    if (!validateEmailAddress(typed)) throw new ApiError(400, `${typed} is not a valid email address`);
    const address = memberAddress(typed, getMailDomain());
    if (password !== undefined) await checkPasswordLength(password);
    else if (!canUseSso(role, typed, new Set(provenSsoDomains()))) throw new ApiError(400, SSO_MEMBERS_ONLY);
    const { user } = await auth.api.createMember({ body: { name, email: address, password } });
    if (password === undefined) allowSso([user.id]);
    if (role === 'admin') await setMemberRole(user, 'admin');
    return user;
}

// The mark is emailVerified, which better-auth requires before it links a login to an account. Only a member who can
// use SSO qualifies, so a mark is always given for the provider that is there now, which removing it relies on.
export function allowSso(userIds: readonly string[]): void {
    const orgId = getServerConfig()?.orgId;
    const db = getAuthDrizzleDb();
    const members = orgId
        ? db
              .select({ id: userTable.id, email: userTable.email, role: member.role })
              .from(userTable)
              .innerJoin(member, eq(member.userId, userTable.id))
              .where(and(eq(member.organizationId, orgId), inArray(userTable.id, [...userIds])))
              .all()
        : [];
    const provenDomains = new Set(provenSsoDomains());
    const qualified = new Set(
        members.flatMap((row) => (canUseSso(row.role, row.email, provenDomains) ? [row.id] : [])),
    );
    if (!userIds.every((id) => qualified.has(id))) throw new ApiError(400, SSO_MEMBERS_ONLY);
    db.update(userTable)
        .set({ emailVerified: true })
        .where(inArray(userTable.id, [...userIds]))
        .run();
}

// A plain member whose address SSO takes, on a proven provider's domain. Only they get an SSO state in Admin.
export function canUseSso(role: OrgRole | null, email: string, provenDomains: ReadonlySet<string>): boolean {
    return role === 'member' && provenDomains.has(addressDomain(email)) && isSsoAddress(email);
}

// The checks all come before the first write. A failure past the password leaves it set, so a retry with the same
// password and role finishes the job.
export async function setMemberRole(target: User, role: AssignableRole, password?: string): Promise<AssignableRole> {
    const orgId = getServerConfig()?.orgId;
    const current = await getOrgRole(target.id);
    if (current === 'owner') throw new ApiError(403, "The owner's role can't be changed");
    if (!orgId || current === null) throw new ApiError(400, 'Only a member of the organization has a role');
    if (role === 'member' && password !== undefined) {
        throw new ApiError(400, 'A password is set only when someone is made an admin');
    }
    if (role === 'admin' && password === undefined && promotionNeedsPassword(getLogins(target.id))) {
        throw new ApiError(
            400,
            'An admin signs in only with a password, so make this person an admin with a new password',
        );
    }
    if (password !== undefined) await resetUserPassword(target, password);
    const db = getAuthDrizzleDb();
    // A demotion never brings an old SSO mark back, because an admin never keeps one.
    if (role === 'admin') db.update(userTable).set({ emailVerified: false }).where(eq(userTable.id, target.id)).run();
    db.update(member)
        .set({ role })
        .where(and(eq(member.userId, target.id), eq(member.organizationId, orgId)))
        .run();
    return current;
}

// True when no login is a password, or when any is a sign-in provider's, whose sign-ins only a password reset ends.
export function promotionNeedsPassword(logins: readonly Login[]): boolean {
    return logins.some(isSsoLogin) || !hasPassword(logins);
}

// 2FA guards a password sign-in alone, so guests and members who sign in by SSO are left out.
export function mustSetUpTwoFactor(user: User): boolean {
    return getServerSettings().security.requireTwoFactor && !user.twoFactorEnabled && hasPassword(getLogins(user.id));
}

export function hasPassword(logins: readonly Login[]): boolean {
    return logins.some((login) => login.hasPassword);
}

export function isSsoLogin(login: Login): boolean {
    return login.providerId !== CREDENTIAL_PROVIDER_ID;
}

// It takes both: an account older than lastLoginAt has only its login, and one whose provider was removed only the date.
export function neverSignedIn(userId: string): boolean {
    const row = getAuthDrizzleDb()
        .select({ lastLoginAt: userTable.lastLoginAt })
        .from(userTable)
        .where(eq(userTable.id, userId))
        .get();
    return !row?.lastLoginAt && getLogins(userId).length === 0;
}

// The account rows without their secrets, such as the password hash and a provider's tokens: one user's, or everyone's.
export function getLogins(userId?: string): Login[] {
    return getAuthDrizzleDb()
        .select({
            userId: account.userId,
            providerId: account.providerId,
            hasPassword: isNotNull(account.password).mapWith(Boolean),
        })
        .from(account)
        .where(userId === undefined ? undefined : eq(account.userId, userId))
        .all();
}
