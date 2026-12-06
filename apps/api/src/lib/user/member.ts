// A member's account and their role in the default org. createMember makes every member account, such as setup's
// first admin, a waitlist registration or one an admin adds in Admin, through better-auth so its user hooks join the
// org. setMemberRole is the one write of a member's role, from the admin's role route. An admin signs in with a
// password alone, so promotionNeedsPassword says when making someone an admin must set one first.

import { validateEmailAddress } from '@workspace/lib/validation';
import type { SQL } from 'drizzle-orm';
import { and, eq, isNotNull, ne } from 'drizzle-orm';
import { account, member, user as userTable } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../auth/auth';
import { CREDENTIAL_PROVIDER_ID } from '../auth/credential-password';
import { getServerConfig } from '../config/server-config';
import { ApiError } from '../core/errors';
import { checkPasswordLength, resetUserPassword } from './reset-password';
import type { User } from './user';
import { getOrgRole, getUserById } from './user';

type Login = { userId: string; providerId: string; hasPassword: boolean };

type NewMember = { name: string; email: string; password: string };

export async function createMember({ name, email, password }: NewMember): Promise<User> {
    if (!validateEmailAddress(email)) throw new ApiError(400, `${email} is not a valid email address`);
    await checkPasswordLength(password);
    const { user } = await auth.api.createMember({ body: { name, email, password } });
    const created = await getUserById(user.id);
    if (!created) throw new Error(`The new account ${user.id} has no row`);
    return created;
}

// The checks all come before the first write. A failure past the password leaves it set, so a retry with the same
// password and role finishes the job.
export async function setMemberRole(target: User, role: 'admin' | 'member', password?: string): Promise<void> {
    const orgId = getServerConfig()?.orgId;
    const current = await getOrgRole(target.id);
    if (current === 'owner') throw new ApiError(403, "The owner's role can't be changed");
    if (!orgId || current === null) throw new ApiError(400, 'Only a member of the organization has a role');
    if (role === 'member' && password !== undefined) {
        throw new ApiError(400, 'A password is set only when someone is made an admin');
    }
    if (
        role === 'admin' &&
        password === undefined &&
        promotionNeedsPassword(getLogins(eq(account.userId, target.id)))
    ) {
        throw new ApiError(400, 'An admin signs in with a password, so set one for this person first');
    }
    if (password !== undefined) await resetUserPassword(target, password);
    const db = getAuthDrizzleDb();
    // A demotion never brings an old SSO mark back, because an admin never keeps one.
    if (role === 'admin') db.update(userTable).set({ emailVerified: false }).where(eq(userTable.id, target.id)).run();
    const written = db
        .update(member)
        .set({ role })
        .where(and(eq(member.userId, target.id), eq(member.organizationId, orgId), ne(member.role, 'owner')))
        .returning({ id: member.id })
        .get();
    if (!written) throw new ApiError(409, 'This person is no longer a member of the organization');
}

// True when no login is a password, or when any is a sign-in provider's, whose sign-ins only a password reset ends.
export function promotionNeedsPassword(logins: readonly Omit<Login, 'userId'>[]): boolean {
    return (
        !logins.some((login) => login.providerId === CREDENTIAL_PROVIDER_ID && login.hasPassword) ||
        logins.some((login) => login.providerId !== CREDENTIAL_PROVIDER_ID)
    );
}

// The account rows without their secrets, such as the password hash and a provider's tokens.
export function getLogins(where: SQL | undefined): Login[] {
    return getAuthDrizzleDb()
        .select({
            userId: account.userId,
            providerId: account.providerId,
            hasPassword: isNotNull(account.password).mapWith(Boolean),
        })
        .from(account)
        .where(where)
        .all();
}
