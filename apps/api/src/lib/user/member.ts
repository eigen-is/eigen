// A member's account and their role in the default org. createMember makes every member account, such as setup's
// first admin, a waitlist registration or one an admin adds in Admin, through better-auth so its user hooks join the
// org. One an admin adds on a sign-on domain may have no password and sign in by SSO alone. allowSso gives the mark
// that lets a member's first SSO sign-in link them, and setMemberRole is the one write of a member's role. An admin
// signs in with a password alone, so promotionNeedsPassword says when making someone an admin must set one first.

import { CREDENTIAL_PROVIDER_ID } from '@workspace/lib/constants/auth';
import type { AssignableRole, OrgRole } from '@workspace/lib/types/admin';
import { addressDomain, isSsoAddress, validateEmailAddress } from '@workspace/lib/validation';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { account, member, user as userTable } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../auth/auth';
import { provenSsoDomains } from '../auth/sso';
import { getServerConfig } from '../config/server-config';
import { ApiError } from '../core/errors';
import { checkPasswordLength, resetUserPassword } from './reset-password';
import type { User } from './user';
import { getOrgRole } from './user';

type Login = { userId: string; providerId: string; hasPassword: boolean };

// A member without a password signs in only by SSO, which takes a plain address alone, and the mark lets their first
// sign-in open the account. The address is checked as typed, before lower-casing.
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
    const address = typed.toLowerCase();
    if (!validateEmailAddress(address)) throw new ApiError(400, `${address} is not a valid email address`);
    if (password !== undefined) await checkPasswordLength(password);
    else if (role === 'admin') throw new ApiError(400, 'An admin signs in with a password, so set one');
    else if (!provenSsoDomains().includes(addressDomain(address))) {
        throw new ApiError(400, 'Without a password, the address must be on a single sign-on domain');
    } else if (!isSsoAddress(typed)) {
        throw new ApiError(
            400,
            'Without a password, the address may only use letters, digits, dots, hyphens and underscores',
        );
    }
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
    if (!userIds.every((id) => qualified.has(id))) {
        throw new ApiError(
            400,
            "Only members who are neither an admin nor the owner, on a proven sign-in provider's domain, can use SSO",
        );
    }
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
export async function setMemberRole(target: User, role: AssignableRole, password?: string): Promise<void> {
    const orgId = getServerConfig()?.orgId;
    const current = await getOrgRole(target.id);
    if (current === 'owner') throw new ApiError(403, "The owner's role can't be changed");
    if (!orgId || current === null) throw new ApiError(400, 'Only a member of the organization has a role');
    if (role === 'member' && password !== undefined) {
        throw new ApiError(400, 'A password is set only when someone is made an admin');
    }
    if (role === 'admin' && password === undefined && promotionNeedsPassword(getLogins(target.id))) {
        throw new ApiError(400, 'An admin signs in with a password, so set one for this person first');
    }
    if (password !== undefined) await resetUserPassword(target, password);
    const db = getAuthDrizzleDb();
    // A demotion never brings an old SSO mark back, because an admin never keeps one.
    if (role === 'admin') db.update(userTable).set({ emailVerified: false }).where(eq(userTable.id, target.id)).run();
    db.update(member)
        .set({ role })
        .where(and(eq(member.userId, target.id), eq(member.organizationId, orgId)))
        .run();
}

// True when no login is a password, or when any is a sign-in provider's, whose sign-ins only a password reset ends.
export function promotionNeedsPassword(logins: readonly Login[]): boolean {
    return logins.some(isSsoLogin) || !hasPassword(logins);
}

export function hasPassword(logins: readonly Login[]): boolean {
    return logins.some((login) => login.hasPassword);
}

export function isSsoLogin(login: Login): boolean {
    return login.providerId !== CREDENTIAL_PROVIDER_ID;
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
