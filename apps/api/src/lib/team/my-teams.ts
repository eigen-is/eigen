// The teams the signed-in user belongs to, each with its members by reference and today's address, its enabled
// mounts, its calendars and its mailbox's address, for the apps' team lists and pickers. It reads the teams from the
// auth database and asks each team's home for the rest, so a team whose home fails to answer still lists, without what
// that home would have added. The my-teams route calls it.

import { teamOwnerId } from '@workspace/lib/types/owner';
import type { MyTeam } from '@workspace/lib/types/settings';
import { homeFolderExists } from '../config/paths';
import { getFromHomes } from '../home/home-relay';
import { getMemberships } from '../user';
import { referenceOfUser } from '../user/references';
import { getTeam, getTeamMembers } from './team';

export async function listMyTeams(userId: string): Promise<MyTeam[]> {
    const { teamIds } = await getMemberships(userId);
    const owners = teamIds.map(teamOwnerId);
    const [mountsOf, calendarsOf, mailAddressOf, teams] = await Promise.all([
        getFromHomes(owners, 'team:mounts', null),
        getFromHomes(owners.filter(homeFolderExists), 'calendar:calendars', null),
        getFromHomes(owners, 'team:mail-address', null),
        Promise.all(teamIds.map((teamId) => Promise.all([teamId, getTeam(teamId), getTeamMembers(teamId)]))),
    ]);

    return teams.map(([teamId, team, members]) => ({
        id: teamId,
        name: team?.name ?? teamId,
        members: members.map(({ user }) => ({ ref: referenceOfUser(user), email: user.email, name: user.name })),
        mounts: mountsOf.get(teamOwnerId(teamId)) ?? [],
        calendars: (calendarsOf.get(teamOwnerId(teamId)) ?? []).map(({ id, name, color }) => ({ id, name, color })),
        mailAddress: mailAddressOf.get(teamOwnerId(teamId)) ?? null,
    }));
}
