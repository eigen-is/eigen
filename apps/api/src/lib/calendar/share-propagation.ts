// Carries a change of a calendar's shares or name out of its owner's Home. propagateCalendarShare tells every user the
// calendar is or was shared with, a team's members included, so their Home keeps it with its name and the permission
// they now have, or drops it. Calendar calls it when a save sends the shares or changes the name, and after a delete.

import type { CalendarItem, CalendarShare } from '@workspace/lib/types/calendar';
import { referenceKind } from '@workspace/lib/types/owner';
import { callerOf } from '../drive/acl';
import type { Home } from '../home';
import { TeamHome } from '../home';
import { pushToHomes } from '../home/home-relay';
import { addRegistryEntry } from '../share';
import { getMemberships } from '../user';
import { referenceOfUser, resolveReferences } from '../user/references';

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
