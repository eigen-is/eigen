// What the admin's Users and Guests pages list, read from the server-wide users database: one row per account with its
// org role, teams, last activity, its 2FA, whether making it an admin needs a password, when it was deactivated and,
// for a plain member whose address can sign in through a proven provider, its SSO state. getAllUsersUsage sizes each
// home from its folder and databases without booting it, a few at once.

import type { AdminUserRow } from '@workspace/lib/types/admin';
import type { HomeSizeResponse } from '@workspace/lib/types/settings';
import type { SQL } from 'drizzle-orm';
import { eq, isNull, max, ne, or } from 'drizzle-orm';
import { member, session, team, teamMember, user } from '../../../auth-schema';
import { Semaphore } from '../../utils/semaphore';
import { getAuthDrizzleDb } from '../auth/auth';
import { provenSsoDomains } from '../auth/sso';
import { getServerConfig } from '../config/server-config';
import { sizeUserHome } from '../home/home-jobs';
import { GUEST_ROLE } from './guest';
import { canUseSso, getLogins, hasPassword, isSsoLogin, promotionNeedsPassword } from './member';

const CONCURRENCY = 4;

// Everyone except guests, accounts with no org membership included.
export function getAdminUserRows(): AdminUserRow[] {
    return adminUserRows(nonGuestUsers());
}

export function getAdminGuestRows(): AdminUserRow[] {
    return adminUserRows(eq(user.role, GUEST_ROLE));
}

// A home that fails to size is left out, so one broken home does not fail the page.
export async function getAllUsersUsage(): Promise<Record<string, HomeSizeResponse>> {
    const users = getAuthDrizzleDb().select({ id: user.id }).from(user).where(nonGuestUsers()).all();
    const data: Record<string, HomeSizeResponse> = {};
    const sem = new Semaphore(CONCURRENCY);
    await Promise.all(
        users.map(({ id }) =>
            sem.run(async () => {
                try {
                    data[id] = await sizeUserHome(id);
                } catch (error) {
                    console.error(`[admin-users] failed to size home ${id}:`, error);
                }
            }),
        ),
    );
    return data;
}

// In SQLite `ne(user.role, GUEST_ROLE)` alone also drops a NULL role, so the NULL is ORed back in.
function nonGuestUsers(): SQL | undefined {
    return or(isNull(user.role), ne(user.role, GUEST_ROLE));
}

// A guest has no member row and no team, so it comes back with no role and no teams.
function adminUserRows(where: SQL | undefined): AdminUserRow[] {
    const db = getAuthDrizzleDb();
    const orgId = getServerConfig()?.orgId;
    // The columns are named so the admin UI never receives the others, such as image.
    const users = db
        .select({
            id: user.id,
            name: user.name,
            email: user.email,
            createdAt: user.createdAt,
            lastLoginAt: user.lastLoginAt,
            emailVerified: user.emailVerified,
            twoFactorEnabled: user.twoFactorEnabled,
            deactivatedAt: user.deactivatedAt,
        })
        .from(user)
        .where(where)
        .all();
    const members = orgId
        ? db
              .select({ userId: member.userId, role: member.role })
              .from(member)
              .where(eq(member.organizationId, orgId))
              .all()
        : [];
    // Teams belong to an org, so an unscoped join would show another org's teams here.
    const teamRows = orgId
        ? db
              .select({ userId: teamMember.userId, id: team.id, name: team.name })
              .from(teamMember)
              .innerJoin(team, eq(teamMember.teamId, team.id))
              .where(eq(team.organizationId, orgId))
              .all()
        : [];
    const lastSessions = db
        .select({ userId: session.userId, last: max(session.updatedAt) })
        .from(session)
        .groupBy(session.userId)
        .all();
    const provenDomains = new Set(provenSsoDomains());
    const loginsByUser = Map.groupBy(getLogins(), (login) => login.userId);
    const roleByUser = new Map(members.map((m) => [m.userId, m.role]));
    const sessionByUser = new Map(lastSessions.map((s) => [s.userId, s.last]));
    const teamsByUser = Map.groupBy(teamRows, (row) => row.userId);
    return users.map((u) => {
        const role = roleByUser.get(u.id) ?? null;
        const seen = [u.lastLoginAt, sessionByUser.get(u.id)].filter((d): d is Date => d != null);
        const lastActiveAt = seen.length ? new Date(Math.max(...seen.map(Number))) : null;
        const logins = loginsByUser.get(u.id) ?? [];
        let sso: AdminUserRow['sso'];
        if (canUseSso(role, u.email, provenDomains)) {
            if (logins.some(isSsoLogin)) sso = 'linked';
            else sso = u.emailVerified ? 'allowed' : 'eligible';
        }
        let twoFactor: AdminUserRow['twoFactor'] = 'sso';
        if (u.twoFactorEnabled) twoFactor = 'on';
        else if (hasPassword(logins)) twoFactor = 'off';
        return {
            id: u.id,
            name: u.name,
            email: u.email,
            role,
            createdAt: u.createdAt,
            lastActiveAt,
            teams: (teamsByUser.get(u.id) ?? []).map(({ id, name }) => ({ id, name })),
            sso,
            promotionNeedsPassword: promotionNeedsPassword(logins),
            twoFactor,
            deactivatedAt: u.deactivatedAt ?? undefined,
        };
    });
}
