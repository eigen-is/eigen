// The User type and the lookups in the server-wide users database, such as a user by email or id, their org and
// team memberships and their org role. Routes, homes and the auth hooks read users through here.

import { MEMBER_NAME_MAX_LENGTH } from '@workspace/lib/constants/auth';
import type { OrgRole } from '@workspace/lib/types/admin';
import type { Reference } from '@workspace/lib/types/owner';
import { parseOwnerId, referenceOf } from '@workspace/lib/types/owner';
import { addressLocalPart, cleanAddress, memberAddress, truncateText, wireAddress } from '@workspace/lib/validation';
import { and, desc, eq, gt, inArray, or } from 'drizzle-orm';
import { formerMember, member, session, teamMember, user } from '../../../auth-schema';
import type { auth } from '../auth/auth';
import { getAuthDrizzleDb } from '../auth/auth';
import { getMailDomain, getServerConfig, isMemberDomainAddress } from '../config/server-config';
import { getTeamExists } from '../team/team';
import { mustSetUpTwoFactor } from './member';

// Inferred from the configured `auth`, so it has the columns of the plugins and Eigen's own, such as the guest marker
// role, and matches what getSession hands the route handlers.
export type User = typeof auth.$Infer.Session.user;

// The name to show for whoever did something: their name, else the part of their address before the @.
export function actorDisplayName(name?: string | null, email?: string | null): string | undefined {
    return name ?? (email ? addressLocalPart(email) : undefined);
}

// Any spelling of the address finds its account, which holds a member's in the `xn--` form and a guest's as people
// read it.
export async function getUserByEmail(email: string): Promise<User | null> {
    const db = getAuthDrizzleDb();
    const stored = isMemberDomainAddress(email) ? wireAddress(email) : cleanAddress(email);
    return (await db.select().from(user).where(eq(user.email, stored)).get()) ?? null;
}

export async function getUserById(id: string): Promise<User | null> {
    const db = getAuthDrizzleDb();
    return (await db.select().from(user).where(eq(user.id, id)).get()) ?? null;
}

// The accounts whose id or address is one of the values, in one read however many there are.
export async function getUsersByIdOrEmail(values: readonly string[]): Promise<User[]> {
    const db = getAuthDrizzleDb();
    return await db
        .select()
        .from(user)
        .where(or(inArray(user.id, [...values]), inArray(user.email, [...values])))
        .all();
}

export async function getFormerMemberName(id: string): Promise<string | null> {
    const db = getAuthDrizzleDb();
    const row = await db.select({ name: formerMember.name }).from(formerMember).where(eq(formerMember.id, id)).get();
    return row?.name ?? null;
}

// The member who held an address last before their account was deleted, null when no deleted member held it.
export async function getFormerMemberIdByEmail(email: string): Promise<Reference | null> {
    const db = getAuthDrizzleDb();
    const row = await db
        .select({ id: formerMember.id })
        .from(formerMember)
        .where(eq(formerMember.email, memberAddress(email, getMailDomain())))
        .orderBy(desc(formerMember.deletedAt))
        .get();
    return row ? referenceOf({ id: row.id, email, isGuest: false }) : null;
}

// Whether a deleted member held this address when their account was deleted.
export async function isFormerHolder(id: string, email: string): Promise<boolean> {
    const db = getAuthDrizzleDb();
    const row = await db
        .select({ id: formerMember.id })
        .from(formerMember)
        .where(and(eq(formerMember.id, id), eq(formerMember.email, wireAddress(email))))
        .get();
    return row !== undefined;
}

// A session's user as the row is now, or null once the session is gone, past its expiry or only good for setting up
// 2FA.
export async function getSessionUser(sessionId: string): Promise<User | null> {
    const db = getAuthDrizzleDb();
    const row = await db
        .select({ user })
        .from(session)
        .innerJoin(user, eq(user.id, session.userId))
        .where(and(eq(session.id, sessionId), gt(session.expiresAt, new Date())))
        .get();
    return row && !mustSetUpTwoFactor(row.user) ? row.user : null;
}

// Whether the user or team an owner id names still has its row. The org is never deleted, and what is no owner id,
// such as an address, names no owner.
export async function getOwnerExists(ownerId: string): Promise<boolean> {
    const owner = parseOwnerId(ownerId);
    if (owner.type === 'user') return (await getUserById(owner.id)) !== null;
    if (owner.type === 'team') return getTeamExists(owner.id);
    return owner.type === 'org';
}

// The name comes from the person's own contact card, which takes one of any length, or none, which keeps the old one.
export async function updateUser(userId: string, name: string, image?: string): Promise<void> {
    const db = getAuthDrizzleDb();
    await db
        .update(user)
        .set({ name: truncateText(name, MEMBER_NAME_MAX_LENGTH) || user.name, image })
        .where(eq(user.id, userId));
}

// An org or team home holds resources but never signs in, so it gets a synthetic User. Only the id, the name
// and the email mean anything. The other fields are filled to satisfy the type and are never read.
export function makeSyntheticUser(id: string, name: string, email: string): User {
    const now = new Date();
    return {
        id,
        name,
        email,
        emailVerified: false,
        createdAt: now,
        updatedAt: now,
        twoFactorEnabled: null,
        role: null,
    };
}

export type Memberships = {
    orgIds: string[];
    teamIds: string[];
};

export async function getMemberships(userId: string): Promise<Memberships> {
    const db = getAuthDrizzleDb();

    const orgMembers = await db.select().from(member).where(eq(member.userId, userId)).all();
    const teamMembers = await db.select().from(teamMember).where(eq(teamMember.userId, userId)).all();

    return {
        orgIds: orgMembers.map((row) => row.organizationId),
        teamIds: teamMembers.map((row) => row.teamId),
    };
}

export async function getOrgRole(userId: string): Promise<OrgRole | null> {
    // The role in the default org is the server-wide role that requireAdmin checks. The lookup names the org
    // pinned at setup, because the order of member rows is unspecified if a stray second org exists.
    const orgId = getServerConfig()?.orgId;
    if (!orgId) return null;
    const db = getAuthDrizzleDb();
    const row = await db
        .select({ role: member.role })
        .from(member)
        .where(and(eq(member.userId, userId), eq(member.organizationId, orgId)))
        .get();
    return row?.role ?? null;
}

export async function getOrgAdmins(): Promise<User[]> {
    // The owners and admins of the default org are the server admins.
    const orgId = getServerConfig()?.orgId;
    if (!orgId) return [];
    const db = getAuthDrizzleDb();
    const rows = await db
        .select({ user })
        .from(member)
        .innerJoin(user, eq(user.id, member.userId))
        .where(and(eq(member.organizationId, orgId), inArray(member.role, ['admin', 'owner'])))
        .all();
    return rows.map((row) => row.user);
}

export async function getOrgOwner(): Promise<User | null> {
    // The owner of the default org is the owner of the server.
    const orgId = getServerConfig()?.orgId;
    if (!orgId) return null;
    const db = getAuthDrizzleDb();
    const ownerMember = await db
        .select({ userId: member.userId })
        .from(member)
        .where(and(eq(member.organizationId, orgId), eq(member.role, 'owner')))
        .get();
    if (!ownerMember) return null;
    return getUserById(ownerMember.userId);
}
