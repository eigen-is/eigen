// The sending side of an invitation. After the organizer's own web write, guestMessages decides who hears what, and
// this tells each guest as the stamp on their line says: a member gets the change in their own Home, a REQUEST taking
// the decision a mailed one takes, and a line with no stamp gets an email, unless this server hosts its mailbox. A
// stamp whose account is gone reaches nobody. noticeUnsent tells the organizer whose mail did not leave. A guest's
// answer goes back to the organizer as their copy's link says, and the guest hears it when its mail did not leave.

import { guestKey, isAttendee } from '@workspace/lib/calendar/calendar-utils';
import { calendarUnsentTag } from '@workspace/lib/notification/tags';
import type { Attendee, CalendarEvent, Organizer } from '@workspace/lib/types/calendar';
import type { Reference } from '@workspace/lib/types/owner';
import { parseReference, referenceKind } from '@workspace/lib/types/owner';
import { cleanAddress } from '@workspace/lib/validation';
import { isHostedAddress } from '../config/server-config';
import { getServerSettings } from '../config/server-settings';
import type { Home } from '../home';
import { pushToHomes, trackDelivery } from '../home/home-relay';
import type { EventToBuild } from '../ical/ical-component';
import type { ParsedEvent, RecurrenceId } from '../ical/ical-parse';
import { computeOccurrenceTimes } from '../ical/wall-clock';
import type { OutboundICalEvent, OutboundMail } from '../mailer/mailer';
import { sendMail } from '../mailer/mailer';
import type { User } from '../user';
import { calendarPersonOf, referenceOfUser, resolveReferences } from '../user/references';
import type { Calendar } from './calendar';
import { guestMessages } from './guest-messages';
import { composeCancelEmail, composeInviteEmail, composeInviteRequest, composeRsvpReply } from './imip';
import type { GuestMessage, InvitationRequest, Series } from './types';

// How many guests a notice names before it counts the rest.
const NAMED_GUESTS = 3;

// Tells each guest a committed web write concerns once, and answers the messages whose mail did not leave. The
// calendar's Home holds the event, so its owner hears nothing, or on a team's calendar the organizer.
export async function tellGuests(
    calendar: Calendar,
    user: User,
    before: Series | null,
    after: Series,
): Promise<GuestMessage[]> {
    const organizerHome = calendar.home;
    // An event that lost its last guests names no organizer any more, so their cancellation names the one they held.
    const events = [after, before].flatMap((series) => (series ? [series.master, ...series.dates] : []));
    const organizer = organizerOf(organizerHome, user, events.find((e) => e.data?.organizer)?.data?.organizer);
    // The member who saves is a guest like any other, with a copy of their own.
    const self = referenceKind(organizer.userId) === 'team' ? organizer : calendarPersonOf(organizerHome.user);
    const messages = guestMessages(before, after).filter((m) => !isAttendee(m.guest, self));
    if (messages.length === 0) return [];
    const stamps = [organizer.ref, ...messages.map(({ guest }) => guest.ref)];
    const accounts = await resolveReferences(stamps.filter((ref) => ref !== undefined));
    const named = withTodaysAddress(organizerHome, organizer, accounts);
    // A guest on this server gets each date they aren't on as cancelled, so who each date lists is read once.
    const listedOn = new Map(after.dates.map((date) => [date, new Set(date.data?.attendees?.map(guestKey))]));
    // Nothing in a mailed file differs per guest, and its size is guests × dates, so each item's is built once.
    const files = new Map<CalendarEvent | null, OutboundICalEvent>();
    const mails: Promise<GuestMessage | null>[] = [];

    // Queued before the first member's Home opens, so no later save's cancellation gets ahead of them.
    for (const message of messages) {
        const { guest, method, isNew, date, master } = message;
        if (reachOf(guest, accounts)?.by !== 'mail') continue;
        if (!named.email) {
            const what = method === 'CANCEL' ? 'cancel' : 'invitation';
            console.warn(`Skipped the iMIP ${what} to ${guest.email}: the organizer has no address`);
            mails.push(Promise.resolve(message));
            continue;
        }
        const event = date ?? master;
        const series = date ? master : undefined;
        const sent = mailInTurn(calendar, () => {
            if (method === 'CANCEL') return composeCancelEmail(event, named, [guest], series);
            const file = files.get(date) ?? composeInviteRequest(event, named, series, date ? [] : after.dates);
            files.set(date, file);
            return composeInviteEmail(event, named, [guest], file, !isNew);
        });
        mails.push(sent.then((left) => (left ? null : message)));
    }

    for (const { guest, method, isNew, date, master } of messages) {
        const reach = reachOf(guest, accounts);
        if (reach?.by !== 'home') continue;
        const event = date ?? master;
        const series = date ? master : undefined;
        try {
            if (method === 'CANCEL') {
                await pushToHomes([reach.member.id], {
                    type: 'calendar:invitation-removal',
                    orgEventId: master.id,
                    orgUserId: referenceOfUser(organizerHome.user),
                    occurrence: date?.recurrenceDate
                        ? { recurrenceDate: date.recurrenceDate, sequence: date.sequence, dtstamp: date.updatedAt }
                        : undefined,
                });
            } else {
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
                    const to = { ...guest, email: reach.member.email };
                    mails.push(mailInTurn(calendar, () => composeInviteEmail(event, named, [to])).then(() => null));
                }
            }
        } catch (error) {
            console.error(`Failed to send the ${method} to a guest:`, error);
        }
    }
    return (await Promise.all(mails)).filter((message) => message !== null);
}

// Composed when its turn comes, so a long guest list never holds all its mails at once.
async function mailInTurn(calendar: Calendar, compose: () => OutboundMail): Promise<boolean> {
    try {
        return await calendar.mailQueue.run(async () => sendMail(compose()));
    } catch (error) {
        console.error('Failed to compose a calendar mail:', error);
        return false;
    }
}

// One notice for one save, to the member who saved and the calendar's owner. A cancellation comes before what is new,
// so the last message names an event that still exists.
export async function noticeUnsent(calendar: Calendar, user: User, unsent: readonly GuestMessage[]): Promise<void> {
    const last = unsent.at(-1);
    if (!last) return;
    let what = 'Update';
    if (unsent.every((message) => message.method === 'CANCEL')) what = 'Cancellation';
    else if (unsent.every((message) => message.isNew)) what = 'Invitation';
    const guests = [...new Map(unsent.map(({ guest }) => [guestKey(guest), guest.name || guest.email])).values()];
    const names = guests.slice(0, NAMED_GUESTS);
    const others = guests.length - names.length;
    if (others) names.push(`${others} more`);
    const event = last.date ?? last.master;
    await pushUnsent(
        new Set([user.id, calendar.home.user.id]),
        `${what} not sent: ${event.title}`,
        new Intl.ListFormat('en').format(names),
        calendarUnsentTag(last.master.id, event.startTime),
    );
}

function pushUnsent(ownerIds: Iterable<string>, title: string, body: string, tag: string | null): Promise<void> {
    return pushToHomes(ownerIds, {
        type: 'notification',
        notification: { type: 'calendar-invite-unsent', title, body, tag },
    });
}

// The copy's link decides who hears the answer: a sender by mail by mail, a Home on this server through it, and nobody
// for a copy with none, such as a phone's. `event` is the series, or the one date the answer is for. `copyId` is what
// the notice of an unsent answer opens, null when the answer came from deleting it.
export function answerOrganizer(
    calendar: Calendar,
    event: EventToBuild,
    user: User,
    status: Attendee['status'],
    copyId: string | null,
): void {
    const organizer = event.data?.organizer;
    const link = parseReference(organizer?.userId ?? '');
    const organizerEventId = event.data?.organizerEventId;
    if (!organizer || !link || !organizerEventId) return;
    if (link.kind === 'email') {
        // In turn, since the organizer keeps the answer that arrives last.
        const answer = mailInTurn(calendar, () => composeRsvpReply(event, user.email, user.name, status));
        const told = answer.then(async (left) => {
            if (left) return;
            const tag = copyId && calendarUnsentTag(copyId, event.startTime);
            await pushUnsent([user.id], `Answer not sent: ${event.title}`, organizer.name || organizer.email, tag);
        });
        trackDelivery(told).catch(console.error);
        return;
    }
    pushToHomes([link.ref], {
        type: 'calendar:rsvp',
        eventId: organizerEventId,
        attendee: referenceOfUser(user),
        status,
        recurrenceDate: event.recurrenceDate ?? undefined,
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
