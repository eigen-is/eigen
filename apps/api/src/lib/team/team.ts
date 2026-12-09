// Reads the teams in the server's auth database: a team by its id, its members, and the teams of given accounts. The
// team routes, the ACL and a team's Home call these, such as to list a team's members or to tell whether one exists.

import { eq, inArray } from 'drizzle-orm';
import { team, teamMember, user } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../auth/auth';

export async function getTeam(teamId: string) {
    const db = getAuthDrizzleDb();
    return await db.select({ id: team.id, name: team.name }).from(team).where(eq(team.id, teamId)).get();
}

export async function getTeamExists(teamId: string) {
    return (await getTeam(teamId)) !== undefined;
}

export async function getTeamMembers(teamId: string) {
    const db = getAuthDrizzleDb();
    return db
        .select()
        .from(teamMember)
        .innerJoin(user, eq(teamMember.userId, user.id))
        .where(eq(teamMember.teamId, teamId))
        .all();
}

// The memberships of the given accounts, looked up by account and never by team, so it costs what the accounts cost
// however big a team is.
export async function getTeamMembershipsOf(userIds: readonly string[]) {
    const db = getAuthDrizzleDb();
    return db
        .select({ userId: teamMember.userId, teamId: teamMember.teamId })
        .from(teamMember)
        .where(inArray(teamMember.userId, [...userIds]))
        .all();
}
