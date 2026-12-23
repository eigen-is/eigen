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
    buildResource,
    copyResource,
    cutGuestCopy,
    keepOrganizers,
    parseResource,
    raisedSequence,
    revisionAfter,
    serializeResource,
    setCallId,
    storedRecurrenceIds,
    storedRevisions,
    userStampsOf,
} from '../ical';
import type { Revision, WriteContext } from '../ical/ical-component';
import type { RecurrenceId } from '../ical/ical-parse';
import { EIGEN, uidOf } from '../ical/ical-parse';
import { parseRecurrenceKey } from '../ical/wall-clock';
import type { User } from '../user';
import { getMemberships } from '../user';
import { calendarPersonOf } from '../user/references';
import type { Calendar } from './calendar';
import * as davStore from './dav-store';
import { applyWithCall, fileCalls, keptCall, planCall, retypeCall, textWithCall, withCall } from './event-call';
import { eventForResource, stampPeople, validateEventInput } from './event-input';
import type { MovedIn } from './home-calls';
import { answerOrganizer, organizerOf, tellGuests } from './invite-propagation';
import { prepareResource, resourceBytes } from './resource-store';
import * as schema from './schema';
import { dateOf, seriesOf } from './series';
import type { SeriesEdit } from './series-edit';
import { editSeries } from './series-edit';
import { checkPermission } from './shares';
import type { CreateEventRequest, EventPatchRequest, Series, SeriesPatch } from './types';

// Where an edit writes and what it credits against the quota; the bytes are the one column no caller needs by default.
const STORED_RESOURCE = {
    id: schema.resources.id,
    calendarId: schema.resources.calendarId,
    uri: schema.resources.uri,
    uid: schema.resources.uid,
    etag: schema.resources.etag,
    callId: schema.resources.callId,
    size: resourceBytes,
};
export type StoredResource = Pick<
    typeof schema.resources.$inferSelect,
    'id' | 'calendarId' | 'uri' | 'uid' | 'etag' | 'callId'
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
    const { call, ...fields } = input;
    const args = { ...fields, data: await stampPeople(input.data, new Map()) };
    validateEventInput(args);
    const uid = args.uid || crypto.randomUUID();
    const event = eventForResource({ id: crypto.randomUUID(), calendarId, uid, input: args, now: new Date() });
    const added = await calendar.writeLock.run(async () => {
        const plan = await planCall(calendar, null, call, false);
        const id = await withCall(calendar, plan, event.title, user, (callId) => {
            const texts = callId ? textWithCall(calendar, event, { does: 'add', callId }) : {};
            const resource = buildResource([{ ...event, ...texts }]);
            setCallId(resource, callId);
            return storeNew(calendar, calendarId, resource, user);
        });
        return seriesOf(calendar, requireEvent(calendar, id));
    });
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
        if (!held) {
            const id = await storeNew(calendar, calendarId, resource, mover);
            return { added: seriesOf(calendar, requireEvent(calendar, id)) };
        }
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

// Caller holds the write lock, so the checks that decide which resource is written run inside it. It answers the id of
// the event, or of its series.
async function storeNew(calendar: Calendar, calendarId: string, file: ICAL.Component, user?: User): Promise<string> {
    // A resource under a calendar nobody owns any more would dangle on its foreign key.
    if (!calendar.calendarRow(calendarId)) throw new ApiError(404, 'Calendar not found');
    keepOrganizers(file, organizerOf(calendar.home, user), writeContext(true));
    const prepared = prepareResource(calendarId, file, null);
    if (uidHolder(calendar, calendarId, prepared.uid)) throw new ApiError(409, 'An event with this UID already exists');
    // Eigen mints every name it writes: a UID is its author's string and may carry `/`, `..` or quotes.
    await calendar.writeResource({ calendarId, uri: `${crypto.randomUUID()}.ics`, prepared, creditBytes: 0 });
    return prepared.rows.filter((row) => !row.parentEventId)[0].id;
}

// The Home organizes what has guests, and they hear of it as new.
function announceNew(calendar: Calendar, calendarId: string, added: Series, user?: User): CalendarEvent {
    calendar.announce(SSEventType.CALENDAR_EVENT_CREATED, calendarId);
    if (user && !added.master.invitation) tell(calendar, user, null, added);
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
    if (written.changed || written.retyped) calendar.announce(SSEventType.CALENDAR_EVENT_UPDATED, calendarId);
    if (written.changed) tellAll(calendar, user, written);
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

    if (moves || written.changed || written.retyped) {
        calendar.announce(SSEventType.CALENDAR_EVENT_UPDATED, calendarId);
    }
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
    const { occurrence, call, ...fields } = input;
    // The Meeting stays in this Home, and the target's Home would have to make one.
    if (call !== undefined) throw new ApiError(400, 'A move to another owner takes no call along');
    const patch = await stamped(calendar, id, fields);
    const caller = callerOf(user, await getMemberships(user.id));
    const key = occurrence === undefined ? null : parseRecurrenceKey(occurrence);
    if (occurrence !== undefined && !key) throw new ApiError(400, 'Invalid occurrence date');
    const ics = await calendar.writeLock.run(async () => {
        const resource = movable(calendar, calendarId, id, expectedEtag);
        const series = seriesOf(calendar, requireEvent(calendar, id));
        const file = storedComponent(calendar, resource);
        const { invitation } = series.master;
        if (Object.keys(patch).length && !invitation) {
            const ctx = writeContext(true);
            const { edits } = editSeries(file, series, 'all', key, patch, ctx);
            // The copy keeps the link of the call it came from.
            const live = resource.callId ? await calendar.home.calls.getMeeting(resource.callId) : null;
            if (edits) applyWithCall(calendar, file, edits, series, keptCall(live), ctx);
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
async function stamped(calendar: Calendar, id: string, { data, ...fields }: EventPatchRequest): Promise<SeriesPatch> {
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

// `revision` is what a message states for the item an edit names; a local write states none.
export function writeContext(actorIsOrganizer: boolean, revision?: Revision): WriteContext {
    return { now: new Date(), actorIsOrganizer, sequence: revision?.sequence, dtstamp: revision?.dtstamp };
}

// What a scoped write did: the series before it and after it, a split's new series, and the event it answers with.
// `retyped` says that its call has another type, which the event's file doesn't hold.
// `recurrenceId` is the deleted date's as its own VEVENT stated it, for a guest's decline.
type Written = {
    changed: boolean;
    retyped: boolean;
    saved: CalendarEvent;
    before: Series;
    after: Series;
    born: Series | null;
    scope: RecurrenceScope;
    key: string;
    recurrenceId: RecurrenceId | null;
};

// Caller holds the write lock, so the series judged and the etag checked are the ones the write replaces. `changes`
// null deletes. On an invitation the guest sets reminders and color alone, and a copy goes whole with its last date.
export async function writeSeries(
    calendar: Calendar,
    calendarId: string,
    id: string,
    at: SeriesScope,
    changes: SeriesPatch | null,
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
    const { call, ...fields } = changes ?? {};
    const patch = changes && fields;
    const { reminders, color } = fields.data ?? {};
    const own =
        organizer || !patch
            ? patch
            : { data: { ...(reminders && { reminders }), ...(color !== undefined && { color }) } };
    const edit = editSeries(component, before, at.scope ?? 'all', key, own, ctx);
    const split = !!edit.split;
    const recurrenceId = storedRecurrenceIds(component).get(edit.key) ?? null;
    if (call !== undefined && !organizer) throw new ApiError(400, 'Only the organizer changes the call');
    if (call !== undefined && edit.scope === 'this') throw new ApiError(400, 'A repeating event has one call');
    const plan = await planCall(calendar, organizer && patch ? resource.callId : null, call, split);
    const written = { ...edit, before, recurrenceId, born: null };
    // A save that names no field writes nothing, though its empty edit would still make a date its own or split.
    if (patch && !Object.keys(patch).length && !(call && plan.makes) && !plan.removes) {
        const retyped = await retypeCall(calendar, plan);
        return { ...written, changed: false, retyped, saved: target, after: before };
    }
    if (!organizer && split) throw new ApiError(400, 'Only the organizer splits a series');

    const { changed, bornId } = await withCall(calendar, plan, patch?.title ?? before.master.title, user, (made) =>
        storeEdit(calendar, resource, component, edit, before, fileCalls(plan, made), ctx, user),
    );
    const retyped = await retypeCall(calendar, plan);

    // A date or series that went is cancelled for its guests, at a revision the purge leaves no file to hold.
    const { sequence } = revisionAfter(ctx, raisedSequence(storedRevisions(component)), before.master);
    const gone = { ...before.master, status: 'cancelled' as const, sequence, updatedAt: ctx.now };
    // A copy of single dates loses its dates one at a time.
    const left = eventById(calendar, before.master.id);
    const after = left ? seriesOf(calendar, left) : { ...before, master: gone };
    const born = bornId ? seriesOf(calendar, requireEvent(calendar, bornId)) : null;
    const date = edit.scope === 'this' ? after.dates.find((d) => d.recurrenceDate === edit.key) : undefined;
    return { ...written, changed, retyped, saved: born?.master ?? date ?? after.master, after, born };
}

// Makes the edit in the stored file, and in that of a split's later half, and stores them or purges the one that is
// left empty.
async function storeEdit(
    calendar: Calendar,
    resource: StoredResource,
    component: ICAL.Component,
    edit: SeriesEdit,
    before: Series,
    calls: ReturnType<typeof fileCalls>,
    ctx: WriteContext,
    user?: User,
): Promise<{ changed: boolean; bornId?: string }> {
    const { edits, split } = edit;
    if (edits) applyWithCall(calendar, component, edits, before, calls.series, ctx);
    if (split) applyWithCall(calendar, split.file, split.edits, before, calls.later, ctx);
    if (ctx.actorIsOrganizer) {
        const named = organizerOf(calendar.home, user);
        for (const file of split ? [component, split.file] : [component]) keepOrganizers(file, named, ctx);
    } else if (edit.scope === 'this-and-following') {
        cutGuestCopy(component, edit.key);
    }
    if (!edits || !component.getFirstSubcomponent('vevent')) {
        await calendar.purgeResource(resource);
        return { changed: true };
    }
    const { calendarId, uri, size } = resource;
    const prepared = prepareResource(calendarId, component, resource.id);
    const born = split && prepareResource(calendarId, split.file, null);
    if (!born && prepared.etag === resource.etag) return { changed: false };
    const added = born ? [{ calendarId, uri: `${crypto.randomUUID()}.ics`, prepared: born, creditBytes: 0 }] : [];
    await calendar.writeResource({ calendarId, uri, prepared, creditBytes: size }, ...added);
    return { changed: true, bornId: born?.rows.find((row) => !row.recurrenceDate)?.id };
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
                answerOrganizer({ ...(date ?? before.master), recurrenceId }, owner, 'declined');
            }
        }
        tellAll(calendar, user, written);
    }
    calendar.announce(SSEventType.CALENDAR_EVENT_DELETED, calendarId);
}

// Once the organizer's write commits, its guests hear it, and a split's new series invites them as new.
function tellAll(calendar: Calendar, user: User | undefined, { before, after, born }: Written): void {
    if (!user || before.master.invitation) return;
    tell(calendar, user, before, after);
    if (born) tell(calendar, user, null, born);
}

// A Home delivery from its start, so a shutdown also waits for the lookups before its first push.
function tell(calendar: Calendar, user: User, before: Series | null, after: Series): void {
    trackDelivery(tellGuests(calendar.home, user, before, after)).catch(console.error);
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
