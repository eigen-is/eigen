// The teams the signed-in user belongs to, each with its members by reference and today's address, its mailbox's
// addresses, its enabled mounts and its calendars, for the apps' team lists and pickers. It asks each team's home for the
// mounts and the calendars and reads the rest from the auth database, so a team whose home fails to answer still lists,
// without those two. The aliases are those whose mail lands in the mailbox, the ones it may write from. The my-teams
// route calls it.

import { teamOwnerId } from '@workspace/lib/types/owner';
import type { MyTeam } from '@workspace/lib/types/settings';
import { homeFolderExists } from '../config/paths';
import { getFromHomes } from '../home/home-relay';
import { mailboxOf } from '../mail/recipient-lookup';
import { getMemberships } from '../user';
import { referenceOfUser } from '../user/references';
import { getTeam, getTeamMembers } from './team';
import { getTeamAliases, teamMailboxAddress } from './team-address';

export async function listMyTeams(userId: string): Promise<MyTeam[]> {
    const { teamIds } = await getMemberships(userId);
    const owners = teamIds.map(teamOwnerId);
    const [mountsOf, calendarsOf, teams] = await Promise.all([
        getFromHomes(owners, 'team:mounts', null),
        getFromHomes(owners.filter(homeFolderExists), 'calendar:calendars', null),
        Promise.all(
            teamIds.map((teamId) => Promise.all([teamId, getTeam(teamId), getTeamMembers(teamId), aliasesOf(teamId)])),
        ),
    ]);

    return teams.map(([teamId, team, members, mailAliases]) => {
        const mailAddress = teamMailboxAddress(teamId);
        return {
            id: teamId,
            name: team?.name ?? teamId,
            members: members.map(({ user }) => ({ ref: referenceOfUser(user), email: user.email, name: user.name })),
            mounts: mountsOf.get(teamOwnerId(teamId)) ?? [],
            calendars: (calendarsOf.get(teamOwnerId(teamId)) ?? []).map(({ id, name, color }) => ({ id, name, color })),
            mailAddress,
            mailAliases: mailAddress ? mailAliases : [],
        };
    });
}

async function aliasesOf(teamId: string): Promise<string[]> {
    const aliases = getTeamAliases(teamId);
    const lands = await Promise.all(
        aliases.map(async (alias) => (await mailboxOf(alias))?.ownerId === teamOwnerId(teamId)),
    );
    return aliases.filter((_, i) => lands[i]);
}
