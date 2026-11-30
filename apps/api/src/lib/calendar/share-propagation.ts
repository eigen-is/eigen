// Carries a change to a shared calendar out of its owner's Home. notifySharedCalendarUsers sends one of
// the owner's calendar events to the open tabs of the users it is shared with by name.
// propagateCalendarShare tells every user who gains or loses the calendar, a team's members included,
// so their Home adds or drops it with the permission they now have. Calendar calls both.

import type { CalendarItem, CalendarShare } from '@workspace/lib/types/calendar';
import { parseReference } from '@workspace/lib/types/owner';
import type { SSEvent } from '@workspace/lib/types/sse';
import { callerOf } from '../drive/acl';
import type { Home } from '../home';
import { TeamHome } from '../home';
import { broadcastToHomes, pushToHomes } from '../home/home-relay';
import { addRegistryEntry } from '../share';
import type { User } from '../user';
import { getMemberships } from '../user';
import { referenceOfUser, resolveReference } from '../user/references';

export async function notifySharedCalendarUsers(
    ownerHome: Home,
    calendar: CalendarItem,
    event: SSEvent,
): Promise<void> {
    // Only the people it is shared with by name hear it. A team's members refetch a team calendar themselves, and
    // looking up every member on every change would cost more. A Home that is not open has no tab to tell.
    const userIds = new Set<string>();
    for (const share of calendar.shares ?? []) {
        if (parseReference(share.targetId)?.kind === 'person') userIds.add(share.targetId);
    }
    userIds.delete(ownerHome.user.id);
    broadcastToHomes(userIds, event);
}

export async function propagateCalendarShare(
    ownerHome: Home,
    calendar: CalendarItem,
    oldShares: CalendarShare[] | null,
): Promise<void> {
    const targets = new Map<string, User>();
    for (const share of [...(oldShares ?? []), ...(calendar.shares ?? [])]) {
        // A team's share waits in the registry for whoever joins the team later.
        if (parseReference(share.targetId)?.kind === 'team') await addRegistryEntry(ownerHome.user.id, share.targetId);
        // A former member's share reaches nobody, as nobody holds their id.
        for (const member of await resolveReference(share.targetId)) targets.set(member.id, member);
    }

    // The owner can be a member of a team the calendar is shared with.
    targets.delete(ownerHome.user.id);

    for (const member of targets.values()) {
        try {
            const memberships = await getMemberships(member.id);
            const permission = await ownerHome.calendar.checkPermission(calendar.id, callerOf(member, memberships));

            await pushToHomes([member.id], {
                type: 'calendar:share',
                ownerId: ownerHome.user.id,
                calendarId: calendar.id,
                name: calendar.name,
                permission,
                actor: ownerHome instanceof TeamHome ? undefined : referenceOfUser(ownerHome.user),
                actorName: ownerHome.user.name,
            });
        } catch (error) {
            console.error('Failed to propagate calendar share:', error);
        }
    }
}
