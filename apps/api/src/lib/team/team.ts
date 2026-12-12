// Reads the teams in the server's auth database: a team by its id, its members, and which of given accounts are in given
// teams. The team routes, the ACL and a team's Home call these, such as to list a team's members, to tell whether one
// exists or to find which loaded Homes a team drive's event reaches.

import { eq, sql } from 'drizzle-orm';
import { team, teamMember, user } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../auth/auth';

export async function getTeam(teamId: string): Promise<Pick<typeof team.$inferSelect, 'id' | 'name'> | undefined> {
    const db = getAuthDrizzleDb();
    return db.select({ id: team.id, name: team.name }).from(team).where(eq(team.id, teamId)).get();
}

export async function getTeamExists(teamId: string): Promise<boolean> {
    return (await getTeam(teamId)) !== undefined;
}

export async function getTeamMembers(
    teamId: string,
): Promise<{ team_member: typeof teamMember.$inferSelect; user: typeof user.$inferSelect }[]> {
    const db = getAuthDrizzleDb();
    return db
        .select()
        .from(teamMember)
        .innerJoin(user, eq(teamMember.userId, user.id))
        .where(eq(teamMember.teamId, teamId))
        .all();
}

// SQLite has no statistics on this database, so it would pick the team_id index and walk the whole team: the read
// names the user_id index to cost the accounts asked about. Each list rides as one JSON value, below the variable cap.
export async function getTeamMemberIds(teamIds: readonly string[], accountIds: readonly string[]): Promise<string[]> {
    const db = getAuthDrizzleDb();
    const rows = db.all<{ userId: string }>(sql`
        SELECT ${teamMember.userId} AS userId FROM ${teamMember} INDEXED BY team_member_user_id_idx
        WHERE ${teamMember.userId} IN (SELECT value FROM json_each(${JSON.stringify(accountIds)}))
            AND ${teamMember.teamId} IN (SELECT value FROM json_each(${JSON.stringify(teamIds)}))
    `);
    return rows.map((row) => row.userId);
}
