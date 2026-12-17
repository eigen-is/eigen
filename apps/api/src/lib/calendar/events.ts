// Creating, editing and deleting events for a Calendar. An edit changes the stored iCalendar file and then tells the
// other side: guests hear about an invitation or a cancellation, and the organizer hears about an answer. Calendar
// hands its event changes to it, so the routes and the invitation code share one path.

import { isAttendee } from '@workspace/lib/calendar/calendar-utils';
import type { CalendarEvent, EventData } from '@workspace/lib/types/calendar';
import type { Reference } from '@workspace/lib/types/owner';
import { SSEventType } from '@workspace/lib/types/sse';
import { and, eq } from 'drizzle-orm';
import type ICAL from 'ical.js';
import { ApiError } from '../core';
import {
    applyEdits,
    buildResource,
    keepOrganizers,
    parseResource,
    raisedSequence,
    revisionAfter,
    storedRecurrenceIds,
    storedRevisions,
    userStampsOf,
} from '../ical';
import type { EventPatch, EventToBuild, Revision, VEventEdit, WriteContext } from '../ical/ical-component';
import { parseRecurrenceKey } from '../ical/wall-clock';
import type { User } from '../user';
import { calendarPersonOf } from '../user/references';
import type { Calendar } from './calendar';
import * as davStore from './dav-store';
import { eventForResource, stampPeople, validateEventInput } from './event-input';
import { answerOrganizer, organizerOf, tellGuests } from './invite-propagation';
import { seriesMoves } from './recurrence';
import { prepareResource, resourceBytes } from './resource-store';
import * as schema from './schema';
import { dateOf, seriesOf } from './series';
import type { CreateEventArgs, CreateEventRequest, EventPatchRequest, Series } from './types';

// Where an edit writes and what it credits against the quota; the bytes are the one column no caller needs by default.
const STORED_RESOURCE = {
    id: schema.resources.id,
    calendarId: schema.resources.calendarId,
    uri: schema.resources.uri,
    uid: schema.resources.uid,
    etag: schema.resources.etag,
    size: resourceBytes,
};
export type StoredResource = Pick<
    typeof schema.resources.$inferSelect,
    'id' | 'calendarId' | 'uri' | 'uid' | 'etag'
> & {
    size: number;
};

export async function createEvent(
    calendar: Calendar,
    calendarId: string,
    input: CreateEventRequest,
    user?: User,
): Promise<CalendarEvent> {
    const recurrenceDate = input.recurrenceDate ? parseRecurrenceKey(input.recurrenceDate) : null;
    if (input.recurrenceDate && !recurrenceDate) throw new ApiError(400, 'Invalid occurrence date');
    // Looked up before the lock, so no other write waits on the users database.
    const data = await stampPeople(input.data, heldStamps(calendar, input.parentEventId));
    const args = { ...input, recurrenceDate, data };

    // The checks that decide which resource is written run inside the lock.
    const { created, before, after } = await calendar.writeLock.run(async () => {
        // A resource under a calendar nobody owns any more would dangle on its foreign key.
        if (!calendar.calendarRow(calendarId)) throw new ApiError(404, 'Calendar not found');
        validateEventInput(args);
        if (args.parentEventId) return writeOverride(calendar, calendarId, args.parentEventId, args, user);
        // Eigen mints every name it writes: a UID is its author's string and may carry `/`, `..` or quotes.
        const uri = `${crypto.randomUUID()}.ics`;
        const uid = args.uid || crypto.randomUUID();
        if (uidHolder(calendar, calendarId, uid)) throw new ApiError(409, 'An event with this UID already exists');
        const ctx = writeContext(true);
        const event = eventForResource({ id: crypto.randomUUID(), calendarId, uid, input: args, now: ctx.now });
        const resource = buildResource([event]);
        keepOrganizers(resource, organizerOf(calendar.home, user), ctx);
        const prepared = prepareResource(calendarId, resource, null);
        await calendar.writeResource({ calendarId, uri, prepared, creditBytes: 0 });
        const created = requireEvent(calendar, event.id);
        return { created, before: null, after: { master: created, dates: [] } };
    });

    calendar.announce(SSEventType.CALENDAR_EVENT_CREATED, calendarId);
    if (user && !created.invitation) tellGuests(calendar.home, user, before, after).catch(console.error);
    return created;
}

export async function updateEvent(
    calendar: Calendar,
    calendarId: string,
    id: string,
    input: EventPatchRequest,
    user?: User,
    expectedEtag?: string,
): Promise<CalendarEvent> {
    const data = await stampPeople(input.data, heldStamps(calendar, id));
    const { updated, before, after } = await calendar.writeLock.run(() =>
        patchStoredEvent(calendar, calendarId, id, { ...input, data }, user, expectedEtag),
    );
    // Judged on the bytes by their hash, as a PUT is: a save that moved nothing tells nobody.
    if (updated.etag === before.master.etag) return updated;

    calendar.announce(SSEventType.CALENDAR_EVENT_UPDATED, calendarId);
    if (user && !updated.invitation) tellGuests(calendar.home, user, before, after).catch(console.error);
    return updated;
}

export async function deleteEvent(
    calendar: Calendar,
    calendarId: string,
    id: string,
    user?: User,
    expectedEtag?: string,
): Promise<void> {
    const erased = await calendar.writeLock.run(async () => {
        const target = eventById(calendar, id);
        const before = target && seriesOf(calendar, target);
        const existing = await eraseStoredEvent(calendar, calendarId, id, expectedEtag);
        if (!before || !existing) return null;
        // An erased master leaves no file, so the series after it is the one before, cancelled at the raised revision.
        const after = existing.parentEventId
            ? seriesOf(calendar, existing)
            : {
                  ...before,
                  master: {
                      ...before.master,
                      status: 'cancelled' as const,
                      sequence: existing.sequence,
                      updatedAt: existing.updatedAt,
                  },
              };
        return { existing, before, after };
    });
    if (!erased) return;
    const { existing, before, after } = erased;

    if (!existing.invitation) {
        if (user) tellGuests(calendar.home, user, before, after).catch(console.error);
    } else if (user) {
        // A guest's delete declines what listed them, and a cancelled date or series lists nobody.
        const me = calendarPersonOf(user);
        const held = existing.parentEventId ? [existing] : [before.master, ...before.dates];
        if (held.some((e) => e.status !== 'cancelled' && e.data?.attendees?.some((a) => isAttendee(a, me)))) {
            answerOrganizer(existing, user, 'declined');
        }
    }

    calendar.announce(SSEventType.CALENDAR_EVENT_DELETED, calendarId);
}

// Re-home a resource inside this Home: one transaction, so the rows keep their identity and no window shows
// the event in both calendars.
export async function moveEvent(
    calendar: Calendar,
    calendarId: string,
    id: string,
    targetCalendarId: string,
    expectedEtag?: string,
): Promise<CalendarEvent> {
    const moved = await calendar.writeLock.run(async () => {
        const existing = eventById(calendar, id);
        if (!existing || existing.calendarId !== calendarId) throw new ApiError(404, 'Event not found');
        if (existing.parentEventId) throw new ApiError(400, 'Cannot move a single recurrence occurrence');
        if (targetCalendarId === calendarId) return false;
        if (!calendar.calendarRow(targetCalendarId)) throw new ApiError(404, 'Calendar not found');
        const resource = resourceOf(calendar, id);
        if (!resource) throw new ApiError(404, 'Event not found');
        assertEtag(resource, expectedEtag);
        // The target holding this UID would throw on its UNIQUE index.
        if (uidHolder(calendar, targetCalendarId, resource.uid)) {
            throw new ApiError(409, 'The target calendar already holds this event');
        }
        // A name the target already holds becomes a fresh one, or the move would collide on (calendarId, uri).
        const taken = !!davStore.getResourceMeta(calendar, targetCalendarId, resource.uri);
        const targetUri = taken ? `${crypto.randomUUID()}.ics` : resource.uri;

        calendar.db.transaction((tx) => {
            const sourceCtag = calendar.bumpCtag(tx, calendarId);
            calendar.tombstone(tx, calendarId, resource.uri, sourceCtag);
            const targetCtag = calendar.bumpCtag(tx, targetCalendarId);
            // Moving A→B then B→A must not leave A listing the uri as both a 200 and a 404.
            tx.delete(schema.resourceTombstones)
                .where(
                    and(
                        eq(schema.resourceTombstones.calendarId, targetCalendarId),
                        eq(schema.resourceTombstones.uri, targetUri),
                    ),
                )
                .run();
            tx.update(schema.resources)
                .set({ calendarId: targetCalendarId, uri: targetUri, resourceCtag: targetCtag })
                .where(eq(schema.resources.id, resource.id))
                .run();
            tx.update(schema.events)
                .set({ calendarId: targetCalendarId })
                .where(eq(schema.events.resourceId, resource.id))
                .run();
        });
        return true;
    });

    if (moved) {
        calendar.announce(SSEventType.CALENDAR_EVENT_UPDATED, calendarId);
        calendar.announce(SSEventType.CALENDAR_EVENT_UPDATED, targetCalendarId);
    }
    return requireEvent(calendar, id);
}

// Caller holds the write lock; the row it answers with is what the decline or cancellation mail is composed from, its
// occurrence named as the bytes it erases named it.
export async function eraseStoredEvent(
    calendar: Calendar,
    calendarId: string,
    id: string,
    expectedEtag?: string,
): Promise<(CalendarEvent & Pick<EventToBuild, 'recurrenceId'>) | null> {
    const existing = eventById(calendar, id);
    // A cancelled date is gone already, so deleting its row again changes nothing, as a second delete does.
    if (!existing || (existing.parentEventId && existing.status === 'cancelled')) return null;
    if (existing.calendarId !== calendarId) throw new ApiError(404, 'Event not found');
    const resource = resourceOf(calendar, id);
    if (!resource) throw new ApiError(404, 'Event not found');
    assertEtag(resource, expectedEtag);

    const ctx = writeContext(!existing.invitation);
    const component = storedComponent(calendar, resource);
    if (!existing.recurrenceDate) {
        // The purge leaves no file to hold the revision, so the series' CANCEL or the guest's REPLY takes it here.
        const { sequence } = revisionAfter(ctx, raisedSequence(storedRevisions(component)), existing);
        await calendar.purgeResource(resource);
        return { ...existing, sequence, updatedAt: ctx.now };
    }
    // A copy of single dates has no master: it loses one date at a time, and goes whole with its last.
    const recurrenceId = storedRecurrenceIds(component).get(existing.recurrenceDate);
    applyEdits(component, new Map([[existing.recurrenceDate, { kind: 'exclusion', id: existing.id, ctx }]]));
    if (component.getFirstSubcomponent('vevent')) await writeComponent(calendar, resource, component);
    else await calendar.purgeResource(resource);
    if (!existing.parentEventId) return { ...existing, recurrenceId };
    // The CANCEL names the revision the exclusion was stamped with.
    const { sequence, updatedAt } = requireEvent(calendar, id);
    return { ...existing, recurrenceId, sequence, updatedAt };
}

// The stored component of a resource: the bytes are the truth, so every path that parses them reads them itself.
export function storedComponent(calendar: Calendar, resource: Pick<StoredResource, 'id'>): ICAL.Component {
    const row = calendar.db
        .select({ ics: schema.resources.ics })
        .from(schema.resources)
        .where(eq(schema.resources.id, resource.id))
        .get();
    if (!row) throw new ApiError(404, 'Event not found');
    return parseResource(new TextDecoder().decode(row.ics));
}

export function eventById(calendar: Calendar, id: string): CalendarEvent | null {
    const row = calendar.joinedEvents().where(eq(schema.events.id, id)).get();
    return row ? calendar.toEvent(row) : null;
}

export function resourceOf(calendar: Calendar, eventId: string): StoredResource | null {
    return (
        calendar.db
            .select(STORED_RESOURCE)
            .from(schema.resources)
            .innerJoin(schema.events, eq(schema.events.resourceId, schema.resources.id))
            .where(eq(schema.events.id, eventId))
            .get() ?? null
    );
}

// Caller holds the write lock: re-serializes the resource the caller resolved, through the facade's one write.
export function writeComponent(calendar: Calendar, resource: StoredResource, component: ICAL.Component): Promise<void> {
    return calendar.writeResource({
        calendarId: resource.calendarId,
        uri: resource.uri,
        prepared: prepareResource(resource.calendarId, component, resource.id),
        creditBytes: resource.size,
    });
}

// Caller holds the write lock: the bytes it mutates are the bytes the commit overwrites, and only a change is written.
export async function editResource(
    calendar: Calendar,
    resource: StoredResource,
    mutate: (component: ICAL.Component) => boolean,
): Promise<boolean> {
    const component = storedComponent(calendar, resource);
    const changed = mutate(component);
    if (changed) await writeComponent(calendar, resource, component);
    return changed;
}

// An exception is one VEVENT inside its master's file; a cancellation rides as an EXDATE plus its stamp.
export function exceptionEdit(parent: CalendarEvent, input: CreateEventArgs, ctx: WriteContext): VEventEdit {
    const id = crypto.randomUUID();
    if (input.status === 'cancelled') return { kind: 'exclusion', id, ctx };
    const event = eventForResource({
        id,
        calendarId: parent.calendarId,
        uid: parent.uid,
        input: { ...input, rrule: null },
        now: ctx.now,
    });
    return { kind: 'override', event, ctx };
}

// `revision` is what a message states for the item an edit names; a local write states none.
export function writeContext(actorIsOrganizer: boolean, revision?: Revision): WriteContext {
    return { now: new Date(), actorIsOrganizer, sequence: revision?.sequence, dtstamp: revision?.dtstamp };
}

// Every address the stored series of an event lists, on any of its dates, with the person stamp it carries there.
function heldStamps(
    calendar: Calendar,
    eventId: string | null | undefined,
): ReadonlyMap<string, Reference | undefined> {
    const resource = eventId ? resourceOf(calendar, eventId) : null;
    return userStampsOf(resource && storedComponent(calendar, resource));
}

// Caller holds the write lock, so the row the patch is computed against is the row the write overwrites.
async function patchStoredEvent(
    calendar: Calendar,
    calendarId: string,
    id: string,
    input: EventPatch,
    user?: User,
    expectedEtag?: string,
): Promise<{ updated: CalendarEvent; before: Series; after: Series }> {
    const existing = eventById(calendar, id);
    // 404 (not 403) on calendar mismatch so a share on one calendar can't oracle event ids in another.
    if (!existing || existing.calendarId !== calendarId) throw new ApiError(404, 'Event not found');
    const before = seriesOf(calendar, existing);

    const organizer = !existing.invitation;
    if (!organizer) input = { data: guestData(existing.data, input.data) };

    // The stored rule passed these checks when it was projected, so it is checked again only beside a moved start.
    const rrule = input.rrule || input.startTime ? (input.rrule ?? existing.rrule) : null;
    validateEventInput({
        rrule,
        startTime: input.startTime ?? existing.startTime,
        endTime: input.endTime ?? existing.endTime,
    });

    const resource = resourceOf(calendar, id);
    if (!resource) throw new ApiError(404, 'Event not found');
    assertEtag(resource, expectedEtag);

    if (existing.parentEventId && input.status === 'cancelled') {
        const exclusion: VEventEdit = { kind: 'exclusion', id: existing.id, ctx: writeContext(organizer) };
        await editResource(calendar, resource, (component) =>
            applyEdits(component, new Map([[existing.recurrenceDate, exclusion]])),
        );
        const cancelled = requireEvent(calendar, id);
        return { updated: cancelled, before, after: seriesOf(calendar, cancelled) };
    }

    const startMoved = input.startTime !== undefined && input.startTime.getTime() !== existing.startTime.getTime();
    const endMoved = input.endTime !== undefined && input.endTime.getTime() !== existing.endTime.getTime();
    const allDayMoved = input.allDay !== undefined && input.allDay !== existing.allDay;

    const ctx = writeContext(!!user && organizer);
    const allDay = input.allDay ?? existing.allDay;
    const to = {
        startTime: input.startTime ?? existing.startTime,
        endTime: input.endTime ?? existing.endTime,
        allDay,
        timezone: allDay ? null : (input.timezone ?? existing.timezone),
        // An empty rule changes nothing, as the patch reads it.
        rrule: input.rrule || existing.rrule,
    };
    const moved = startMoved || allDayMoved || to.timezone !== existing.timezone || to.rrule !== existing.rrule;
    const { moves, patches } = moved && !existing.parentEventId ? seriesMoves(before, to) : {};
    const patch = {
        title: input.title?.trim(),
        description: input.description,
        location: input.location,
        startTime: startMoved ? input.startTime : undefined,
        endTime: endMoved ? input.endTime : undefined,
        allDay: allDayMoved ? input.allDay : undefined,
        rrule: input.rrule ?? undefined,
        timezone: input.timezone,
        status: input.status,
        data: input.data ?? undefined,
    };
    await editResource(calendar, resource, (component) => {
        const edits = new Map<string | null, VEventEdit>([
            [existing.recurrenceDate, { kind: 'patch', patch, ctx, moves }],
        ]);
        for (const [key, moved] of patches ?? []) edits.set(key, { kind: 'patch', patch: moved, ctx });
        const patched = applyEdits(component, edits);
        const organized = organizer && keepOrganizers(component, organizerOf(calendar.home, user), ctx);
        return patched || organized;
    });

    const updated = requireEvent(calendar, id);
    return { updated, before, after: seriesOf(calendar, updated) };
}

async function writeOverride(
    calendar: Calendar,
    calendarId: string,
    parentEventId: string,
    input: CreateEventArgs,
    user: User | undefined,
): Promise<{ created: CalendarEvent; before: Series; after: Series }> {
    const parent = eventById(calendar, parentEventId);
    if (!parent || parent.calendarId !== calendarId || parent.parentEventId) {
        throw new ApiError(404, 'Event not found');
    }
    const resource = resourceOf(calendar, parent.id);
    if (!resource) throw new ApiError(404, 'Event not found');
    assertEtag(resource, input.etag);
    // A RECURRENCE-ID and an EXDATE are both written from this key.
    const key = input.recurrenceDate;
    if (!key) throw new ApiError(400, 'Invalid occurrence date');

    const before = seriesOf(calendar, parent);
    const date = dateOf(before, key);
    const organizer = !parent.invitation;
    const own = organizer ? input : { ...date, data: guestData(date.data, input.data) };
    const ctx = writeContext(organizer);
    const edit = exceptionEdit(parent, own, ctx);
    await editResource(calendar, resource, (component) => {
        const edited = applyEdits(component, new Map([[key, edit]]));
        const organized = organizer && keepOrganizers(component, organizerOf(calendar.home, user), ctx);
        return edited || organized;
    });
    const after = seriesOf(calendar, parent);
    return { created: after.dates.find((d) => d.recurrenceDate === key) ?? after.master, before, after };
}

// On a linked copy the guest's own reminders and color are theirs to change, and the rest stays the organizer's.
function guestData(held: EventData | null, edit: EventData | null | undefined): EventData {
    return { ...held, reminders: edit?.reminders ?? held?.reminders, color: edit?.color ?? held?.color };
}

// An event a write under the lock just stored or read through its series, so only a delete since then misses it.
function requireEvent(calendar: Calendar, id: string): CalendarEvent {
    const event = eventById(calendar, id);
    if (!event) throw new ApiError(404, 'Event not found');
    return event;
}

// Caller holds the write lock, so the etag judged is the one the write replaces. A series and its overrides share one
// resource and so one etag. A caller that loaded none, such as a script, writes unconditionally.
function assertEtag(resource: StoredResource, expectedEtag: string | undefined): void {
    if (expectedEtag !== undefined && expectedEtag !== resource.etag) {
        throw new ApiError(412, 'Event was changed elsewhere');
    }
}

function uidHolder(calendar: Calendar, calendarId: string, uid: string): { uri: string } | undefined {
    return calendar.db
        .select({ uri: schema.resources.uri })
        .from(schema.resources)
        .where(and(eq(schema.resources.calendarId, calendarId), eq(schema.resources.uid, uid)))
        .get();
}
