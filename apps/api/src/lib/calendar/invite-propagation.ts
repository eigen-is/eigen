// The sending side of an invitation. When the organizer invites, changes or cancels, this tells each guest as the
// stamp on their line says: a member gets the change in their own Home, a REQUEST taking the decision a mailed one
// takes, and a line with no stamp gets an email, unless this server hosts its mailbox. A stamp whose account is gone
// reaches nobody. A message about a repeating event carries its moved and removed occurrences. The event writes call
// this once they commit, and a guest's answer goes back to the organizer as their copy's link says.

import { isAttendee } from '@workspace/lib/calendar/calendar-utils';
import type { Attendee, CalendarEvent, Organizer } from '@workspace/lib/types/calendar';
import type { Reference } from '@workspace/lib/types/owner';
import { parseReference, referenceKind } from '@workspace/lib/types/owner';
import { isHostedAddress } from '../config/server-config';
import { getServerSettings } from '../config/server-settings';
import type { Home } from '../home';
import { pushToHomes } from '../home/home-relay';
import type { EventToBuild } from '../ical/ical-component';
import type { ParsedEvent, RecurrenceId } from '../ical/ical-parse';
import { computeOccurrenceTimes } from '../ical/wall-clock';
import type { OutboundICalEvent } from '../mailer/mailer';
import { sendMail } from '../mailer/mailer';
import type { User } from '../user';
import { calendarPersonOf, referenceOfUser, resolveReferences } from '../user/references';
import { composeCancelEmail, composeInviteEmail, composeInviteRequest, composeRsvpReply } from './imip';
import type { InvitationRequest } from './types';

// `series` set means `event` is one occurrence, and the messages name the series id plus its key. Every message about
// a series carries its `exceptions`, so a guest's copy never shows a moved or deleted date at its old slot.
export async function propagateInvitation(
    organizerHome: Home,
    organizer: HomeOrganizer,
    event: CalendarEvent,
    user: User,
    oldAttendees: readonly Attendee[],
    newAttendees: readonly Attendee[],
    series?: CalendarEvent,
    exceptions: readonly CalendarEvent[] = [],
): Promise<void> {
    const newEmails = new Set(newAttendees.map((a) => a.email.toLowerCase()));
    // On a team's own event the member who saves it is a guest like any other.
    const selves = organizedByTeam(organizer) ? [organizerHome.user] : [user, organizerHome.user];
    const notSelf = (a: Attendee) => !selves.some((self) => isAttendee(a, calendarPersonOf(self)));
    const invited = newAttendees.filter(notSelf);
    const accounts = await resolveReferences(referencesOf(organizer, invited));
    const named = withTodaysAddress(organizerHome, organizer, accounts);
    const guestLists = exceptions.map((e) => ({
        exception: e,
        guests: new Set(e.data?.attendees?.map((a) => a.email.toLowerCase())),
    }));
    let request: OutboundICalEvent | undefined;

    for (const attendee of invited) {
        // A line whose stamp changed reaches someone new, who gets the event as a new invitation.
        const address = attendee.email.toLowerCase();
        const updated = oldAttendees.some((a) => a.ref === attendee.ref && a.email.toLowerCase() === address);
        try {
            const reach = reachOf(attendee, accounts);
            if (reach?.by === 'mail') {
                if (!named.email) {
                    console.warn(`Skipped the iMIP invitation to ${attendee.email}: the organizer has no address`);
                    continue;
                }
                request ??= composeInviteRequest(event, named, series, exceptions);
                const mail = composeInviteEmail(event, named, [attendee], request, updated);
                sendMail(mail).catch((err) => console.error('Failed to send iMIP invite:', err));
            } else if (reach) {
                await pushToHomes([reach.member.id], {
                    type: 'calendar:request',
                    ...invitationRequest(named, referenceOfUser(user), address, event, series, guestLists),
                });
                if (!updated && getServerSettings().notifications.email.userOnCalendarInvite) {
                    // A local recipient has the event from pushToHomes, so an iMIP attachment would update it twice.
                    const mail = composeInviteEmail(event, named, [{ ...attendee, email: reach.member.email }]);
                    sendMail(mail).catch((err) => console.error('Failed to send Eigen invite email:', err));
                }
            }
        } catch (error) {
            console.error('Failed to send invitation:', error);
        }
    }

    const removed = oldAttendees.filter((a) => notSelf(a) && !newEmails.has(a.email.toLowerCase()));
    await propagateCancellation(organizerHome, organizer, event, removed, series);
}

// `attendees` is who held the event, because a cancelled occurrence is an EXDATE with no guest list of its own. A
// member's copy goes, and a mailbox gets a CANCEL.
export async function propagateCancellation(
    organizerHome: Home,
    organizer: Organizer,
    event: CalendarEvent,
    attendees: readonly Attendee[],
    series?: CalendarEvent,
): Promise<void> {
    if (attendees.length === 0) return;
    const occurrence = occurrenceRevision(event, series);
    const accounts = await resolveReferences(referencesOf(organizer, attendees));
    const named = withTodaysAddress(organizerHome, organizer, accounts);
    for (const attendee of attendees) {
        try {
            const reach = reachOf(attendee, accounts);
            if (reach?.by === 'mail') {
                if (!named.email) {
                    console.warn(`Skipped the iMIP cancel to ${attendee.email}: the organizer has no address`);
                    continue;
                }
                const mail = composeCancelEmail(event, named, [attendee], series);
                sendMail(mail).catch((err) => console.error('Failed to send iMIP cancel:', err));
            } else if (reach) {
                await pushToHomes([reach.member.id], {
                    type: 'calendar:invitation-removal',
                    orgEventId: series?.id ?? event.id,
                    orgUserId: referenceOfUser(organizerHome.user),
                    occurrence,
                });
            }
        } catch (error) {
            console.error('Failed to cancel invitation:', error);
        }
    }
}

// The copy's link decides who hears the answer: a sender by mail by mail, a Home on this server through it, and nobody
// for a copy with none, such as a phone's. A copy of one date answers for that date, an exception through its master.
export function answerOrganizer(
    event: EventToBuild,
    user: User,
    status: Attendee['status'],
    recurrenceDate?: string,
): void {
    const link = parseReference(event.data?.organizer?.userId ?? '');
    const organizerEventId = event.data?.organizerEventId;
    if (!link || !organizerEventId) return;
    if (link.kind === 'email') {
        const mail = composeRsvpReply(event, user.email, user.name ?? user.email, status, recurrenceDate);
        sendMail(mail).catch((err) => console.error('Failed to send iMIP reply:', err));
        return;
    }
    pushToHomes([link.ref], {
        type: 'calendar:rsvp',
        eventId: organizerEventId,
        attendee: referenceOfUser(user),
        status,
        recurrenceDate: recurrenceDate ?? (event.parentEventId ? undefined : (event.recurrenceDate ?? undefined)),
    });
}

// The organizer as the Home that holds the event names it: its own id, whatever the file stores.
type HomeOrganizer = Organizer & { userId: Reference };

// A guest answers the ORGANIZER, and only the calendar's own Home holds the event, so every message names the one its
// file stores. A file that stores none is organized by the Home's user, or on a team by the team while its address
// takes a guest's reply, else by `user`.
export function organizerOf(organizerHome: Home, user: User | undefined, stored?: Organizer): HomeOrganizer {
    const userId = referenceOfUser(organizerHome.user);
    if (stored) return { ...stored, userId };
    const { address, internalOnly } = organizerHome.teamAddress;
    if (address && !internalOnly) return { userId, email: address, name: organizerHome.user.name, ref: userId };
    const named = organizerHome.user.email ? organizerHome.user : user;
    return named
        ? { userId, email: named.email, name: named.name, ref: referenceOfUser(named) }
        : { userId, email: '' };
}

// The people behind the organizer's and the guests' stamps, for one read of their accounts. A team organizer is its
// own Home, whose address withTodaysAddress reads.
function referencesOf(organizer: Organizer, attendees: readonly Attendee[]): Reference[] {
    return [organizer.ref, ...attendees.map((a) => a.ref)].filter(
        (ref): ref is Reference => ref !== undefined && referenceKind(ref) !== 'team',
    );
}

// A member's or a team's address can change, so a message names the address the organizer's stamp holds today. An
// organizer whose account is gone keeps the address the file stores, and a team that holds none names none.
function withTodaysAddress<Named extends Organizer>(
    organizerHome: Home,
    organizer: Named,
    accounts: ReadonlyMap<Reference, User[]>,
): Named {
    if (organizedByTeam(organizer)) {
        return { ...organizer, email: organizerHome.teamAddress.address ?? '' };
    }
    const [member] = organizer.ref ? (accounts.get(organizer.ref) ?? []) : [];
    return member ? { ...organizer, email: member.email } : organizer;
}

function organizedByTeam(organizer: Organizer): boolean {
    return !!organizer.ref && referenceKind(organizer.ref) === 'team';
}

// A stamp whose account is gone reaches nobody, as its address may be someone else's now, and so does an unstamped line
// whose mailbox this server hosts: a person here gets a copy in their calendar, never a mail.
function reachOf(
    attendee: Attendee,
    accounts: ReadonlyMap<Reference, User[]>,
): { by: 'home'; member: User } | { by: 'mail' } | null {
    if (!attendee.ref) return isHostedAddress(attendee.email) ? null : { by: 'mail' };
    const [member] = accounts.get(attendee.ref) ?? [];
    return member ? { by: 'home', member } : null;
}

// The REQUEST one guest on this server gets. A series carries its master and every exception, and an occurrence the
// guest isn't on travels as cancelled. One occurrence names its series' id and key, so the guest's series takes it.
function invitationRequest(
    organizer: HomeOrganizer,
    createByUserId: Reference,
    address: string,
    event: CalendarEvent,
    series: CalendarEvent | undefined,
    guestLists: readonly { exception: CalendarEvent; guests: ReadonlySet<string> }[],
): InvitationRequest {
    const link = {
        organizerEmail: organizer.email.toLowerCase(),
        organizerEventId: series?.id ?? event.id,
        organizerUserId: organizer.userId,
        createByUserId,
    };
    if (series) {
        // A guest without the series can name the occurrence only as the series does: its original slot, in its zone.
        const key = event.recurrenceDate;
        const recurrenceId =
            key && !series.allDay
                ? { instant: computeOccurrenceTimes(series, key).startTime, timezone: series.timezone }
                : null;
        return { link, events: [requestedEvent(event, key, organizer, recurrenceId)] };
    }
    const requested = guestLists.map(({ exception, guests }) =>
        requestedEvent(
            guests.has(address) ? exception : { ...exception, status: 'cancelled' },
            exception.recurrenceDate,
            organizer,
        ),
    );
    return { link, events: [requestedEvent(event, null, organizer), ...requested] };
}

// The REQUEST a guest on this server files, through the same decision as a mailed one. It names no Eigen stamp and no
// reminder, and lists the guests alone, as the organizer's own list has them.
function requestedEvent(
    event: CalendarEvent,
    recurrenceDate: string | null,
    organizer: Organizer,
    recurrenceId: RecurrenceId | null = null,
): ParsedEvent {
    return {
        uid: event.uid,
        title: event.title,
        description: event.description,
        location: event.location,
        startTime: event.startTime,
        endTime: event.endTime,
        allDay: event.allDay,
        rrule: event.rrule,
        timezone: event.timezone,
        status: event.status,
        sequence: event.sequence,
        // The organizer's own revision, so the guest can order this message against the next: the fan-out is unordered.
        dtstamp: event.updatedAt,
        recurrenceDate,
        recurrenceId,
        data: { organizer, attendees: event.data?.attendees },
    };
}

// The revision its receiver orders the removal against; undefined for a message about the whole series.
function occurrenceRevision(
    event: CalendarEvent,
    series: CalendarEvent | undefined,
): { recurrenceDate: string; sequence: number; dtstamp: Date } | undefined {
    const recurrenceDate = series && event.recurrenceDate;
    return recurrenceDate ? { recurrenceDate, sequence: event.sequence, dtstamp: event.updatedAt } : undefined;
}
