// The sending side of an invitation. When the organizer of an event invites, changes or cancels, this tells each
// guest as the stamp on their line says: a member gets the change in their own Home, a REQUEST taking the decision a
// mailed one takes, a line with no stamp gets an email, and a stamp whose account is gone reaches nobody. Every message
// about a repeating event carries its moved and removed occurrences. The event writes call it once they commit, such
// as a save or a delete, and a guest's answer goes back to the organizer as their copy's link says.

import type { Attendee, CalendarEvent, Organizer } from '@workspace/lib/types/calendar';
import type { Reference } from '@workspace/lib/types/owner';
import { parseReference } from '@workspace/lib/types/owner';
import { getServerSettings } from '../config/server-settings';
import type { Home } from '../home';
import { pushToHomes } from '../home/home-relay';
import type { EventToBuild } from '../ical/ical-component';
import type { ParsedEvent, RecurrenceId } from '../ical/ical-parse';
import { computeOccurrenceTimes } from '../ical/wall-clock';
import type { OutboundICalEvent } from '../mailer/mailer';
import { sendMail } from '../mailer/mailer';
import type { User } from '../user';
import { referenceOfUser, resolveReference } from '../user/references';
import { composeCancelEmail, composeInviteEmail, composeInviteRequest, composeRsvpReply } from './imip';
import type { Answerer, InvitationRequest } from './types';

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
    const named = await withTodaysAddress(organizer);
    const oldEmails = new Set(oldAttendees.map((a) => a.email.toLowerCase()));
    const newEmails = new Set(newAttendees.map((a) => a.email.toLowerCase()));
    const selves = [user, organizerHome.user].map((self) => ({ ref: referenceOfUser(self), email: self.email }));
    const notSelf = (a: Attendee) => !selves.some((self) => isAttendee(a, self));
    let request: OutboundICalEvent | undefined;

    for (const attendee of newAttendees.filter(notSelf)) {
        const updated = oldEmails.has(attendee.email.toLowerCase());
        try {
            const reach = await reachOf(attendee);
            if (reach?.by === 'mail') {
                request ??= composeInviteRequest(event, named, series, exceptions);
                const mail = composeInviteEmail(event, named, [attendee], request, updated);
                sendMail(mail).catch((err) => console.error('Failed to send iMIP invite:', err));
            } else if (reach) {
                await pushToHomes([reach.member.id], {
                    type: 'calendar:request',
                    ...invitationRequest(named, referenceOfUser(user), attendee.email, event, series, exceptions),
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
    await propagateCancellation(organizerHome, named, event, removed, series);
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
    const occurrence = occurrenceRevision(event, series);
    const named = await withTodaysAddress(organizer);
    for (const attendee of attendees) {
        try {
            const reach = await reachOf(attendee);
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

// The link a guest's copy carries decides who hears the answer: a sender by mail hears by mail, a Home on this server
// through it. A copy with no link, such as an invitation a phone stored, tells nobody: its ORGANIZER is only text.
// `recurrenceDate` names the one occurrence answered; a copy of one date answers for it over the relay anyway.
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
        recurrenceDate: recurrenceDate ?? answeredOccurrence(event),
    });
}

// Whether an attendee line is `who`: a line with a stamp by the stamp alone, so it is never someone else who holds its
// address now, and a line with none by its address.
export function isAttendee(attendee: Attendee, who: Answerer): boolean {
    if (attendee.ref) return attendee.ref === who.ref;
    return !!who.email && attendee.email.toLowerCase() === who.email.toLowerCase();
}

// The organizer as the Home that holds the event names it: its own id, whatever the file stores.
type HomeOrganizer = Organizer & { userId: Reference };

// A guest answers the ORGANIZER, and only the calendar's own Home holds the event, so every message names the one its
// file stores. A file that stores none is organized by the Home's user, or on a team, which has no address, by `user`.
export function organizerOf(organizerHome: Home, user: User | undefined, stored?: Organizer): HomeOrganizer {
    const userId = referenceOfUser(organizerHome.user);
    if (stored) return { ...stored, userId };
    const named = organizerHome.user.email ? organizerHome.user : user;
    return named
        ? { userId, email: named.email, name: named.name, ref: referenceOfUser(named) }
        : { userId, email: '' };
}

// A member's address can change, so a message names the address the organizer's stamp holds today. An organizer whose
// account is gone keeps the address the file stores.
async function withTodaysAddress<Named extends Organizer>(organizer: Named): Promise<Named> {
    const [member] = organizer.ref ? await resolveReference(organizer.ref) : [];
    return member ? { ...organizer, email: member.email } : organizer;
}

// Where a guest line reaches: a stamped member's Home, or for a line with no stamp the address's mailbox, as an
// outsider's. A stamp whose account is gone reaches nobody, as the new holder of its address is someone else.
async function reachOf(attendee: Attendee): Promise<{ by: 'home'; member: User } | { by: 'mail' } | null> {
    if (!attendee.ref) return { by: 'mail' };
    const [member] = await resolveReference(attendee.ref);
    return member ? { by: 'home', member } : null;
}

// The REQUEST one guest on this server gets. A series carries its master and every exception, and an occurrence the
// guest isn't on travels as cancelled. One occurrence names its series' id and key, so the guest's series takes it.
function invitationRequest(
    organizer: HomeOrganizer,
    createByUserId: Reference,
    email: string,
    event: CalendarEvent,
    series: CalendarEvent | undefined,
    exceptions: readonly CalendarEvent[],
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
    const address = email.toLowerCase();
    const isOn = (e: CalendarEvent) => !!e.data?.attendees?.some((a) => a.email.toLowerCase() === address);
    const requested = exceptions.map((e) =>
        requestedEvent(isOn(e) ? e : { ...e, status: 'cancelled' }, e.recurrenceDate, organizer),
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

// Set only for a copy that is one occurrence of a series the guest does not hold. An exception answers through the
// master it hangs on.
function answeredOccurrence(event: EventToBuild): string | undefined {
    return event.parentEventId ? undefined : (event.recurrenceDate ?? undefined);
}

// The revision its receiver orders the removal against; undefined for a message about the whole series.
function occurrenceRevision(
    event: CalendarEvent,
    series: CalendarEvent | undefined,
): { recurrenceDate: string; sequence: number; dtstamp: Date } | undefined {
    const recurrenceDate = series && event.recurrenceDate;
    return recurrenceDate ? { recurrenceDate, sequence: event.sequence, dtstamp: event.updatedAt } : undefined;
}
