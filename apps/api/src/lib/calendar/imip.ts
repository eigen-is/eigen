// iMIP, the way calendar invitations travel by email. Calendar saves, such as an organizer inviting guests or a guest
// answering, mail through it: an invitation, a cancellation or an RSVP reply, with the calendar file attached. Mail,
// such as delivery, hands it each calendar part that arrives, acted on only when our MTA verified the sender, only
// when it is for the recipient and only for a message's first events.

import { formatEventWhen, isAttendee, normalizeTimezone, rruleToText } from '@workspace/lib/calendar/calendar-utils';
import { escapeHtml } from '@workspace/lib/html';
import type { Attendee, CalendarPerson, ImipMethod, Organizer } from '@workspace/lib/types/calendar';
import type { AddressObject, Attachment, CalendarInvite } from '@workspace/lib/types/mail';
import { isCalendarPart } from '@workspace/lib/types/mail';
import { parseReference } from '@workspace/lib/types/owner';
import { cleanAddress } from '@workspace/lib/validation';
import { inChunks } from '../core';
import type { Home } from '../home';
import { isNewerRevision, parseIcs, serializeEventForImip } from '../ical';
import type { EventToBuild } from '../ical/ical-component';
import type { ParsedEvent } from '../ical/ical-parse';
import { EMAIL_MUTED, EMAIL_TEXT, renderEigenEmail } from '../mailer/mail-template';
import type { OutboundICalEvent, OutboundMail } from '../mailer/mailer';
import { calendarPersonOf, referenceForAddress } from '../user/references';

// Above this a body is a mailed calendar export, not a scheduling message.
const IMIP_MAX_EVENTS = 50;

// A few bytes of an EXDATE become a row and a stamped line, so a mail deletes this many dates: four years of weekdays.
const IMIP_MAX_EXCLUSIONS = 1000;

// A REPLY's date counts only when the rule yields it, and checking that expands the series from its start to that
// date, so a REPLY answers this many.
const IMIP_MAX_REPLY_DATES = 5;

// A scheduling message is small, far below what a saved event may hold.
const IMIP_MAX_BYTES = 1_048_576;

const STATUS_LABELS: Record<Attendee['status'], string> = {
    accepted: 'Accepted',
    declined: 'Declined',
    tentative: 'Tentatively accepted',
    pending: 'Pending',
};

// The calendar file of one save's invitation mails. Nothing in it differs per guest, and its size is guests ×
// exceptions, so a save builds it once.
export function composeInviteRequest(
    event: EventToBuild,
    organizer: Organizer,
    series?: EventToBuild,
    exceptions: readonly EventToBuild[] = [],
): OutboundICalEvent {
    return icalEvent(
        withOrganizer(event, organizer),
        'REQUEST',
        series,
        exceptions.map((e) => withOrganizer(e, organizer)),
    );
}

export function composeInviteEmail(
    event: EventToBuild,
    organizer: Organizer,
    attendees: readonly Attendee[],
    request?: OutboundICalEvent,
    updated = false,
): OutboundMail {
    const footer = `Invitation from ${organizer.name || cleanAddress(organizer.email)}`;
    return {
        from: { name: organizer.name ?? '', address: organizer.email },
        to: attendees.map((a) => ({ name: a.name ?? '', address: a.email })),
        subject: `${updated ? 'Updated invitation' : 'Invitation'}: ${event.title}`,
        text: buildEventSummary(event),
        html: buildEventHtml(event, footer, updated ? 'This event has been updated' : undefined),
        icalEvent: request,
    };
}

export function composeCancelEmail(
    event: EventToBuild,
    organizer: Organizer,
    attendees: Attendee[],
    series?: EventToBuild,
): OutboundMail {
    const footer = `Invitation from ${organizer.name || cleanAddress(organizer.email)}`;
    return {
        from: { name: organizer.name ?? '', address: organizer.email },
        to: attendees.map((a) => ({ name: a.name ?? '', address: a.email })),
        subject: `Canceled: ${event.title}`,
        text: `This event has been canceled:\n\n${buildEventSummary(event)}`,
        html: buildEventHtml(event, footer, 'This event has been canceled'),
        // RFC 5546 § 3.2.5: a CANCEL lists the attendees it cancels, and neither a cancelled occurrence nor a removal
        // holds them.
        icalEvent: icalEvent(
            { ...event, status: 'cancelled', data: { ...event.data, organizer, attendees } },
            'CANCEL',
            series,
        ),
    };
}

// `event` is the series, or one date as the guest sees it, which names its occurrence by the instant its stored file
// holds, so the organizer applies the answer to that date alone (RFC 5546).
export function composeRsvpReply(
    event: EventToBuild,
    attendeeEmail: string,
    attendeeName: string,
    status: Attendee['status'],
): OutboundMail {
    const organizer = event.data?.organizer;
    if (!organizer) throw new Error('Event has no organizer');

    const replyEvent: EventToBuild = {
        ...event,
        data: {
            ...event.data,
            attendees: [{ email: attendeeEmail, name: attendeeName, status, role: 'required' }],
        },
    };

    const statusLabel = STATUS_LABELS[status].toLowerCase();
    return {
        from: { name: attendeeName, address: attendeeEmail },
        to: [{ name: organizer.name ?? '', address: organizer.email }],
        subject: `${STATUS_LABELS[status]}: ${event.title}`,
        text: `${attendeeName} has ${statusLabel} the invitation:\n\n${buildEventSummary(replyEvent)}`,
        html: buildEventHtml(
            replyEvent,
            `Reply from ${attendeeName}`,
            `${escapeHtml(attendeeName)} has ${statusLabel} the invitation`,
        ),
        icalEvent: icalEvent(replyEvent, 'REPLY'),
    };
}

// Null for a part nobody can read, too large or unparseable: the mail widget renders that as an explicit error state.
export function summarizeCalendarInvite(attachment: Attachment, recipient: CalendarPerson): CalendarInvite | null {
    const cal = extractCalendarAttachment({ attachments: [attachment] });
    if (!cal) return null;
    try {
        const { events, method: parsedMethod } = parseIcs(cal.ics, { maxEvents: IMIP_MAX_EVENTS, maxExclusions: 0 });
        const event = events[0];
        if (!event) return null;
        const organizer = event.data?.organizer;
        const method = parsedMethod ?? cal.method ?? 'REQUEST';
        const series = events.filter((e) => e.uid === event.uid);
        return {
            method,
            // Delivery judges a REQUEST per series and a CANCEL one occurrence at a time; the card says the same.
            forRecipient:
                method === 'CANCEL'
                    ? series.some((e) => isForRecipient(method, [e], recipient))
                    : isForRecipient(method, series, recipient),
            uid: event.uid,
            summary: event.title,
            startTime: event.startTime,
            endTime: event.endTime,
            allDay: event.allDay,
            timezone: event.timezone,
            location: event.location,
            organizer: organizer ? { email: organizer.email, name: organizer.name } : null,
        };
    } catch {
        return null;
    }
}

// Every mutation below binds to `From:`, trustworthy only where our MTA recorded an aligned DKIM pass.
export async function processInboundImip(
    home: Home,
    mail: { attachments: readonly Attachment[]; from?: AddressObject },
    verdict: { verified: boolean; reason: string },
): Promise<void> {
    const calAttachment = extractCalendarAttachment(mail);
    if (!calAttachment) return;

    const sender = cleanAddress(mail.from?.value[0]?.address ?? '');
    if (!sender || !verdict.verified) {
        console.info(`iMIP: not acting on mail from ${sender || 'unknown sender'} — ${verdict.reason}`);
        return;
    }

    const {
        events,
        method: parsedMethod,
        skipped,
    } = parseIcs(calAttachment.ics, {
        maxEvents: IMIP_MAX_EVENTS,
        maxExclusions: IMIP_MAX_EXCLUSIONS,
    });
    if (skipped > 0) {
        console.info(`iMIP: skipped ${skipped} events from ${sender}, unreadable or past the first ${IMIP_MAX_EVENTS}`);
    }
    const method = parsedMethod ?? calAttachment.method;
    if (!method || events.length === 0) return;

    // The user's own mail coming back. Acting on it would make their own event somebody else's copy, so every CalDAV
    // PUT could change only its alarms.
    if (method !== 'REPLY' && sender === cleanAddress(home.user.email)) {
        console.info(`iMIP: not acting on a ${method} the recipient sent themselves (${sender})`);
        return;
    }

    const sentBy = (person: Attendee | Organizer) => cleanAddress(person.email) === sender;
    const recipient = calendarPersonOf(home.user);

    const calendar = home.calendar;

    for (const parsed of events) {
        if (parsed.endTime < parsed.startTime) parsed.endTime = parsed.startTime;
    }

    // A copy links to the sender's mailbox, so its answer goes back by mail, an own-domain sender's included: the
    // server cannot prove which member sent a mail.
    const mailbox = parseReference(sender);
    if (mailbox?.kind !== 'email') return;

    const statusIn = (parsed: ParsedEvent) => parsed.data?.attendees?.find(sentBy)?.status;
    let replyDates = 0;
    // A mail may carry several series. Each is decided on its own, with a turn of the event loop between two.
    for await (const [[uid, named]] of inChunks([...Map.groupBy(events, (parsed) => parsed.uid)], 1)) {
        if (method === 'REQUEST') {
            if (!isForRecipient(method, named, recipient)) continue;
            await calendar.receiveRequest(named, {
                organizerEmail: sender,
                organizerEventId: uid,
                organizerUserId: mailbox.ref,
                createByUserId: mailbox.ref,
            });
        } else if (method === 'CANCEL') {
            const cancelled = named.filter((parsed) => {
                const organizer = parsed.data?.organizer;
                return organizer && sentBy(organizer) && isForRecipient(method, [parsed], recipient);
            });
            // The newest of its events that name no date decides for the whole event.
            let whole: ParsedEvent | undefined;
            for (const parsed of cancelled) {
                if (!parsed.recurrenceDate && (!whole || isNewerRevision(parsed, whole))) whole = parsed;
            }
            if (whole) await calendar.removeInvitation(uid, mailbox.ref, whole);
            const dates = cancelled.flatMap(({ recurrenceDate, ...parsed }) =>
                recurrenceDate ? { ...parsed, recurrenceDate } : [],
            );
            if (dates.length) await calendar.cancelInvitationOccurrences(uid, mailbox.ref, dates);
        } else {
            // Exceptions share the UID, so a REPLY binds to the organizer's own master and never to an exception row.
            const ownerEvent = (await calendar.getEventsByUid(uid)).find((e) => !e.invitation && !e.parentEventId);
            if (!ownerEvent) continue;
            // A stamped line answers only to its own member, so a sender is whoever their address names today.
            const answerer = { ref: (await referenceForAddress(sender)) ?? undefined, email: sender };
            // A sender answers for themselves alone, and for the series once: a later answer says nothing more. It is
            // their answer on every date, so it goes before a date's own.
            const [status] = named.flatMap((parsed) => (parsed.recurrenceDate ? [] : (statusIn(parsed) ?? [])));
            if (status && ownerEvent.data?.attendees?.some(sentBy)) {
                await calendar.receiveAttendeeStatus(ownerEvent.id, answerer, status);
            }
            for (const parsed of named) {
                const { recurrenceDate } = parsed;
                if (!recurrenceDate || ++replyDates > IMIP_MAX_REPLY_DATES) continue;
                const answer = statusIn(parsed);
                if (!answer) continue;
                const occurrence = { ...parsed, recurrenceDate };
                await calendar.receiveRsvpForOccurrence(ownerEvent.id, answerer, answer, occurrence);
            }
        }
    }
}

// RFC 5546 lets a CANCEL list nobody, and then it is for everyone it reached.
function isForRecipient(method: ImipMethod, events: readonly ParsedEvent[], recipient: CalendarPerson): boolean {
    const listed = events.flatMap((e) => e.data?.attendees ?? []);
    if (method === 'REPLY' || (method === 'CANCEL' && listed.length === 0)) return true;
    return listed.some((a) => isAttendee(a, recipient));
}

function withOrganizer(event: EventToBuild, organizer: Organizer): EventToBuild {
    return { ...event, data: { ...event.data, organizer } };
}

// `series` makes the body name its occurrence with a RECURRENCE-ID, or it would read as a message about the whole
// series. A master's `exceptions` ride beside it.
function icalEvent(
    event: EventToBuild,
    method: 'REQUEST' | 'REPLY' | 'CANCEL',
    series?: EventToBuild,
    exceptions?: readonly EventToBuild[],
): OutboundICalEvent {
    return { method, content: serializeEventForImip(event, method, series, exceptions) };
}

function buildEventSummary(event: EventToBuild): string {
    const repeats = rruleToText(event.rrule, event.timezone);
    const lines = [`What: ${event.title}`, `When: ${buildEventWhen(event)}`];
    if (repeats) lines.push(`Repeats: ${repeats}`);
    if (event.location) lines.push(`Where: ${event.location}`);
    if (event.description) lines.push(`Description: ${event.description}`);
    return lines.join('\n');
}

// Invitation mail has no viewer, so a timed event names the zone it renders in, UTC when it stores none rather than the
// server's.
function buildEventWhen(event: EventToBuild): string {
    const timezone = normalizeTimezone(event.timezone) ?? 'UTC';
    const when = formatEventWhen(event.startTime, event.endTime, event.allDay, timezone, 'UTC');
    return event.allDay ? when : `${when} (${timezone})`;
}

function buildEventHtml(event: EventToBuild, footerLine: string, banner?: string): string {
    const repeats = rruleToText(event.rrule, event.timezone);
    const sections = [buildSection('When', escapeHtml(buildEventWhen(event)))];
    if (repeats) sections.push(buildSection('Repeats', escapeHtml(repeats)));
    if (event.location) sections.push(buildSection('Where', escapeHtml(event.location)));
    if (event.description)
        sections.push(buildSection('Description', escapeHtml(event.description).replace(/\n/g, '<br>')));
    return renderEigenEmail({ title: event.title, bodyHtml: sections.join('\n'), banner, footerLine });
}

function buildSection(label: string, value: string): string {
    return `<div style="margin-bottom:16px">
      <div style="font-weight:600;font-size:13px;color:${EMAIL_MUTED};margin-bottom:4px">${label}</div>
      <div style="font-size:14px;color:${EMAIL_TEXT}">${value}</div>
    </div>`;
}

function extractCalendarAttachment(mail: { attachments: readonly Attachment[] }): {
    ics: string;
    method?: ImipMethod;
} | null {
    const attachment = mail.attachments.find(
        (part) => isCalendarPart(part) && part.content.byteLength <= IMIP_MAX_BYTES,
    );
    if (!attachment) return null;

    return { ics: Buffer.from(attachment.content).toString(), method: attachment.calendarMethod };
}
