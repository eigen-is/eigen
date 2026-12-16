// Reconciliation: when a guest signs in or someone joins or leaves a team, it asks each owner what it currently shares
// with the user, such as shared paths and calendars, and delivers that to the user's home. The share registry names the
// owners who shared with an address or a team. A member's account waits for nothing: a share names a member by id. An
// owner's current shares decide what arrives, so an entry left by a revoked share delivers nothing.

import { parseOwnerId, teamOwnerId } from '@workspace/lib/types';
import { homeFolderExists } from '../config/paths';
import { callerOf } from '../drive/acl';
import { getFromHomes, pushToHomes } from '../home/home-relay';
import { getTeam } from '../team';
import type { Memberships, User } from '../user';
import { getMemberships, getUserById, isGuest } from '../user';
import { referenceOfUser } from '../user/references';
import { getEntriesForTarget } from './registry';

// Without a team, the target is the user's own reference, which the registry holds only for a guest. With one, the
// team's own paths are asked too: a member sees them in the team drive, so their push drops a row from before the join.
export async function reconcileShares(user: User, teamId?: string): Promise<void> {
    const target = teamId ? teamOwnerId(teamId) : referenceOfUser(user);
    const fromUserIds = await getEntriesForTarget(target);
    if (teamId) fromUserIds.push(target);
    const memberships = await getMemberships(user.id);
    for (const fromUserId of fromUserIds) {
        await reconcileSource(user, memberships, fromUserId, target);
    }
}

// A member who left no longer sees the team's paths in its drive, so each one still shared with them, by name or
// through another team, gets its row.
export async function reconcileLeftTeam(user: User, teamId: string): Promise<void> {
    const team = teamOwnerId(teamId);
    await reconcileSource(user, await getMemberships(user.id), team, team);
}

async function reconcileSource(user: User, memberships: Memberships, fromUserId: string, target: string) {
    try {
        // A team source has no user row, and a team shares drive paths only.
        const parsed = parseOwnerId(fromUserId);
        const team = parsed.type === 'team' ? await getTeam(parsed.id) : null;
        const owner = parsed.type === 'team' ? null : await getUserById(fromUserId);
        const actor = team
            ? { actorName: team.name }
            : owner && { actor: referenceOfUser(owner), actorName: owner.name };
        if (!actor) return;

        const paths = (await getFromHomes([fromUserId], 'drive:shared-with', { user })).get(fromUserId) ?? [];
        for (const path of paths) {
            await pushToHomes([user.id], { type: 'drive:acl-change', path, acl: path.acl, ...actor });
        }

        // A guest's home has no calendar, so a read would scan the owner's calendar for nothing.
        if (!owner || isGuest(user)) return;
        const source = [fromUserId].filter(homeFolderExists);
        const shares = await getFromHomes(source, 'calendar:shared-with', callerOf(user, memberships));
        for (const result of shares.get(fromUserId) ?? []) {
            await pushToHomes([user.id], {
                type: 'calendar:share',
                ownerId: fromUserId,
                calendarId: result.calendarId,
                name: result.name,
                permission: result.permission,
                actor: referenceOfUser(owner),
                actorName: owner.name,
            });
        }
    } catch (error) {
        console.error(`Failed to reconcile shares from ${fromUserId} to ${target} for user ${user.id}:`, error);
    }
}
