// The sending side of an invitation. After the organizer's own web write, guestMessages decides who hears what, and
// this tells each guest as the stamp on their line says: a member gets the change in their own Home, a REQUEST taking
// the decision a mailed one takes, and a line with no stamp gets an email, unless this server hosts its mailbox. A
// stamp whose account is gone reaches nobody. A guest's answer goes back to the organizer as their copy's link says.

import { guestKey, isAttendee } from '@workspace/lib/calendar/calendar-utils';
import type { Attendee, CalendarEvent, Organizer } from '@workspace/lib/types/calendar';
import type { Reference } from '@workspace/lib/types/owner';
import { parseReference, referenceKind } from '@workspace/lib/types/owner';
import { cleanAddress } from '@workspace/lib/validation';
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
import { guestMessages } from './guest-messages';
import { composeCancelEmail, composeInviteEmail, composeInviteRequest, composeRsvpReply } from './imip';
import type { InvitationRequest, Series } from './types';

// Once the organizer's own web write commits, each guest it concerns hears it once, the way their line reaches them.
// The saver, and on a person's calendar its owner, hold the event already.
export async function tellGuests(organizerHome: Home, user: User, before: Series | null, after: Series): Promise<void> {
    // An event that lost its last guests names no organizer any more, so their cancellation names the one they held.
    const events = [after, before].flatMap((series) => (series ? [series.master, ...series.dates] : []));
    const organizer = organizerOf(organizerHome, user, events.find((e) => e.data?.organizer)?.data?.organizer);
    // On a team's calendar the member who saves is a guest like any other, unless they organize the event.
    const onTeam = referenceKind(organizer.userId) === 'team';
    const selves = onTeam ? [organizer] : [user, organizerHome.user].map(calendarPersonOf);
    const messages = guestMessages(before, after).filter((m) => !selves.some((self) => isAttendee(m.guest, self)));
    if (messages.length === 0) return;
    const guests = messages.map(({ guest }) => guest);
    const accounts = await resolveReferences(referencesOf(organizer, guests));
    const named = withTodaysAddress(organizerHome, organizer, accounts);
    // A guest on this server gets each date they aren't on as cancelled, so who each date lists is read once.
    const listedOn = new Map(after.dates.map((date) => [date, new Set(date.data?.attendees?.map(guestKey))]));
    // Nothing in a mailed file differs per guest, and its size is guests × dates, so each item's is built once.
    const files = new Map<CalendarEvent | null, OutboundICalEvent>();

    for (const { guest, method, isNew, date, master } of messages) {
        const event = date ?? master;
        const series = date ? master : undefined;
        try {
            const reach = reachOf(guest, accounts);
            if (reach?.by === 'mail') {
                if (!named.email) {
                    const what = method === 'CANCEL' ? 'cancel' : 'invitation';
                    console.warn(`Skipped the iMIP ${what} to ${guest.email}: the organizer has no address`);
                    continue;
                }
                if (method === 'CANCEL') {
                    sendMail(composeCancelEmail(event, named, [guest], series)).catch((err) =>
                        console.error('Failed to send iMIP cancel:', err),
                    );
                    continue;
                }
                const file = files.get(date) ?? composeInviteRequest(event, named, series, date ? [] : after.dates);
                files.set(date, file);
                const mail = composeInviteEmail(event, named, [guest], file, !isNew);
                sendMail(mail).catch((err) => console.error('Failed to send iMIP invite:', err));
            } else if (reach && method === 'CANCEL') {
                await pushToHomes([reach.member.id], {
                    type: 'calendar:invitation-removal',
                    orgEventId: master.id,
                    orgUserId: referenceOfUser(organizerHome.user),
                    occurrence: date?.recurrenceDate
                        ? { recurrenceDate: date.recurrenceDate, sequence: date.sequence, dtstamp: date.updatedAt }
                        : undefined,
                });
            } else if (reach) {
                // No update rewrites a copy's organizer, so a copy never starts without an address.
                const stored = named.email ? named : organizer;
                await pushToHomes([reach.member.id], {
                    type: 'calendar:request',
                    ...invitationRequest(stored, referenceOfUser(user), guestKey(guest), event, series, listedOn),
                });
                if (
                    isNew &&
                    reach.member.id !== user.id &&
                    getServerSettings().notifications.email.userOnCalendarInvite
                ) {
                    // A local recipient has the event from pushToHomes, so an iMIP attachment would update it twice.
                    const mail = composeInviteEmail(event, named, [{ ...guest, email: reach.member.email }]);
                    sendMail(mail).catch((err) => console.error('Failed to send Eigen invite email:', err));
                }
            }
        } catch (error) {
            console.error(`Failed to send the ${method} to a guest:`, error);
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
        const mail = composeRsvpReply(event, user.email, user.name, status);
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
// file stores. A file that stores none is organized by the Home while its mail has an address, else by `user`.
export function organizerOf(organizerHome: Home, user: User | undefined, stored?: Organizer): HomeOrganizer {
    const userId = referenceOfUser(organizerHome.user);
    if (stored) return { ...stored, userId };
    const address = organizerHome.mailAddress;
    if (address) return { userId, email: address, name: organizerHome.user.name, ref: userId };
    return user ? { userId, email: user.email, name: user.name, ref: referenceOfUser(user) } : { userId, email: '' };
}

// The organizer's and the guests' stamps, for one read of the accounts behind them.
function referencesOf(organizer: Organizer, attendees: readonly Attendee[]): Reference[] {
    return [organizer.ref, ...attendees.map((a) => a.ref)].filter((ref) => ref !== undefined);
}

// An address can change, so a message names the one the organizer's stamp holds today, and a mail none for a team
// whose mailbox is gone. An organizer whose account is gone keeps the address the file stores.
function withTodaysAddress<Named extends Organizer>(
    organizerHome: Home,
    organizer: Named,
    accounts: ReadonlyMap<Reference, User[]>,
): Named {
    if (!organizer.ref) return organizer;
    if (referenceKind(organizer.ref) === 'team') return { ...organizer, email: organizerHome.mailAddress };
    const [member] = accounts.get(organizer.ref) ?? [];
    return member ? { ...organizer, email: member.email } : organizer;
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
    key: string,
    event: CalendarEvent,
    series: CalendarEvent | undefined,
    listedOn: ReadonlyMap<CalendarEvent, ReadonlySet<string>>,
): InvitationRequest {
    const link = {
        organizerEmail: cleanAddress(organizer.email),
        organizerEventId: series?.id ?? event.id,
        organizerUserId: organizer.userId,
        createByUserId,
    };
    if (series) {
        // A guest without the series can name the occurrence only as the series does: its original slot, in its zone.
        const date = event.recurrenceDate;
        const recurrenceId =
            date && !series.allDay
                ? { instant: computeOccurrenceTimes(series, date).startTime, timezone: series.timezone }
                : null;
        return { link, events: [requestedEvent(event, date, organizer, recurrenceId)] };
    }
    const requested = [...listedOn].map(([date, guests]) =>
        requestedEvent(guests.has(key) ? date : { ...date, status: 'cancelled' }, date.recurrenceDate, organizer),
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
