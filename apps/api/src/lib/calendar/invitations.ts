// Invitations as they reach a Home. A REQUEST, from another Home on this server or from verified mail, carries one
// series' events and takes one decision with at most one write: file a copy, update the copy linked to its organizer,
// or drop it, as it does a message older than the copy. A cancellation follows the same link and the same order. rsvp
// sends the guest's answer back, and the organizer's Home records it through receiveAttendeeStatus and
// receiveRsvpForOccurrence. Callers, such as the home relay and inbound mail, use Calendar.

import type { GuestMatcher } from '@workspace/lib/calendar/calendar-utils';
import { guestMatcher, isAttendee } from '@workspace/lib/calendar/calendar-utils';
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
    guestCutOf,
    isNewerRevision,
    patchEvent,
    sizeCap,
    stampInvitationLink,
    storedOrganizer,
    storedRecurrenceIds,
    storedRevisions,
} from '../ical';
import type { EventToBuild, Revision, VEventEdit } from '../ical/ical-component';
import type { ParsedEvent, RecurrenceId } from '../ical/ical-parse';
import { computeOccurrenceTimes, parseRecurrenceKey, recurrenceKeyIn, ruleYields, seriesDay } from '../ical/wall-clock';
import type { User } from '../user';
import { actorDisplayName } from '../user';
import { calendarPersonOf } from '../user/references';
import type { Calendar } from './calendar';
import { eventForResource } from './event-input';
import * as events from './events';
import { answerOrganizer } from './invite-propagation';
import { constrainRRule, isSeriesMove } from './recurrence';
import { isStorableUid, prepareResource } from './resource-store';
import * as schema from './schema';
import { dateOf, seriesOf, yieldedDate } from './series';
import { exceptionEdit, moved } from './series-edit';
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
    const created = outcome.kind === 'created';
    calendar.announce(
        created ? SSEventType.CALENDAR_EVENT_CREATED : SSEventType.CALENDAR_EVENT_UPDATED,
        outcome.calendarId,
    );
    // A member who saves a team's event gets their own change in their copy, and no notice of it.
    if (link.createByUserId !== calendar.home.user.id) notifyInvitation(calendar, lead, link, created);
}

// Cancels dates of one series in one write. removeInvitation would delete the guest's whole linked series.
export async function cancelInvitationOccurrences(
    calendar: Calendar,
    organizerEventId: string,
    organizerUserId: Reference,
    occurrences: readonly (OccurrenceRef & Revision)[],
): Promise<void> {
    // The write returns the dates that went, for the notices after the lock.
    const cancelled = await unlessRefused(
        organizerEventId,
        () =>
            calendar.writeLock.run(async () => {
                const copies = findLinkedEvents(calendar, organizerEventId, organizerUserId);
                const linked = copies.at(0);
                const resource = linked && events.resourceOf(calendar, linked.id);
                if (!linked || !resource) return null;
                const component = events.storedComponent(calendar, resource);
                const revisions = storedRevisions(component);
                const live = storedRecurrenceIds(component);
                const edits = new Map<string, VEventEdit>();
                const dates = new Map<string, CalendarEvent>();
                for (const occurrence of occurrences) {
                    const key = occurrenceKey(occurrence, linked);
                    const held = revisions.get(key) ?? null;
                    if (!isNewerRevision(occurrence, held)) continue;
                    // A date already cancelled here counts only at a newer revision, so a redelivery tells nobody.
                    if (held && !live.has(key) && isNewerRevision(held, occurrence)) continue;
                    // A copy of single dates has no series to remove a date from, only the dates it holds.
                    const date = linked.recurrenceDate
                        ? copies.find((e) => e.recurrenceDate === key)
                        : { ...linked, ...computeOccurrenceTimes(linked, key) };
                    if (!date) continue;
                    // A date named twice takes its newest revision.
                    revisions.set(key, occurrence);
                    const ctx = events.writeContext(false, occurrence);
                    edits.set(key, { kind: 'exclusion', id: crypto.randomUUID(), ctx });
                    dates.set(key, date);
                }
                if (!edits.size) return null;
                applyEdits(component, edits);
                if (component.getFirstSubcomponent('vevent')) {
                    const { calendarId, uri } = resource;
                    const prepared = prepareResource(calendarId, component, resource.id);
                    // A cancellation is a removal, so like a delete it is credited whole and no budget refuses it.
                    const creditBytes = prepared.bytes.byteLength;
                    await calendar.writeResource({ calendarId, uri, prepared, creditBytes });
                } else {
                    await calendar.purgeResource(resource);
                }
                return { calendarId: linked.calendarId, dates };
            }),
        null,
    );
    if (!cancelled) return;
    calendar.home.broadcast(buildCalendarEvent(SSEventType.CALENDAR_INVITE_CANCELLED, organizerUserId));
    calendar.announce(SSEventType.CALENDAR_EVENT_UPDATED, cancelled.calendarId);
    for (const date of cancelled.dates.values()) {
        notifyInvitationCancelled(calendar, date, date.startTime, organizerEventId, organizerUserId);
    }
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
    calendar.announce(SSEventType.CALENDAR_EVENT_DELETED, linked.calendarId);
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
    input: { status: Attendee['status']; scope?: RecurrenceScope; recurrenceDate?: string },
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
    // An answer names its date as the guest saw it and as the stored file names it. A copy of one date has no series to
    // ask.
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
        const held = dateOf(seriesOf(calendar, event), recurrenceDate);
        const isDeleted = held.status === 'cancelled';
        const date = answered(isDeleted ? { ...yieldedDate(event, recurrenceDate), sequence: held.sequence } : held);
        await rsvpForOccurrence(calendar, eventId, who, input.status, { recurrenceDate, recurrenceId: null }, true);
        answerOrganizer(calendar, date, user, input.status, eventId);
    } else {
        await updateAttendeeStatus(calendar, eventId, who, input.status);
        answerOrganizer(calendar, answered(event), user, input.status, eventId);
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
    const stored = calendar.joinedEvents(eq(schema.events.uid, requested[0].uid)).map((row) => calendar.toEvent(row));
    // An exception inherits the link and would answer for the series, so only own VEVENTs count.
    const series =
        stored.find((e) => !e.parentEventId && e.data?.organizerEventId) ?? stored.find((e) => !e.parentEventId);
    // A RECURRENCE-ID the message repeats keeps its newest event. A message that carries its master was keyed in that
    // master's zone, the series' own.
    const latest = new Map<string | null, ParsedEvent>();
    for (const parsed of requested) {
        const key = master || !series ? parsed.recurrenceDate : occurrenceKey(parsed, series);
        const prior = latest.get(key);
        if (!prior || isNewerRevision(parsed, prior)) latest.set(key, parsed);
    }
    const resource = series && events.resourceOf(calendar, series.id);
    if (!series || !resource) return fileNewInvitation(calendar, [...latest.values()], link);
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
        return fileNewInvitation(calendar, [...latest.values()], link, { dates, resource, component });
    }

    const revisions = storedRevisions(component);
    const cut = guestCutOf(component);
    // A date new to the copy is as private as the copy, or the next date of a guest who hid one would be open.
    const isPrivate = [...held.values()].some((copy) => !copy.parentEventId && copy.visibility === 'private');
    const isMe = guestMatcher(calendarPersonOf(calendar.home.user));
    const seriesAnswer = answerOf(series, isMe);
    const masterAnswer = master && answerOf(master, isMe);
    // After a move to another day a key can name another date than the one the guest answered.
    const shifted = !!master && seriesDay(series).getTime() !== seriesDay(master).getTime();
    const moving = !!master && isSeriesMove(series, { ...master, rrule: constrainRRule(master, cut) });
    // An older message, judged by its master, brings back no date the copy doesn't hold (RFC 5546 § 2.1.5).
    const stale = !!master && !isNewerRevision(master, revisions.get(null) ?? null);
    const edits = new Map<string | null, VEventEdit>();
    for (const [key, parsed] of latest) {
        // A date from the guest's own cut of the series on stays cut.
        if (key && cut && key >= cut) continue;
        if (key && stale && !revisions.has(key)) continue;
        const existing = held.get(key);
        // A removed date holds no list. A date the copy doesn't hold, or holds for another date, has the series'
        // answer, unless a move reschedules it and the message gives it one of its own.
        const apart = moving && answerOf(parsed, isMe) !== masterAnswer;
        const isSame = existing && (!key || !shifted);
        const own = isSame ? answerOf(existing, isMe) : apart ? undefined : seriesAnswer;
        const attendees = keepOwnAnswer(isMe, parsed, own, revisions.get(key) ?? revisions.get(null) ?? null, cut);
        const asked = !existing && isPrivate ? { ...parsed, visibility: 'private' as const } : parsed;
        const edit = requestedEdit(series, existing, asked, attendees, key, revisions, cut);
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
        // An organizer's client repeats the times in every message, as the web form does.
        const { title, description, location, startTime, endTime, allDay, status } = parsed;
        const patch = {
            ...moved({ title, description, location, startTime, endTime, allDay, timezone, status }, existing),
            // A series message with no rule ends a repeat the copy could expand: its organizer stopped the series.
            rrule: key === null ? (constrainRRule(parsed, cut) ?? (existing.rrule ? null : undefined)) : undefined,
            // Both marks of a copy are the guest's own, so a message only ever turns private on and leaves free alone.
            visibility: parsed.visibility === 'private' ? parsed.visibility : undefined,
            data: attendees ? { ...existing.data, attendees } : undefined,
        };
        return { kind: 'patch', patch, ctx: events.writeContext(false, parsed) };
    }
    // A copy of single dates has no series to exclude another date from.
    if (cancelled && series.recurrenceDate) return null;
    const exception = {
        ...parsed,
        timezone,
        // A cancelled date's row always says busy, so a date that comes back takes its series' value.
        availability: series.recurrenceDate ? parsed.availability : series.availability,
        recurrenceDate: key,
        data: { ...series.data, attendees: attendees ?? (existing ?? series).data?.attendees ?? [] },
        createByUserId: series.createByUserId,
    };
    return exceptionEdit(series, exception, events.writeContext(false, parsed));
}

// The caller holds the write lock. A new copy is built from the message in the default calendar. A copy of single dates
// the series replaces keeps its file, reminders and color, and each date's row, answer and free go to that occurrence.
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
    if (!isStorableUid(requested[0].uid)) return { kind: 'dropped', reason: 'the UID is not storable' };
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
    // The later half of a split starts with what the guest set on their copy of the series it came from.
    const splitFrom = link.splitFrom ? findLinkedEvents(calendar, link.splitFrom, link.organizerUserId) : [];
    const split = splitFrom.flatMap((copy) => [copy, ...seriesOf(calendar, copy).dates]);
    const older = new Map(split.map((copy) => [copy.recurrenceDate, copy]));
    const copies = [...(replaces?.dates ?? older).values()];
    const kept = copies.at(0);
    // A date the series states no exception for shows through its master, so one private date hides the whole copy.
    const heldPrivate = copies.some((copy) => copy.visibility === 'private');
    const isMe = guestMatcher(calendarPersonOf(calendar.home.user));

    const now = new Date();
    const rows = requested.map((parsed) => {
        const held = replaces?.dates.get(parsed.recurrenceDate);
        const marked = held ?? older.get(parsed.recurrenceDate) ?? older.get(null);
        return eventForResource({
            id: held?.id ?? crypto.randomUUID(),
            calendarId,
            uid: parsed.uid,
            now,
            input: {
                ...parsed,
                visibility: heldPrivate ? 'private' : parsed.visibility,
                availability: marked?.availability ?? parsed.availability,
                data: {
                    ...parsed.data,
                    organizer: { ...organizer, userId: link.organizerUserId },
                    organizerEventId: link.organizerEventId,
                    attendees: held
                        ? keepOwnAnswer(isMe, parsed, answerOf(held, isMe), heldRevision(held), null)
                        : parsed.data?.attendees,
                    // A linked copy lets the guest keep their own reminders and color.
                    reminders: kept?.data?.reminders ?? parsed.data?.reminders,
                    color: kept?.data?.color,
                },
                createByUserId: link.createByUserId,
            },
        });
    });
    await calendar.writeResource({
        calendarId,
        uri: replaces?.resource.uri ?? `${crypto.randomUUID()}.ics`,
        prepared: prepareResource(calendarId, buildResource(rows, sizeCap()), replaces?.resource.id ?? null),
        creditBytes: replaces?.resource.size ?? 0,
    });
    return { kind: 'created', calendarId };
}

function answerOf(event: Pick<CalendarEvent, 'data'>, isWho: GuestMatcher): Attendee['status'] | undefined {
    return event.data?.attendees?.find(isWho)?.status;
}

// The guest's own answer stands until the organizer reschedules, which asks again as NEEDS-ACTION. Without one the
// message's stands, except the decline a cut copy's organizer echoes, which answers none of the dates kept.
function keepOwnAnswer(
    isMe: GuestMatcher,
    parsed: ParsedEvent,
    own: Attendee['status'] | undefined,
    stored: Revision | null,
    cut: string | null,
): Attendee[] | undefined {
    const incoming = parsed.data?.attendees;
    const theirs = incoming?.find(isMe)?.status;
    const asked = theirs === 'pending' && stored && parsed.sequence > stored.sequence;
    const echoedCut = cut && theirs === 'declined';
    if (!incoming || !own || asked || (own === 'pending' && !echoedCut)) return incoming;
    return withAttendeeStatus(incoming, isMe, own);
}

// The Home that sent the invitation names who acted, when it is a member's. A team and a sender by mail are no actor.
function organizerActor(organizerUserId: Reference): Reference | undefined {
    return referenceKind(organizerUserId) === 'person' ? organizerUserId : undefined;
}

// A new invitation, or an update of one the guest holds.
function notifyInvitation(calendar: Calendar, parsed: ParsedEvent, link: InvitationLink, created: boolean): void {
    const sse = created ? SSEventType.CALENDAR_INVITE_RECEIVED : SSEventType.CALENDAR_INVITE_UPDATED;
    calendar.home.broadcast(buildCalendarEvent(sse, link.organizerUserId));
    const organizer = parsed.data?.organizer;
    const actor = actorDisplayName(organizer?.name, organizer?.email);
    const [named, unnamed] = created
        ? ['invited you', 'New invitation']
        : ['updated an invitation', 'Invitation updated'];
    calendar.home.notify({
        type: created ? 'calendar-invite' : 'calendar-invite-updated',
        actor: organizerActor(link.organizerUserId),
        title: actor ? `${actor} ${named}` : unnamed,
        body: parsed.title,
        tag: calendarInviteTag(link.organizerEventId, parsed.startTime),
        details: { startTime: parsed.startTime.getTime() },
    });
}

// The copy's master, or each date of a copy of single dates, never an exception: it inherits the link and would
// answer for its series.
function findLinkedEvents(calendar: Calendar, organizerEventId: string, organizerUserId: Reference): CalendarEvent[] {
    return calendar
        .joinedEvents(
            and(
                eq(schema.events.organizerEventId, organizerEventId),
                eq(schema.events.organizerUserId, organizerUserId),
                isNull(schema.events.parentEventId),
            ),
        )
        .map((row) => calendar.toEvent(row));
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

        const isWho = guestMatcher(who);
        const dates = event.recurrenceDate ? [] : seriesOf(calendar, event).dates;
        const edits = new Map<string | null, VEventEdit>();
        for (const held of [event, ...dates]) {
            if (!held.data?.attendees?.length) continue;
            const data = { ...held.data, attendees: withAttendeeStatus(held.data.attendees, isWho, status) };
            edits.set(held.recurrenceDate, { kind: 'patch', patch: { data }, ctx: events.writeContext(false) });
        }
        const changed = await events.editResource(calendar, resource, (component) => applyEdits(component, edits));
        return changed ? event.calendarId : null;
    });
    if (calendarId) calendar.announce(SSEventType.CALENDAR_EVENT_UPDATED, calendarId);
}

function withAttendeeStatus(
    attendees: readonly Attendee[],
    isWho: GuestMatcher,
    status: Attendee['status'],
): Attendee[] {
    return attendees.map((a) => (isWho(a) ? { ...a, status } : a));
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
        const resource = parent && events.resourceOf(calendar, parent.id);
        if (!parent || !resource) return null;

        const key = occurrenceKey(occurrence, parent);
        const held = seriesOf(calendar, parent).dates.find((date) => date.recurrenceDate === key);
        // A deleted occurrence is an EXDATE, which carries no attendee list to record a PARTSTAT in, so a date
        // the guest restores starts from the series. No answer makes a date the rule doesn't yield one.
        const own = held?.status === 'cancelled' ? null : held;
        if (held && !own && !restoreCancelled) return null;
        if (!held && !ruleYields(parent.rrule, parent.startTime, parent.timezone, [key])(key)) return null;
        // Only a recorded guest may answer. The occurrence's own list counts, because someone can be invited to
        // one occurrence only.
        const invitees = (own ?? parent).data?.attendees ?? [];
        const isWho = guestMatcher(who);
        if (!invitees.some(isWho)) return null;
        const data = { ...(own ?? parent).data, attendees: withAttendeeStatus(invitees, isWho, status) };

        // The answer is the guest's, so it raises no SEQUENCE on either side.
        const ctx = events.writeContext(false);
        const slot = {
            ...parent,
            ...computeOccurrenceTimes(parent, key),
            recurrenceDate: key,
            status: 'confirmed' as const,
        };
        const edit: VEventEdit = own
            ? { kind: 'patch', patch: { data }, ctx }
            : exceptionEdit(parent, { ...slot, data }, ctx);
        const changed = await events.editResource(calendar, resource, (c) => applyEdits(c, new Map([[key, edit]])));
        return changed ? parent.calendarId : null;
    });
    if (calendarId) calendar.announce(SSEventType.CALENDAR_EVENT_UPDATED, calendarId);
}
