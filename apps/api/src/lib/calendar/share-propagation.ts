// Carries a change to a calendar out of its owner's Home. notifyCalendarReaders sends one of the owner's calendar
// events to the open tabs of everyone else who may read it: the people and teams a person's calendar is shared with,
// or the members of the team that owns it.
// propagateCalendarShare tells every user who gains or loses the calendar, a team's members included,
// so their Home adds or drops it with the permission they now have. Calendar calls both.

import type { CalendarItem, CalendarShare } from '@workspace/lib/types/calendar';
import { parseReference, referenceKind } from '@workspace/lib/types/owner';
import type { SSEvent } from '@workspace/lib/types/sse';
import { callerOf } from '../drive/acl';
import { loadedReaders } from '../drive/sse-events';
import type { Home } from '../home';
import { TeamHome } from '../home';
import { broadcastToHomes, pushToHomes } from '../home/home-relay';
import { addRegistryEntry } from '../share';
import { getMemberships } from '../user';
import { referenceOfUser, resolveReferences } from '../user/references';

// Callers don't wait for it, so a failed lookup never fails or slows the change it reports.
export async function notifyCalendarReaders(ownerHome: Home, calendar: CalendarItem, event: SSEvent): Promise<void> {
    const ownerId = ownerHome.user.id;
    const owner = parseReference(ownerId);
    // Every member may read a team's calendar, and nobody else: a share on it only raises what a member may do.
    const readers = owner?.kind === 'team' ? [owner.ref] : (calendar.shares ?? []).map((share) => share.targetId);
    if (readers.length === 0) return;
    try {
        broadcastToHomes(await loadedReaders(ownerId, readers), event);
    } catch (err) {
        console.error(`calendar: telling the readers of ${ownerId} failed`, err);
    }
}

export async function propagateCalendarShare(
    ownerHome: Home,
    calendar: CalendarItem,
    oldShares: readonly CalendarShare[] | null,
): Promise<void> {
    const shares = [...(oldShares ?? []), ...(calendar.shares ?? [])];
    // A team's share waits in the registry for whoever joins the team later.
    for (const share of shares) {
        if (referenceKind(share.targetId) === 'team') await addRegistryEntry(ownerHome.user.id, share.targetId);
    }
    // A former member's share reaches nobody, as nobody holds their id.
    const accounts = await resolveReferences(shares.map((share) => share.targetId));
    const targets = new Map([...accounts.values()].flat().map((member) => [member.id, member]));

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
