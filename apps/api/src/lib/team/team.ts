// Reads the teams in the server's auth database: a team by its id, its members, and the member ids of given teams. The
// team routes, the ACL and a team's Home call these, such as to list a team's members or to tell whether one exists.

import { eq, inArray } from 'drizzle-orm';
import { team, teamMember, user } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../auth/auth';

export async function getTeam(teamId: string): Promise<Pick<typeof team.$inferSelect, 'id' | 'name'> | undefined> {
    const db = getAuthDrizzleDb();
    return await db.select({ id: team.id, name: team.name }).from(team).where(eq(team.id, teamId)).get();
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

export async function getTeamMemberIds(teamIds: readonly string[]): Promise<string[]> {
    const db = getAuthDrizzleDb();
    const rows = db
        .select({ userId: teamMember.userId })
        .from(teamMember)
        .where(inArray(teamMember.teamId, [...teamIds]))
        .all();
    return rows.map((row) => row.userId);
}
