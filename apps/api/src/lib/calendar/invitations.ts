// Invitations as they reach a Home. A REQUEST, from another Home on this server or from verified mail, carries one
// series' events and takes one decision with at most one write: file a copy, update the copy linked to its organizer,
// or drop it, as it does a message older than the copy. A cancellation follows the same link and the same order. rsvp
// sends the guest's answer back, and the organizer's Home records it through receiveAttendeeStatus and
// receiveRsvpForOccurrence. Callers, such as the home relay and inbound mail, use Calendar.

import { isAttendee, truncateRRule } from '@workspace/lib/calendar/calendar-utils';
import { calendarInviteTag } from '@workspace/lib/notification/tags';
import type {
    Attendee,
    CalendarEvent,
    CalendarPerson,
    Organizer,
    RecurrenceScope,
} from '@workspace/lib/types/calendar';
import type { Reference } from '@workspace/lib/types/owner';
import { referenceKind } from '@workspace/lib/types/owner';
import { SSEventType } from '@workspace/lib/types/sse';
import { cleanAddress, wireAddress } from '@workspace/lib/validation';
import { and, eq, isNull } from 'drizzle-orm';
import type ICAL from 'ical.js';
import { ApiError } from '../core';
import {
    applyEdits,
    buildResource,
    cutGuestCopy,
    guestCutOf,
    isNewerRevision,
    patchEvent,
    stampInvitationLink,
    storedOrganizer,
    storedRecurrenceIds,
    storedRevisions,
} from '../ical';
import type { EventPatch, EventToBuild, Revision, VEventEdit } from '../ical/ical-component';
import type { ParsedEvent, RecurrenceId } from '../ical/ical-parse';
import { computeOccurrenceTimes, DAY_MS, parseRecurrenceKey, recurrenceKeyIn } from '../ical/wall-clock';
import type { User } from '../user';
import { actorDisplayName } from '../user';
import { calendarPersonOf } from '../user/references';
import type { Calendar } from './calendar';
import { eventForResource } from './event-input';
import * as events from './events';
import { answerOrganizer } from './invite-propagation';
import { constrainRRule, expandRecurrence, seriesMoves } from './recurrence';
import { prepareResource } from './resource-store';
import * as schema from './schema';
import { dateOf, exceptionOf, seriesOf } from './series';
import { buildCalendarEvent } from './sse-events';
import type { InvitationLink, OccurrenceRef } from './types';

// What the decision on an inbound REQUEST did. The announcement and the notice run after the write lock is released.
type InboundRequestOutcome = { kind: 'dropped'; reason: string } | { kind: 'created' | 'updated'; calendarId: string };

// One UID's events, relayed from another Home or mailed by a verified sender: a master and its exceptions, or one
// occurrence alone. They take one decision, write the copy at most once and tell the guest once.
export async function receiveRequest(
    calendar: Calendar,
    requested: readonly ParsedEvent[],
    link: InvitationLink,
): Promise<void> {
    // A Home is never its own organizer: adopting such a message would make its own event a linked copy of itself.
    if (link.organizerUserId === calendar.home.user.id) {
        console.info(`calendar: dropped a REQUEST that names this Home, ${link.organizerUserId}, as its organizer`);
        return;
    }
    // The master goes first, so a series-wide rename reaches the overrides before their own events patch them.
    const ordered = requested.toSorted((a, b) => Number(!!a.recurrenceDate) - Number(!!b.recurrenceDate));
    const lead = ordered[0];
    const outcome = await unlessRefused(
        lead.uid,
        () => calendar.writeLock.run(() => decideInboundRequest(calendar, ordered, link)),
        { kind: 'dropped', reason: 'the store would not keep it' },
    );
    if (outcome.kind === 'dropped') {
        console.info(`calendar: dropped a REQUEST for ${lead.uid} from ${link.organizerUserId} — ${outcome.reason}`);
        return;
    }
    // A member who saves a team's event gets their own change in their copy, and no notice of it.
    const own = link.createByUserId === calendar.home.user.id;
    if (outcome.kind === 'created') {
        calendar.announce(SSEventType.CALENDAR_EVENT_CREATED, outcome.calendarId);
        if (!own) notifyInvitationReceived(calendar, lead, link);
    } else {
        calendar.announce(SSEventType.CALENDAR_EVENT_UPDATED, outcome.calendarId);
        if (!own) notifyInvitationUpdated(calendar, lead, link);
    }
}

// Cancels one occurrence only. removeInvitation would delete the guest's whole linked series.
export async function cancelInvitationOccurrence(
    calendar: Calendar,
    organizerEventId: string,
    organizerUserId: Reference,
    occurrence: OccurrenceRef & Revision,
): Promise<void> {
    // The write returns the occurrence's start, so the notice after the lock names the occurrence that went.
    const cancelled = await unlessRefused(
        organizerEventId,
        () =>
            calendar.writeLock.run(async () => {
                const copies = findLinkedEvents(calendar, organizerEventId, organizerUserId);
                const linked = copies.at(0);
                if (!linked) return null;
                const resource = events.resourceOf(calendar, linked.id);
                if (!resource) return null;
                const component = events.storedComponent(calendar, resource);
                const key = occurrenceKey(occurrence, linked);
                if (!isNewerRevision(occurrence, storedRevisions(component).get(key) ?? null)) return null;
                // A copy of single dates has no series to remove one from, so the date goes, the copy with its last.
                if (linked.recurrenceDate) {
                    const date = copies.find((e) => e.recurrenceDate === key);
                    if (!date) return null;
                    await events.eraseStoredEvent(calendar, date.calendarId, date.id);
                    return { linked: date, startTime: date.startTime };
                }
                await removeOccurrence(calendar, linked.id, key, occurrence);
                return { linked, startTime: computeOccurrenceTimes(linked, key).startTime };
            }),
        null,
    );
    if (!cancelled) return;
    calendar.home.broadcast(buildCalendarEvent(SSEventType.CALENDAR_INVITE_CANCELLED, organizerUserId));
    calendar.announce(SSEventType.CALENDAR_EVENT_UPDATED, cancelled.linked.calendarId);
    notifyInvitationCancelled(calendar, cancelled.linked, cancelled.startTime, organizerEventId, organizerUserId);
}

// A late CANCEL, such as one rescued from Junk, must not remove the meeting a newer REQUEST filed.
export async function removeInvitation(
    calendar: Calendar,
    organizerEventId: string,
    organizerUserId: Reference,
    revision?: Revision,
): Promise<void> {
    const linked = await calendar.writeLock.run(async () => {
        const linked = findLinkedEvents(calendar, organizerEventId, organizerUserId).at(0);
        const resource = linked && events.resourceOf(calendar, linked.id);
        if (!linked || !resource) return null;
        if (revision) {
            const master = storedRevisions(events.storedComponent(calendar, resource)).get(null) ?? null;
            if (!isNewerRevision(revision, master)) return null;
        }
        await calendar.purgeResource(resource);
        return linked;
    });
    if (!linked) return;

    calendar.home.broadcast(buildCalendarEvent(SSEventType.CALENDAR_INVITE_CANCELLED, organizerUserId));
    notifyInvitationCancelled(calendar, linked, linked.startTime, organizerEventId, organizerUserId);
}

// A refused PARTSTAT is dropped like any other refused message, so the rest of the reply still files.
export function receiveAttendeeStatus(
    calendar: Calendar,
    eventId: string,
    who: CalendarPerson,
    status: Attendee['status'],
): Promise<void> {
    return unlessRefused(eventId, () => updateAttendeeStatus(calendar, eventId, who, status), undefined);
}

export function receiveRsvpForOccurrence(
    calendar: Calendar,
    eventId: string,
    who: CalendarPerson,
    status: Attendee['status'],
    occurrence: OccurrenceRef,
): Promise<void> {
    return unlessRefused(
        eventId,
        () => rsvpForOccurrence(calendar, eventId, who, status, occurrence, false),
        undefined,
    );
}

// The guest answers an invitation, and the organizer hears it as the copy's link says.
export async function rsvp(
    calendar: Calendar,
    eventId: string,
    user: User,
    input: {
        status: Attendee['status'];
        scope?: RecurrenceScope;
        recurrenceDate?: string;
        remove?: boolean;
    },
): Promise<void> {
    const event = events.eventById(calendar, eventId);
    if (!event) throw new ApiError(404, 'Event not found');
    if (!event.data?.organizer || !event.invitation) {
        throw new ApiError(400, 'Not a linked event');
    }

    const who = calendarPersonOf(user);
    if (!event.data.attendees?.some((a) => isAttendee(a, who))) throw new ApiError(403, 'Not an attendee');

    // A copy without a rule has one occurrence, so an answer for this one is an answer for all of it.
    const scope = input.scope === 'this' && !event.rrule ? 'all' : (input.scope ?? 'all');
    // An answer names its date as the guest saw it and as the stored file names it, so both are read before a removal
    // erases them. A copy of one date has no series to ask.
    const answered = (date: CalendarEvent): EventToBuild => {
        const resource = events.resourceOf(calendar, eventId);
        const key = date.recurrenceDate;
        const stored =
            key && resource ? storedRecurrenceIds(events.storedComponent(calendar, resource)).get(key) : null;
        return { ...date, recurrenceId: stored };
    };

    if (scope === 'this' && input.recurrenceDate) {
        const recurrenceDate = parseRecurrenceKey(input.recurrenceDate);
        if (!recurrenceDate) throw new ApiError(400, 'Invalid recurrenceDate');
        const date = answered(dateOf(seriesOf(calendar, event), recurrenceDate));
        if (input.remove) {
            await calendar.writeLock.run(() => removeOccurrence(calendar, eventId, recurrenceDate));
            calendar.announce(SSEventType.CALENDAR_EVENT_UPDATED, event.calendarId);
        } else {
            const occurrence = { recurrenceDate, recurrenceId: null };
            await rsvpForOccurrence(calendar, eventId, who, input.status, occurrence, true);
        }
        answerOrganizer(date, user, input.remove ? 'declined' : input.status, recurrenceDate);
    } else if (scope === 'this-and-following' && input.remove && input.recurrenceDate) {
        const recurrenceDate = parseRecurrenceKey(input.recurrenceDate);
        if (!recurrenceDate) throw new ApiError(400, 'Invalid recurrenceDate');
        const series = answered(event);
        await removeThisAndFuture(calendar, eventId, recurrenceDate);
        answerOrganizer(series, user, 'declined');
    } else if (input.remove) {
        await events.deleteEvent(calendar, event.calendarId, eventId, user);
    } else {
        await updateAttendeeStatus(calendar, eventId, who, input.status);
        answerOrganizer(answered(event), user, input.status);
    }
}

// A receiver runs fire-and-forget, so nobody can be told about a 413 or a 507. A message the store refuses is
// logged and dropped instead.
async function unlessRefused<T>(uid: string, apply: () => Promise<T>, dropped: T): Promise<T> {
    try {
        return await apply();
    } catch (e) {
        if (!(e instanceof ApiError) || (e.status !== 413 && e.status !== 507)) throw e;
        console.info(`calendar: dropped a message for ${uid} — ${e.message}`);
        return dropped;
    }
}

// A lone occurrence's file may not state the series' zone, so against a timed master, held or arriving, its instant
// keys in that master's zone. Otherwise the parser's key stands, from the zone the RECURRENCE-ID is written in.
function occurrenceKey<Key extends string | null>(
    occurrence: { recurrenceDate: Key; recurrenceId: RecurrenceId | null },
    held: CalendarEvent | ParsedEvent,
): Key | string {
    const stated = occurrence.recurrenceId;
    return stated && !held.recurrenceDate && !held.allDay
        ? recurrenceKeyIn(stated.instant, held.timezone)
        : occurrence.recurrenceDate;
}

// The caller holds the write lock, so two deliveries at once never file two masters for one UID. The copy's revisions
// are read once, before any edit, and every edit goes in as one batch.
async function decideInboundRequest(
    calendar: Calendar,
    requested: readonly ParsedEvent[],
    link: InvitationLink,
): Promise<InboundRequestOutcome> {
    const master = requested.find((e) => !e.recurrenceDate);
    const stored = calendar
        .joinedEvents()
        .where(eq(schema.events.uid, requested[0].uid))
        .all()
        .map((row) => calendar.toEvent(row));
    // An exception inherits the link and would answer for the series, so only own VEVENTs count.
    const series =
        stored.find((e) => !e.parentEventId && e.data?.organizerEventId) ?? stored.find((e) => !e.parentEventId);
    const resource = series && events.resourceOf(calendar, series.id);
    if (!series || !resource) return fileNewInvitation(calendar, requested, link);
    const component = events.storedComponent(calendar, resource);

    let claim: Organizer | undefined;
    if (!series.data?.organizerEventId) {
        // The organizer may claim an event nobody linked only as the one it names: by stamp, the sending Home or the
        // saver the relay vouches for, such as a team and its member, else by the verified sender's address.
        const named = storedOrganizer(component);
        const vouched = [link.organizerUserId, link.createByUserId];
        if (!named || (named.ref ? !vouched.includes(named.ref) : named.address !== link.organizerEmail)) {
            return { kind: 'dropped', reason: 'the stored event names another organizer' };
        }
        if (!master) return { kind: 'dropped', reason: 'an occurrence of a series nobody organizes here yet' };
        claim = {
            userId: link.organizerUserId,
            email: wireAddress(link.organizerEmail),
            name: master.data?.organizer?.name,
            ref: named.ref,
        };
    } else if (
        // Only the organizer the copy is linked to may update it, so another guest cannot take over the invitation.
        series.data.organizer?.userId !== link.organizerUserId ||
        series.data.organizerEventId !== link.organizerEventId
    ) {
        return { kind: 'dropped', reason: 'the sender is not the organizer this copy is linked to' };
    }

    // One resource per calendar holds a UID, so these are the copy's rows: its master and exceptions, or its dates.
    const held = new Map(stored.filter((e) => e.calendarId === series.calendarId).map((e) => [e.recurrenceDate, e]));
    // A copy of single dates gives way to the whole series once the organizer invites this Home to all of it, each
    // date under the key that series gives it.
    if (series.recurrenceDate && master) {
        const recurrenceIds = storedRecurrenceIds(component);
        const dates = new Map(
            [...held.values()].map((copy) => {
                const recurrenceId = recurrenceIds.get(copy.recurrenceDate) ?? null;
                return [occurrenceKey({ recurrenceDate: copy.recurrenceDate, recurrenceId }, master), copy];
            }),
        );
        return fileNewInvitation(calendar, requested, link, { dates, resource, component });
    }

    // A RECURRENCE-ID the message repeats keeps its newest event. A message that carries its master was keyed in that
    // master's zone, the series' own.
    const latest = new Map<string | null, ParsedEvent>();
    for (const parsed of requested) {
        const key = master ? parsed.recurrenceDate : occurrenceKey(parsed, series);
        const prior = latest.get(key);
        if (!prior || isNewerRevision(parsed, prior)) latest.set(key, parsed);
    }
    const revisions = storedRevisions(component);
    const cut = guestCutOf(component);
    const me = calendarPersonOf(calendar.home.user);
    const seriesAnswer = answerOf(series, me);
    const moving =
        !!master &&
        (master.startTime.getTime() !== series.startTime.getTime() ||
            master.allDay !== series.allDay ||
            master.timezone !== series.timezone ||
            constrainRRule(master, cut) !== series.rrule);
    // An older message, judged by its master, brings back no date the copy doesn't hold (RFC 5546 § 2.1.5).
    const stale = !!master && !isNewerRevision(master, revisions.get(null) ?? null);
    const edits = new Map<string | null, VEventEdit>();
    for (const [key, parsed] of latest) {
        // A date from the guest's own cut of the series on stays cut.
        if (key && cut && key >= cut) continue;
        if (key && stale && !revisions.has(key)) continue;
        const existing = held.get(key);
        // A removed date holds no list, and a date the copy doesn't hold has the series' answer, unless a move
        // reschedules it and the message gives it one of its own.
        const apart = moving && answerOf(parsed, me) !== answerOf(master, me);
        const own = existing ? answerOf(existing, me) : apart ? undefined : seriesAnswer;
        const attendees = keepOwnAnswer(me, parsed, own, revisions.get(key) ?? revisions.get(null) ?? null, cut);
        const edit = requestedEdit(series, existing, parsed, attendees, key, revisions, cut);
        if (edit) edits.set(key, edit);
    }
    const masterEdit = edits.get(null);
    if (moving && masterEdit?.kind === 'patch') {
        // The message is the truth about which dates a moved series holds, so each date it names keeps its key.
        const keys = [...held.keys()].filter((key) => key !== null);
        edits.set(null, { ...masterEdit, moves: new Map(keys.map((key) => [key, latest.has(key) ? key : null])) });
    }
    const changed = applyEdits(component, edits);
    if (claim) {
        // A claim stands whatever the message's revision, and the occurrences just added take the link too.
        stampInvitationLink(component, link);
        patchEvent(component, null, { data: { organizer: claim } }, events.writeContext(false));
    } else if (!changed) {
        // A redelivery changes nothing, so it bumps no ctag and sends no second notice.
        return { kind: 'dropped', reason: 'nothing newer to apply' };
    }
    await events.writeComponent(calendar, resource, component);
    return { kind: 'updated', calendarId: series.calendarId };
}

// What one requested event does to the copy: nothing, a patch of what the copy holds for its key, or a new override or
// exclusion. `revisions` are the copy's, read before any edit, and `cut` is the guest's own cut.
function requestedEdit(
    series: CalendarEvent,
    existing: CalendarEvent | undefined,
    parsed: ParsedEvent,
    attendees: Attendee[] | undefined,
    key: string | null,
    revisions: ReadonlyMap<string | null, Revision>,
    cut: string | null,
): VEventEdit | null {
    if (!isNewerRevision(parsed, revisions.get(key) ?? null)) return null;
    const cancelled = parsed.status === 'cancelled';
    const timezone = key ? (parsed.timezone ?? series.timezone) : parsed.timezone;
    // The copy's own VEVENT, a master or a single date, is cancelled by its status. Only an exception is an EXDATE.
    if (existing && (!existing.parentEventId || (existing.status === 'cancelled') === cancelled)) {
        // A cancelled exception is an EXDATE, which holds nothing more to patch.
        if (existing.parentEventId && cancelled) return null;
        const rrule = key === null ? constrainRRule(parsed, cut) : null;
        const patch = invitationPatch(existing, { ...parsed, timezone }, attendees, rrule);
        return { kind: 'patch', patch, ctx: events.writeContext(false, parsed) };
    }
    // A copy of single dates has no series to exclude another date from.
    if (cancelled && series.recurrenceDate) return null;
    const exception = {
        ...parsed,
        timezone,
        recurrenceDate: key,
        data: { ...series.data, attendees: attendees ?? (existing ?? series).data?.attendees ?? [] },
        createByUserId: series.createByUserId,
    };
    return events.exceptionEdit(series, exception, events.writeContext(false, parsed));
}

// The caller holds the write lock. A new copy is built from the message in the default calendar. A copy of single dates
// the series replaces keeps its file, reminders and color, and each date's row and answer go to that occurrence.
async function fileNewInvitation(
    calendar: Calendar,
    requested: readonly ParsedEvent[],
    link: InvitationLink,
    replaces?: {
        dates: ReadonlyMap<string | null, CalendarEvent>;
        resource: events.StoredResource;
        component: ICAL.Component;
    },
): Promise<InboundRequestOutcome> {
    // A new invitation is attributed to its sender, so the body's ORGANIZER must be that address.
    const organizer = requested[0].data?.organizer;
    if (!organizer || cleanAddress(organizer.email) !== link.organizerEmail) {
        return { kind: 'dropped', reason: 'the ICS organizer is not the sender' };
    }
    const calendarId =
        replaces?.resource.calendarId ??
        calendar.db
            .select()
            .from(schema.calendars)
            .all()
            .find((row) => row.isDefault)?.id;
    if (!calendarId) return { kind: 'dropped', reason: 'no default calendar' };

    // Each date the copy held is one the series states as an exception or, unmoved, through its master. Only an
    // exception takes over the date's row and answer.
    const revisions = replaces && storedRevisions(replaces.component);
    const heldRevision = (copy: CalendarEvent) => revisions?.get(copy.recurrenceDate) ?? null;
    const stale = [...(replaces?.dates ?? [])].some(([key, copy]) => {
        const parsed = requested.find((e) => e.recurrenceDate === key) ?? requested[0];
        return !isNewerRevision(parsed, heldRevision(copy));
    });
    if (stale) return { kind: 'dropped', reason: 'nothing newer to apply' };
    const kept = replaces?.dates.values().next().value?.data;
    const me = calendarPersonOf(calendar.home.user);

    const now = new Date();
    const rows = requested.map((parsed) => {
        const held = replaces?.dates.get(parsed.recurrenceDate);
        return eventForResource({
            id: held?.id ?? crypto.randomUUID(),
            calendarId,
            uid: parsed.uid,
            now,
            input: {
                ...parsed,
                data: {
                    ...parsed.data,
                    organizer: { ...organizer, userId: link.organizerUserId },
                    organizerEventId: link.organizerEventId,
                    attendees: held
                        ? keepOwnAnswer(me, parsed, answerOf(held, me), heldRevision(held), null)
                        : parsed.data?.attendees,
                    // A linked copy lets the guest keep their own reminders and color.
                    reminders: kept?.reminders ?? parsed.data?.reminders,
                    color: kept?.color,
                },
                createByUserId: link.createByUserId,
            },
        });
    });
    await calendar.writeResource({
        calendarId,
        uri: replaces?.resource.uri ?? `${crypto.randomUUID()}.ics`,
        prepared: prepareResource(calendarId, buildResource(rows), replaces?.resource.id ?? null),
        creditBytes: replaces?.resource.size ?? 0,
    });
    return { kind: 'created', calendarId };
}

function answerOf(event: Pick<CalendarEvent, 'data'>, who: CalendarPerson): Attendee['status'] | undefined {
    return event.data?.attendees?.find((a) => isAttendee(a, who))?.status;
}

// The guest's own answer stands until the organizer reschedules, which asks again as NEEDS-ACTION. Without one the
// message's stands, except the decline a cut copy's organizer echoes, which answers none of the dates kept.
function keepOwnAnswer(
    me: CalendarPerson,
    parsed: ParsedEvent,
    own: Attendee['status'] | undefined,
    stored: Revision | null,
    cut: string | null,
): Attendee[] | undefined {
    const incoming = parsed.data?.attendees;
    const theirs = incoming?.find((a) => isAttendee(a, me))?.status;
    const asked = theirs === 'pending' && stored && parsed.sequence > stored.sequence;
    const echoedCut = cut && theirs === 'declined';
    if (!incoming || !own || asked || (own === 'pending' && !echoedCut)) return incoming;
    return withAttendeeStatus(incoming, me, own);
}

// An organizer's client repeats the times in every message. Only a time that differs from the stored row is patched.
function invitationPatch(
    stored: CalendarEvent,
    parsed: ParsedEvent,
    attendees: Attendee[] | undefined,
    rrule: string | null,
): EventPatch {
    const moved = parsed.startTime.getTime() !== stored.startTime.getTime();
    const ended = parsed.endTime.getTime() !== stored.endTime.getTime();
    return {
        title: parsed.title,
        description: parsed.description,
        location: parsed.location,
        startTime: moved ? parsed.startTime : undefined,
        endTime: ended ? parsed.endTime : undefined,
        allDay: parsed.allDay !== stored.allDay ? parsed.allDay : undefined,
        rrule: rrule ?? undefined,
        timezone: parsed.timezone,
        status: parsed.status,
        data: attendees ? { ...stored.data, attendees } : undefined,
    };
}

// The Home that sent the invitation names who acted, when it is a member's. A team and a sender by mail are no actor.
function organizerActor(organizerUserId: Reference): Reference | undefined {
    return referenceKind(organizerUserId) === 'person' ? organizerUserId : undefined;
}

function notifyInvitationReceived(calendar: Calendar, parsed: ParsedEvent, link: InvitationLink): void {
    calendar.home.broadcast(buildCalendarEvent(SSEventType.CALENDAR_INVITE_RECEIVED, link.organizerUserId));
    const organizer = parsed.data?.organizer;
    const actor = actorDisplayName(organizer?.name, organizer?.email);
    calendar.home.notify({
        type: 'calendar-invite',
        actor: organizerActor(link.organizerUserId),
        title: actor ? `${actor} invited you` : 'New invitation',
        body: parsed.title,
        tag: calendarInviteTag(link.organizerEventId, parsed.startTime),
        details: { startTime: parsed.startTime.getTime() },
    });
}

function notifyInvitationUpdated(calendar: Calendar, parsed: ParsedEvent, link: InvitationLink): void {
    calendar.home.broadcast(buildCalendarEvent(SSEventType.CALENDAR_INVITE_UPDATED, link.organizerUserId));
    const organizer = parsed.data?.organizer;
    const actor = actorDisplayName(organizer?.name, organizer?.email);
    calendar.home.notify({
        type: 'calendar-invite-updated',
        actor: organizerActor(link.organizerUserId),
        title: actor ? `${actor} updated an invitation` : 'Invitation updated',
        body: parsed.title,
        tag: calendarInviteTag(link.organizerEventId, parsed.startTime),
        details: { startTime: parsed.startTime.getTime() },
    });
}

// The copy's master, or each date of a copy of single dates, never an exception: it inherits the link and would
// answer for its series.
function findLinkedEvents(calendar: Calendar, organizerEventId: string, organizerUserId: Reference): CalendarEvent[] {
    return calendar
        .joinedEvents()
        .where(
            and(
                eq(schema.events.organizerEventId, organizerEventId),
                eq(schema.events.organizerUserId, organizerUserId),
                isNull(schema.events.parentEventId),
            ),
        )
        .all()
        .map((row) => calendar.toEvent(row));
}

// The caller holds the write lock. A CANCEL's revision is stored, so a stale redelivery can be ordered against it; the
// guest's own removal states none.
async function removeOccurrence(
    calendar: Calendar,
    eventId: string,
    recurrenceDate: string,
    revision?: Revision,
): Promise<void> {
    const resource = events.resourceOf(calendar, eventId);
    if (!resource) throw new ApiError(404, 'Event not found');
    const ctx = events.writeContext(false, revision);
    await events.editResource(calendar, resource, (component) =>
        applyEdits(component, new Map([[recurrenceDate, { kind: 'exclusion', id: crypto.randomUUID(), ctx }]])),
    );
}

function notifyInvitationCancelled(
    calendar: Calendar,
    linked: CalendarEvent,
    startTime: Date,
    organizerEventId: string,
    organizerUserId: Reference,
): void {
    const organizer = linked.data?.organizer;
    const actor = actorDisplayName(organizer?.name, organizer?.email);
    calendar.home.notify({
        type: 'calendar-invite-cancelled',
        actor: organizerActor(organizerUserId),
        title: actor ? `${actor} canceled an invitation` : 'Invitation canceled',
        body: linked.title,
        tag: calendarInviteTag(organizerEventId, startTime),
    });
}

async function updateAttendeeStatus(
    calendar: Calendar,
    eventId: string,
    who: CalendarPerson,
    status: Attendee['status'],
): Promise<void> {
    // The guest list is read inside the write lock, so one answer never overwrites another. An answer for the series is
    // the guest's answer on every date, one that holds its own list included.
    const calendarId = await calendar.writeLock.run(async () => {
        const event = events.eventById(calendar, eventId);
        if (!event?.data?.attendees) return null;
        const resource = events.resourceOf(calendar, eventId);
        if (!resource) return null;

        const dates = event.recurrenceDate ? [] : seriesOf(calendar, event).dates;
        const edits = new Map<string | null, VEventEdit>();
        for (const held of [event, ...dates]) {
            if (!held.data?.attendees?.length) continue;
            const data = { ...held.data, attendees: withAttendeeStatus(held.data.attendees, who, status) };
            edits.set(held.recurrenceDate, { kind: 'patch', patch: { data }, ctx: events.writeContext(false) });
        }
        const changed = await events.editResource(calendar, resource, (component) => applyEdits(component, edits));
        return changed ? event.calendarId : null;
    });
    if (calendarId) calendar.announce(SSEventType.CALENDAR_EVENT_UPDATED, calendarId);
}

function withAttendeeStatus(
    attendees: readonly Attendee[],
    who: CalendarPerson,
    status: Attendee['status'],
): Attendee[] {
    return attendees.map((a) => (isAttendee(a, who) ? { ...a, status } : a));
}

// A guest may restore an occurrence they removed themselves. On the organizer's Home an answer only moves the
// PARTSTAT (RFC 5546), so it never brings back an occurrence the organizer deleted.
async function rsvpForOccurrence(
    calendar: Calendar,
    eventId: string,
    who: CalendarPerson,
    status: Attendee['status'],
    occurrence: OccurrenceRef,
    restoreCancelled: boolean,
): Promise<void> {
    const calendarId = await calendar.writeLock.run(async () => {
        // A series deleted while the answer travelled has nothing left to record it on.
        const parent = events.eventById(calendar, eventId);
        if (!parent) return null;

        const key = occurrenceKey(occurrence, parent);
        const existing = exceptionOf(calendar, eventId, key);
        // A deleted occurrence is an EXDATE, which carries no attendee list to record a PARTSTAT in, so a date the guest
        // restores starts from the series.
        if (existing?.status === 'cancelled' && !restoreCancelled) return null;
        const { data } = existing?.status === 'cancelled' ? parent : (existing ?? parent);
        // Only a recorded guest may answer. The occurrence's own list counts, because someone can be invited to
        // one occurrence only.
        const invitees = data?.attendees ?? [];
        if (!invitees.some((a) => isAttendee(a, who))) return null;
        const attendees = withAttendeeStatus(invitees, who, status);

        // The answer is the guest's, so it raises no SEQUENCE on either side.
        const ctx = events.writeContext(false);
        const resource = events.resourceOf(calendar, parent.id);
        if (!resource) return null;
        if (existing && existing.status !== 'cancelled') {
            const patch = { data: { ...data, attendees } };
            const changed = await events.editResource(calendar, resource, (component) =>
                patchEvent(component, key, patch, ctx),
            );
            return changed ? parent.calendarId : null;
        }

        // A zone moves an occurrence at most a day off its key's date. A date the rule doesn't yield is no occurrence,
        // and an answer doesn't make it one.
        const day = Date.parse(`${key}T00:00:00Z`);
        const slot =
            existing ??
            expandRecurrence(parent, new Date(day - DAY_MS), new Date(day + 2 * DAY_MS)).find(
                (candidate) => candidate.occurrenceDate === key,
            );
        if (!slot) return null;
        const answered = events.exceptionEdit(
            parent,
            {
                title: slot.title,
                description: parent.description,
                location: parent.location,
                startTime: slot.startTime,
                endTime: slot.endTime,
                allDay: parent.allDay,
                timezone: parent.timezone,
                recurrenceDate: key,
                status: 'confirmed',
                data: { ...data, attendees },
                createByUserId: parent.createByUserId,
            },
            ctx,
        );
        await events.editResource(calendar, resource, (component) => applyEdits(component, new Map([[key, answered]])));
        return parent.calendarId;
    });
    if (calendarId) calendar.announce(SSEventType.CALENDAR_EVENT_UPDATED, calendarId);
}

async function removeThisAndFuture(calendar: Calendar, eventId: string, recurrenceDate: string): Promise<void> {
    await calendar.writeLock.run(async () => {
        const event = events.eventById(calendar, eventId);
        if (!event) throw new ApiError(404, 'Event not found');
        if (!event.rrule) throw new ApiError(400, 'Not a recurring event');
        const resource = events.resourceOf(calendar, eventId);
        if (!resource) throw new ApiError(404, 'Event not found');
        const rrule = truncateRRule(event.rrule, recurrenceDate, event);
        const { moves } = seriesMoves(seriesOf(calendar, event), { ...event, rrule });
        await events.editResource(calendar, resource, (component) => {
            const ctx = events.writeContext(false);
            applyEdits(component, new Map([[null, { kind: 'patch', patch: { rrule }, ctx, moves }]]));
            cutGuestCopy(component, recurrenceDate);
            return true;
        });
    });
}
