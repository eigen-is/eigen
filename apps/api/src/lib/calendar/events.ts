// Creating, editing, moving and deleting events for a Calendar. An edit changes the stored iCalendar file and then
// tells the other side: guests hear about an invitation or a cancellation, and the organizer hears about an answer. A
// move to another owner's calendar hands a copy to that owner's Home through the home relay, and that Home decides
// whether the mover may write there. Calendar hands its event changes to it, so the routes and the invitation code
// share one path.

import { isAttendee } from '@workspace/lib/calendar/calendar-utils';
import type { CalendarEvent, RecurrenceScope, SeriesScope } from '@workspace/lib/types/calendar';
import type { Caller } from '@workspace/lib/types/drive-access';
import { parseOwnerId } from '@workspace/lib/types/owner';
import { SSEventType } from '@workspace/lib/types/sse';
import { and, eq, isNull } from 'drizzle-orm';
import type ICAL from 'ical.js';
import { homeFolderExists } from '../config/paths';
import { ApiError } from '../core';
import { callerOf } from '../drive/acl';
import { askHome, trackDelivery } from '../home/home-relay';
import {
    applyEdits,
    buildResource,
    copyResource,
    cutGuestCopy,
    keepOrganizers,
    parseResource,
    raisedSequence,
    revisionAfter,
    serializeResource,
    storedRecurrenceIds,
    storedRevisions,
    userStampsOf,
} from '../ical';
import type { EventPatch, Revision, WriteContext } from '../ical/ical-component';
import type { RecurrenceId } from '../ical/ical-parse';
import { EIGEN, uidOf } from '../ical/ical-parse';
import { parseRecurrenceKey } from '../ical/wall-clock';
import type { User } from '../user';
import { getMemberships } from '../user';
import { calendarPersonOf } from '../user/references';
import type { Calendar } from './calendar';
import * as davStore from './dav-store';
import { eventForResource, stampPeople, validateEventInput } from './event-input';
import type { MovedIn } from './home-calls';
import { answerOrganizer, organizerOf, tellGuests } from './invite-propagation';
import { settleRule } from './recurrence';
import { prepareResource, resourceBytes } from './resource-store';
import * as schema from './schema';
import { dateOf, seriesOf } from './series';
import { editSeries } from './series-edit';
import { checkPermission } from './shares';
import type { CreateEventRequest, EventPatchRequest, Series, SeriesChange } from './types';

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
    // Looked up before the lock, so no other write waits on the users database.
    const args = { ...input, data: await stampPeople(input.data, new Map()) };
    validateEventInput(args);
    const uid = args.uid || crypto.randomUUID();
    const event = eventForResource({ id: crypto.randomUUID(), calendarId, uid, input: args, now: new Date() });
    const resource = buildResource([settleRule(event)]);
    const added = await calendar.writeLock.run(() => storeNew(calendar, calendarId, resource, user));
    return announceNew(calendar, calendarId, added, user);
}

// A series another owner's Home moves here, or null when `caller` may not write the calendar. A move's UID is that
// move's alone, so a copy held under it is an earlier try's: the retry takes it and tells nobody.
export async function storeMoved(calendar: Calendar, moved: MovedIn): Promise<CalendarEvent | null> {
    const { calendarId, mover, caller } = moved;
    const resource = parseResource(moved.ics);
    const stored = await calendar.writeLock.run(async () => {
        if (!mayWrite(calendar, calendarId, caller)) return null;
        const held = uidHolder(calendar, calendarId, uidOf(resource.getAllSubcomponents('vevent')[0]));
        if (!held) return { added: await storeNew(calendar, calendarId, resource, mover) };
        return { held: requireEvent(calendar, leadsOf(calendar, held.id)[0].id) };
    });
    if (!stored?.added) return stored?.held ?? null;
    return announceNew(calendar, calendarId, stored.added, mover);
}

// The Home's owner writes every calendar of it. Anyone else needs a write share, and on a team's calendar membership.
function mayWrite(calendar: Calendar, calendarId: string, caller: Caller): boolean {
    const ownerId = calendar.home.user.id;
    const owner = parseOwnerId(ownerId);
    if (ownerId === caller.id) return true;
    if (owner.type === 'team' && !caller.teamIds.includes(owner.id)) return false;
    return checkPermission(calendar, calendarId, caller) === 'write';
}

// Caller holds the write lock, so the checks that decide which resource is written run inside it.
async function storeNew(calendar: Calendar, calendarId: string, file: ICAL.Component, user?: User): Promise<Series> {
    // A resource under a calendar nobody owns any more would dangle on its foreign key.
    if (!calendar.calendarRow(calendarId)) throw new ApiError(404, 'Calendar not found');
    keepOrganizers(file, organizerOf(calendar.home, user), writeContext(true));
    const prepared = prepareResource(calendarId, file, null);
    if (uidHolder(calendar, calendarId, prepared.uid)) throw new ApiError(409, 'An event with this UID already exists');
    // Eigen mints every name it writes: a UID is its author's string and may carry `/`, `..` or quotes.
    await calendar.writeResource({ calendarId, uri: `${crypto.randomUUID()}.ics`, prepared, creditBytes: 0 });
    const [lead] = prepared.rows.filter((row) => !row.parentEventId);
    return seriesOf(calendar, requireEvent(calendar, lead.id));
}

// The Home organizes what has guests, and they hear of it as new.
function announceNew(calendar: Calendar, calendarId: string, added: Series, user?: User): CalendarEvent {
    calendar.announce(SSEventType.CALENDAR_EVENT_CREATED, calendarId);
    if (user && !added.master.invitation) tell(calendar, user, [{ before: null, after: added }]);
    return added.master;
}

export async function updateEvent(
    calendar: Calendar,
    calendarId: string,
    id: string,
    input: EventPatchRequest,
    user?: User,
    expectedEtag?: string,
): Promise<CalendarEvent> {
    const { scope, occurrence, ...fields } = input;
    const patch = await stamped(calendar, id, fields);
    const written = await calendar.writeLock.run(() =>
        writeSeries(calendar, calendarId, id, { scope, occurrence }, patch, user, expectedEtag),
    );
    if (written.changed) {
        calendar.announce(SSEventType.CALENDAR_EVENT_UPDATED, calendarId);
        tellAll(calendar, user, written);
    }
    return written.saved;
}

export async function deleteEvent(
    calendar: Calendar,
    calendarId: string,
    id: string,
    user?: User,
    expectedEtag?: string,
    at: SeriesScope = {},
): Promise<void> {
    // An event deleted already is gone, as a second delete of any row finds it.
    const written = await calendar.writeLock.run(async () =>
        eventById(calendar, id) ? writeSeries(calendar, calendarId, id, at, null, user, expectedEtag) : null,
    );
    if (written?.changed) tellDeleted(calendar, calendarId, [written], user);
}

// Re-home a series inside this Home: the fields typed beside the move are written first, as "all" writes them, then
// one transaction moves the rows, so they keep their identity and no window shows the event in both calendars.
export async function moveEvent(
    calendar: Calendar,
    calendarId: string,
    id: string,
    targetCalendarId: string,
    expectedEtag?: string,
    input: EventPatchRequest = {},
    user?: User,
): Promise<CalendarEvent> {
    const { occurrence, ...fields } = input;
    const patch = await stamped(calendar, id, fields);
    const moves = targetCalendarId !== calendarId;
    const written = await calendar.writeLock.run(async () => {
        const resource = movable(calendar, calendarId, id, expectedEtag);
        if (moves && !calendar.calendarRow(targetCalendarId)) throw new ApiError(404, 'Calendar not found');
        // The target holding this UID would throw on its UNIQUE index.
        if (moves && uidHolder(calendar, targetCalendarId, resource.uid)) {
            throw new ApiError(409, 'The target calendar already holds this event');
        }
        const written = await writeSeries(calendar, calendarId, id, { occurrence }, patch, user);
        if (!moves) return written;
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
        return written;
    });

    if (moves || written.changed) calendar.announce(SSEventType.CALENDAR_EVENT_UPDATED, calendarId);
    if (moves) calendar.announce(SSEventType.CALENDAR_EVENT_UPDATED, targetCalendarId);
    if (written.changed) tellAll(calendar, user, written);
    return requireEvent(calendar, id);
}

// A series moved to another owner's calendar: a copy under a new UID and ids that the target Home stores, then the
// delete here. The Homes are locked one after the other, never both at once, so two opposite moves can't deadlock.
export async function moveToOwner(
    calendar: Calendar,
    calendarId: string,
    id: string,
    target: { ownerId: string; calendarId: string },
    input: EventPatchRequest,
    user: User,
    expectedEtag?: string,
): Promise<CalendarEvent> {
    const { occurrence, ...fields } = input;
    const patch = await stamped(calendar, id, fields);
    const caller = callerOf(user, await getMemberships(user.id));
    const key = occurrence === undefined ? null : parseRecurrenceKey(occurrence);
    if (occurrence !== undefined && !key) throw new ApiError(400, 'Invalid occurrence date');
    const ics = await calendar.writeLock.run(async () => {
        const resource = movable(calendar, calendarId, id, expectedEtag);
        const series = seriesOf(calendar, requireEvent(calendar, id));
        const file = storedComponent(calendar, resource);
        const { invitation } = series.master;
        const own = invitation ? guestPatch(patch) : patch;
        if (Object.keys(own).length) {
            const { edits } = editSeries(file, series, 'all', key, own, writeContext(true));
            if (edits) applyEdits(file, edits);
        }
        // The Home that stores the copy organizes it, and someone else's invitation goes without its guests.
        const dropped = ['organizer', EIGEN.organizerEvent, EIGEN.organizerUser, ...(invitation ? ['attendee'] : [])];
        // One move of one version copies under one UID, so sent twice or retried the target stores it once.
        return serializeResource(copyResource(file, Bun.randomUUIDv5(resource.etag, resource.id), dropped));
    });
    // Asking opens a Home, which would make one for an owner without, and a refusal says the same whatever is there.
    const { type } = parseOwnerId(target.ownerId);
    const reachable = (type === 'user' || type === 'team') && homeFolderExists(target.ownerId);
    const ask = { calendarId: target.calendarId, ics, mover: user, caller };
    const moved = reachable ? await askHome(target.ownerId, 'calendar:moved-in', ask) : null;
    if (!moved) throw new ApiError(403, 'No write access to the target calendar');
    const deleted = await calendar.writeLock.run(async () => {
        const resource = resourceOf(calendar, id);
        // The copy is stored, so the move is decided and a change since the read goes with the source. A source
        // that left this calendar meanwhile is left alone, and the copy stays.
        if (resource?.calendarId !== calendarId) throw new ApiError(412, 'Event was changed elsewhere');
        const written: Written[] = [];
        for (const lead of leadsOf(calendar, resource.id))
            written.push(await writeSeries(calendar, calendarId, lead.id, {}, null, user));
        return written;
    });
    tellDeleted(calendar, calendarId, deleted, user);
    return moved;
}

// Caller holds the write lock: the stored file of a series a move may take, judged against the etag the client loaded.
function movable(calendar: Calendar, calendarId: string, id: string, expectedEtag?: string): StoredResource {
    const existing = eventById(calendar, id);
    if (!existing || existing.calendarId !== calendarId) throw new ApiError(404, 'Event not found');
    if (existing.parentEventId) throw new ApiError(400, 'Cannot move a single recurrence occurrence');
    const resource = resourceOf(calendar, id);
    if (!resource) throw new ApiError(404, 'Event not found');
    assertEtag(resource, expectedEtag);
    return resource;
}

// Every address the stored series lists, on any of its dates, keeps the person stamp it carries there. Looked up
// before the lock, so no other write waits on the users database.
async function stamped(calendar: Calendar, id: string, { data, ...fields }: EventPatchRequest): Promise<EventPatch> {
    if (data === undefined) return fields;
    const resource = resourceOf(calendar, id);
    return { ...fields, data: await stampPeople(data, userStampsOf(resource && storedComponent(calendar, resource))) };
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
    const [row] = calendar.joinedEvents(eq(schema.events.id, id));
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

// `revision` is what a message states for the item an edit names; a local write states none.
export function writeContext(actorIsOrganizer: boolean, revision?: Revision): WriteContext {
    return { now: new Date(), actorIsOrganizer, sequence: revision?.sequence, dtstamp: revision?.dtstamp };
}

// What a scoped write did: the series before it and after it, a split's new series, and the event it answers with.
// `recurrenceId` is the deleted date's as its own VEVENT stated it, for a guest's decline.
type Written = {
    changed: boolean;
    saved: CalendarEvent;
    before: Series;
    after: Series;
    born: Series | null;
    scope: RecurrenceScope;
    key: string;
    recurrenceId: RecurrenceId | null;
};

// Caller holds the write lock, so the series judged and the etag checked are the ones the write replaces. `patch` null
// deletes. On an invitation the guest changes only what guestPatch keeps, and a copy goes whole with its last date.
export async function writeSeries(
    calendar: Calendar,
    calendarId: string,
    id: string,
    at: SeriesScope,
    patch: EventPatch | null,
    user?: User,
    expectedEtag?: string,
): Promise<Written> {
    const target = eventById(calendar, id);
    // 404 (not 403) on calendar mismatch so a share on one calendar can't oracle event ids in another.
    if (!target || target.calendarId !== calendarId) throw new ApiError(404, 'Event not found');
    // A write names a date by its series and its key, never by the date's own row.
    if (target.parentEventId) throw new ApiError(400, 'Name the series of this date');
    const occurrence = target.recurrenceDate ?? at.occurrence;
    const key = occurrence === undefined ? null : parseRecurrenceKey(occurrence);
    if (occurrence !== undefined && !key) throw new ApiError(400, 'Invalid occurrence date');
    const resource = resourceOf(calendar, id);
    if (!resource) throw new ApiError(404, 'Event not found');
    assertEtag(resource, expectedEtag);

    const before = seriesOf(calendar, target);
    const organizer = !before.master.invitation;
    const component = storedComponent(calendar, resource);
    const ctx = writeContext(organizer);
    const own = organizer || !patch ? patch : guestPatch(patch);
    const edit = editSeries(component, before, at.scope ?? 'all', key, own, ctx);
    const recurrenceId = storedRecurrenceIds(component).get(edit.key) ?? null;
    const written = { ...edit, before, recurrenceId, born: null };
    if (!organizer && edit.split) throw new ApiError(400, 'Only the organizer splits a series');
    // A save that names no field writes nothing, though its empty edit would still make a date its own or split.
    if (own && !Object.keys(own).length) return { ...written, changed: false, saved: target, after: before };

    const split = edit.split;
    if (edit.edits) applyEdits(component, edit.edits);
    if (!organizer && edit.scope === 'this-and-following') cutGuestCopy(component, edit.key);
    if (split) applyEdits(split.file, split.edits);
    if (organizer) {
        const named = organizerOf(calendar.home, user);
        for (const file of split ? [component, split.file] : [component]) keepOrganizers(file, named, ctx);
    }
    // A date or series that went is cancelled for its guests, at a revision the purge leaves no file to hold.
    const { sequence } = revisionAfter(ctx, raisedSequence(storedRevisions(component)), before.master);
    const gone = { ...before.master, status: 'cancelled' as const, sequence, updatedAt: ctx.now };
    if (!edit.edits || !component.getFirstSubcomponent('vevent')) {
        await calendar.purgeResource(resource);
        return { ...written, changed: true, saved: gone, after: { ...before, master: gone } };
    }
    const prepared = prepareResource(calendarId, component, resource.id);
    const born = split && prepareResource(calendarId, split.file, null);
    const changed = !!born || prepared.etag !== resource.etag;
    if (changed) {
        const rewrite = { calendarId, uri: resource.uri, prepared, creditBytes: resource.size };
        const added = born ? [{ calendarId, uri: `${crypto.randomUUID()}.ics`, prepared: born, creditBytes: 0 }] : [];
        await calendar.writeResource(rewrite, ...added);
    }
    // A copy of single dates loses its dates one at a time.
    const kept = eventById(calendar, before.master.id);
    const after = kept ? seriesOf(calendar, kept) : { ...before, master: gone };
    const bornMaster = born?.rows.find((row) => !row.recurrenceDate);
    const bornSeries = bornMaster ? seriesOf(calendar, requireEvent(calendar, bornMaster.id)) : null;
    const date = edit.scope === 'this' ? after.dates.find((d) => d.recurrenceDate === edit.key) : undefined;
    const saved = bornSeries?.master ?? date ?? after.master;
    return { ...written, changed, saved, after, born: bornSeries };
}

// What a guest may change on an invitation: their own reminders, color, visibility and availability.
function guestPatch({ visibility, availability, data }: EventPatch): EventPatch {
    const { reminders, color } = data ?? {};
    return {
        ...(visibility && { visibility }),
        ...(availability && { availability }),
        ...((reminders || color !== undefined) && {
            data: { ...(reminders && { reminders }), ...(color !== undefined && { color }) },
        }),
    };
}

// Once a delete commits, its guests hear it. An invitation is the Home owner's whoever deletes it, so its organizer
// hears the owner decline what went of what listed them: one date, or the series.
function tellDeleted(calendar: Calendar, calendarId: string, deleted: readonly Written[], user?: User): void {
    const owner = calendar.home.user;
    const me = calendarPersonOf(owner);
    for (const written of deleted) {
        const { before, scope, key, recurrenceId } = written;
        if (user && before.master.invitation) {
            const date = scope === 'this' ? dateOf(before, key) : null;
            const held = date ? [date] : [before.master, ...before.dates];
            if (held.some((e) => e.status !== 'cancelled' && e.data?.attendees?.some((a) => isAttendee(a, me)))) {
                answerOrganizer(calendar, { ...(date ?? before.master), recurrenceId }, owner, 'declined', null);
            }
        }
        tellAll(calendar, user, written);
    }
    calendar.announce(SSEventType.CALENDAR_EVENT_DELETED, calendarId);
}

// Once the organizer's write commits, its guests hear it, and a split's new series invites them as new. That one goes
// first: it takes a guest's marks from their copy of the old series, which the old one's own message may remove.
function tellAll(calendar: Calendar, user: User | undefined, { before, after, born }: Written): void {
    if (!user || before.master.invitation) return;
    const split = born ? [{ before: null, after: born, splitFrom: before.master.id }] : [];
    tell(calendar, user, [...split, { before, after }]);
}

// A Home delivery from its start, so a shutdown also waits for the lookups before its first push, and for the mails.
function tell(calendar: Calendar, user: User, changes: readonly SeriesChange[]): void {
    trackDelivery(tellGuests(calendar, user, changes)).catch(console.error);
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

// The top-level events of one file: its series, or each date of a copy that holds single dates only.
function leadsOf(calendar: Calendar, resourceId: string): { id: string }[] {
    return calendar.db
        .select({ id: schema.events.id })
        .from(schema.events)
        .where(and(eq(schema.events.resourceId, resourceId), isNull(schema.events.parentEventId)))
        .all();
}

function uidHolder(calendar: Calendar, calendarId: string, uid: string): { id: string } | undefined {
    return calendar.db
        .select({ id: schema.resources.id })
        .from(schema.resources)
        .where(and(eq(schema.resources.calendarId, calendarId), eq(schema.resources.uid, uid)))
        .get();
}
