// The calendar part of a Home: calendars and their events in one SQLite database. Each event is stored as the
// iCalendar file it came from, and every other column is read from that file. The class is the one door to that data
// for callers such as the REST routes, the CalDAV server and the invitation code. It also checks names and colors.

import { CALENDAR_NAME_MAX_LENGTH, DEFAULT_CALENDAR_COLOR, EVENT_MAX_BYTES } from '@workspace/lib/constants/calendar';
import { EIGEN_ACCENT_COLORS_SHUFFLED, isHexColor } from '@workspace/lib/constants/colors';
import type {
    Attendee,
    CalendarEvent,
    CalendarItem,
    CalendarPerson,
    CalendarShare,
    CalendarShareInput,
    EventInRange,
    SeriesScope,
    SharedCalendar,
    SharedWithMeCalendar,
} from '@workspace/lib/types/calendar';
import type { Caller } from '@workspace/lib/types/drive-access';
import type { Reference } from '@workspace/lib/types/owner';
import { parseReference } from '@workspace/lib/types/owner';
import { SSEventType } from '@workspace/lib/types/sse';
import type { ImportCountsResult } from '@workspace/lib/types/transfer';
import { truncateText } from '@workspace/lib/validation';
import type { SQL } from 'drizzle-orm';
import { and, eq, getTableColumns, sql } from 'drizzle-orm';
import type { BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite';
import { Semaphore } from '../../utils/semaphore';
import { enforceHomeDataQuota } from '../config/enforcement';
import { PATHS } from '../config/paths';
import type {
    DeleteResourceResult,
    ManagedDatabase,
    PutResourceResult,
    ResourceBody,
    ResourcePreconditions,
} from '../core';
import { ApiError, newSyncGen, payloadTooLarge } from '../core';
import { loadedReaders } from '../drive/sse-events';
import type { Home } from '../home';
import { atHome } from '../home';
import { broadcastToHomes } from '../home/home-relay';
import type { Revision } from '../ical/ical-component';
import type { ParsedEvent } from '../ical/ical-parse';
import type { EventMarks } from '../ical/marks';
import { readMarks } from '../ical/marks';
import type { User } from '../user';
import type { PutResourceOptions, ResourceRow } from './dav-store';
import * as davStore from './dav-store';
import { CALENDAR_DB_CONFIG } from './db-config';
import * as events from './events';
import type { MovedIn } from './home-calls';
import * as invitations from './invitations';
import type { JoinedEvent } from './mappers';
import { dbCalendarToCalendarItem, toEvent } from './mappers';
import * as occurrences from './occurrences';
import type { CalendarCollection, PurgedResource, ResourceWrite, Tx } from './resource-store';
import { resourceBytes, sanitizeCalendarId } from './resource-store';
import * as schema from './schema';
import { propagateCalendarShare } from './share-propagation';
import * as shares from './shares';
import { buildCalendarEvent } from './sse-events';
import { exportEvents, importEvents } from './transfer';
import type { CreateEventRequest, EventPatchRequest, InvitationLink, OccurrenceRef } from './types';

export class Calendar {
    private managedDb!: ManagedDatabase<typeof schema>;
    public db!: BunSQLiteDatabase<typeof schema>;
    public home: Home;

    // For the async gaps between a write's check and its commit, such as the quota check, so a racing If-Match
    // PUT loses inside the lock.
    public writeLock = new Semaphore(1);

    // A running total, since a SUM per metered write makes an N-event device sync O(N²). Each delta is applied
    // after its commit, so a rollback moves nothing.
    private eventsBytes = 0;

    private meteredIngest = false;

    public constructor(home: Home) {
        this.home = home;
    }

    public async init(): Promise<void> {
        this.managedDb = await this.home.getLocalDatabase(CALENDAR_DB_CONFIG, PATHS.CALENDAR.DB);
        this.db = this.managedDb.db;

        // Seeded once here, then moved by delta at each commit and purge.
        this.eventsBytes = this.db
            .select({ total: sql<number>`COALESCE(SUM(${resourceBytes}), 0)` })
            .from(schema.resources)
            .all()[0].total;

        if (this.db.select({ id: schema.calendars.id }).from(schema.calendars).all().length === 0) {
            await this.createCalendar({
                // A team's name has no limit of its own, and one refused here would keep the whole home from opening.
                name: truncateText(this.home.user.name, CALENDAR_NAME_MAX_LENGTH) || 'Personal',
                color: EIGEN_ACCENT_COLORS_SHUFFLED[0].value,
                isDefault: true,
            });
        }

        // A home nobody registered stays unmetered: its quota lookup would boot a second Home over this very database.
        this.meteredIngest = atHome(this.home.user.id);
    }

    public async destruct(): Promise<void> {
        if (this.managedDb) {
            await this.managedDb.close();
        }
    }

    // Never locks: a quota check reaches it from inside the write lock.
    public async size(): Promise<number> {
        return this.eventsBytes;
    }

    // --- Seams for the calendar's own modules ---

    public calendarRow(id: string): typeof schema.calendars.$inferSelect | null {
        return this.db.select().from(schema.calendars).where(eq(schema.calendars.id, id)).get() ?? null;
    }

    public bumpCtag(tx: Tx, calendarId: string): number {
        return tx
            .update(schema.calendars)
            .set({ ctag: sql`${schema.calendars.ctag} + 1`, updatedAt: sql`unixepoch()` })
            .where(eq(schema.calendars.id, calendarId))
            .returning({ ctag: schema.calendars.ctag })
            .get().ctag;
    }

    public tombstone(tx: Tx, calendarId: string, uri: string, ctag: number): void {
        tx.insert(schema.resourceTombstones)
            .values({ calendarId, uri, deletedAtCtag: ctag })
            .onConflictDoUpdate({
                target: [schema.resourceTombstones.calendarId, schema.resourceTombstones.uri],
                set: { deletedAtCtag: ctag },
            })
            .run();
    }

    // Caller holds the write lock. Each write is credited the stored file it replaces, or a shrinking rewrite would be
    // refused on a quota its own bytes already hold. A split's two files commit together, or neither does.
    public async writeResource(...writes: ResourceWrite[]): Promise<void> {
        if (writes.some(({ prepared }) => prepared.bytes.byteLength > EVENT_MAX_BYTES)) throw payloadTooLarge();
        if (this.meteredIngest) {
            const added = writes.reduce((n, { prepared }) => n + prepared.bytes.byteLength, 0);
            const credit = writes.reduce((n, { creditBytes }) => n + creditBytes, 0);
            await enforceHomeDataQuota(this.home.user.id, added, credit);
        }
        // One transaction, so the ctag bumps, the blobs, the event rows and the tombstone clears settle together.
        this.eventsBytes += this.db.transaction((tx) => {
            let delta = 0;
            for (const { calendarId, uri, prepared } of writes) {
                const { id, bytes } = prepared;
                const previous = tx
                    .select({ size: resourceBytes })
                    .from(schema.resources)
                    .where(eq(schema.resources.id, id))
                    .get();
                const row = {
                    uri,
                    uid: prepared.uid,
                    ics: bytes,
                    etag: prepared.etag,
                    resourceCtag: this.bumpCtag(tx, calendarId),
                    hasUnindexedRecurrence: prepared.hasUnindexedRecurrence,
                };
                tx.insert(schema.resources)
                    .values({ id, calendarId, ...row })
                    .onConflictDoUpdate({ target: schema.resources.id, set: row })
                    .run();
                // The projected rows are replaced wholesale, so an event a rewrite no longer carries leaves no row.
                tx.delete(schema.events).where(eq(schema.events.resourceId, id)).run();
                for (const event of prepared.rows) tx.insert(schema.events).values(event).run();
                // A resource at this uri is alive, so one written over a deleted name drops its stale removal.
                tx.delete(schema.resourceTombstones)
                    .where(
                        and(
                            eq(schema.resourceTombstones.calendarId, calendarId),
                            eq(schema.resourceTombstones.uri, uri),
                        ),
                    )
                    .run();
                delta += bytes.byteLength - (previous?.size ?? 0);
            }
            return delta;
        });
    }

    // Callers hold the write lock and have already run their own guards (preconditions, the linked-copy rule).
    public async purgeResource(row: Pick<PurgedResource, 'id' | 'calendarId' | 'uri'>): Promise<void> {
        const removed = this.db.transaction((tx) => {
            const { size } = tx
                .select({ size: resourceBytes })
                .from(schema.resources)
                .where(eq(schema.resources.id, row.id))
                .all()[0];
            const ctag = this.bumpCtag(tx, row.calendarId);
            tx.delete(schema.resources).where(eq(schema.resources.id, row.id)).run();
            this.tombstone(tx, row.calendarId, row.uri, ctag);
            return size;
        });
        this.eventsBytes -= removed;
    }

    // --- Calendars ---

    public async getCalendars(): Promise<CalendarItem[]> {
        return this.db.select().from(schema.calendars).all().map(dbCalendarToCalendarItem);
    }

    public async getCalendarById(id: string): Promise<CalendarItem | null> {
        return this.calendarById(id);
    }

    // Synchronous for the paths that may not await, because a transaction commits at its first await.
    private calendarById(id: string): CalendarItem | null {
        const row = this.calendarRow(id);
        return row ? dbCalendarToCalendarItem(row) : null;
    }

    // The ctag and the generation a recreated calendar rotates make the sync token.
    public async getCollections(): Promise<CalendarCollection[]> {
        return this.db
            .select()
            .from(schema.calendars)
            .all()
            .map((row) => ({ ...dbCalendarToCalendarItem(row), syncGen: row.syncGen }));
    }

    public async getCollection(id: string): Promise<CalendarCollection | null> {
        const row = this.calendarRow(id);
        return row ? { ...dbCalendarToCalendarItem(row), syncGen: row.syncGen } : null;
    }

    public async createCalendar(input: {
        name: string;
        color?: string;
        id?: string;
        isDefault?: boolean;
    }): Promise<CalendarItem> {
        validateCalendarProps(input);
        const id = input.id ?? crypto.randomUUID();
        if (sanitizeCalendarId(id) !== id) throw new ApiError(400, 'Invalid calendar name');

        // Inside the lock, so two creates of one id cannot both read the name as free.
        const created = await this.writeLock.run(async () => {
            if (this.calendarRow(id)) throw new ApiError(409, 'Calendar already exists');

            const row = this.db
                .insert(schema.calendars)
                .values({
                    id,
                    name: input.name.trim(),
                    color: input.color ?? DEFAULT_CALENDAR_COLOR,
                    isDefault: input.isDefault ?? false,
                    ctag: 0,
                    // A calendar recreated at a deleted id must never reissue a generation a client has seen.
                    syncGen: newSyncGen(),
                    shares: null,
                })
                .returning()
                .get();
            return dbCalendarToCalendarItem(row);
        });

        this.announce(SSEventType.CALENDAR_CREATED);
        return created;
    }

    public async updateCalendar(
        id: string,
        input: {
            name?: string;
            color?: string;
            visible?: boolean;
            shares?: CalendarShareInput[] | null;
        },
    ): Promise<CalendarItem> {
        validateCalendarProps(input);
        const existing = this.calendarById(id);
        if (!existing) throw new ApiError(404, 'Calendar not found');
        const sent = input.shares && (await shares.acceptShares(input.shares, existing.shares ?? []));

        const updated = dbCalendarToCalendarItem(
            this.db
                .update(schema.calendars)
                .set({
                    name: input.name?.trim() ?? existing.name,
                    color: input.color ?? existing.color,
                    visible: input.visible ?? existing.visible,
                    shares: sent !== undefined ? sent : existing.shares,
                    updatedAt: sql`unixepoch()`,
                })
                .where(eq(schema.calendars.id, id))
                .returning()
                .get(),
        );

        // Each sharee's Home keeps the name in its own list.
        if (input.shares !== undefined || updated.name !== existing.name) {
            await propagateCalendarShare(this.home, updated, existing.shares);
        }

        this.announce(SSEventType.CALENDAR_UPDATED);
        return updated;
    }

    public async deleteCalendar(id: string): Promise<void> {
        const existing = this.calendarById(id);
        if (!existing) throw new ApiError(404, 'Calendar not found');
        if (existing.isDefault) throw new ApiError(400, 'Cannot delete default calendar');

        await this.writeLock.run(async () => {
            const removed = this.db.transaction((tx) => {
                const { total } = tx
                    .select({ total: sql<number>`COALESCE(SUM(${resourceBytes}), 0)` })
                    .from(schema.resources)
                    .where(eq(schema.resources.calendarId, id))
                    .all()[0];
                // The resources and their event rows go with the row, by cascade.
                tx.delete(schema.calendars).where(eq(schema.calendars.id, id)).run();
                // No cascade reaches these: a calendar recreated at this id would inherit the 404s.
                tx.delete(schema.resourceTombstones).where(eq(schema.resourceTombstones.calendarId, id)).run();
                return total;
            });
            this.eventsBytes -= removed;
        });

        // After the delete, as each reader's permission is read off the stored row, and outside the lock: two Homes
        // each deleting a calendar shared with the other would be a two-lock cycle.
        if (existing.shares?.length) {
            await propagateCalendarShare(this.home, { ...existing, shares: [] }, existing.shares);
        }

        this.announce(SSEventType.CALENDAR_DELETED);
    }

    // --- Resources ---

    public async listResources(calendarId: string): Promise<ResourceRow[]> {
        return davStore.listResources(this, calendarId);
    }

    public async getResourceMeta(calendarId: string, uri: string): Promise<ResourceRow | null> {
        return davStore.getResourceMeta(this, calendarId, uri);
    }

    public async getResourcesByUris(calendarId: string, uris: string[]): Promise<ResourceRow[]> {
        return davStore.getResourcesByUris(this, calendarId, uris);
    }

    public async getChangedResourcesSince(calendarId: string, sinceCtag: number): Promise<ResourceRow[]> {
        return davStore.getChangedResourcesSince(this, calendarId, sinceCtag);
    }

    public async getDeletedResourcesSince(calendarId: string, sinceCtag: number): Promise<{ uri: string }[]> {
        return davStore.getDeletedResourcesSince(this, calendarId, sinceCtag);
    }

    public async getResource(calendarId: string, uri: string): Promise<ResourceBody | null> {
        return davStore.getResource(this, calendarId, uri);
    }

    public async putResource(
        calendarId: string,
        uri: string,
        body: string,
        options: PutResourceOptions,
    ): Promise<PutResourceResult> {
        const result = await davStore.putResource(this, calendarId, uri, body, options);
        if (result.ok && !result.unchanged) {
            this.announce(
                result.created ? SSEventType.CALENDAR_EVENT_CREATED : SSEventType.CALENDAR_EVENT_UPDATED,
                calendarId,
            );
        }
        return result;
    }

    public async deleteResource(
        calendarId: string,
        uri: string,
        pre: Pick<ResourcePreconditions, 'ifMatch'>,
    ): Promise<DeleteResourceResult> {
        const result = await davStore.deleteResource(this, calendarId, uri, pre);
        if (result.ok) this.announce(SSEventType.CALENDAR_EVENT_DELETED, calendarId);
        return result;
    }

    public async getResourcesInRange(calendarId: string, from: Date, to: Date): Promise<ResourceRow[]> {
        return davStore.getResourcesInRange(this, calendarId, from, to);
    }

    // --- Events (reads) ---

    // An override's series comes with it, because the series decides whose event the override is and how it repeats. It
    // is read once, not joined to each override, because its guest list can be long and its overrides many. So is each
    // file, for the marks no column holds.
    public joinedEvents(where: SQL | undefined): JoinedEvent[] {
        const rows = this.db
            .select({
                events: getTableColumns(schema.events),
                resources: { uri: schema.resources.uri, etag: schema.resources.etag },
            })
            .from(schema.events)
            .innerJoin(schema.resources, eq(schema.events.resourceId, schema.resources.id))
            .where(where)
            .all();
        const series = new Map<string | null, JoinedEvent['series']>();
        for (const id of new Set(rows.flatMap((row) => row.events.parentEventId ?? []))) {
            const master = this.db
                .select({ rrule: schema.events.rrule, data: schema.events.data })
                .from(schema.events)
                .where(eq(schema.events.id, id))
                .get();
            series.set(id, master ?? null);
        }
        const resourceIds = [...new Set(rows.map((row) => row.events.resourceId))];
        const files = this.db
            .select({ id: schema.resources.id, ics: schema.resources.ics })
            .from(schema.resources)
            .where(sql`${schema.resources.id} IN (SELECT value FROM json_each(${JSON.stringify(resourceIds)}))`)
            .all();
        const marks = new Map<string, EventMarks>();
        for (const { id, ics } of files) marks.set(id, readMarks(new TextDecoder().decode(ics)));
        return rows.map((row) => ({
            ...row,
            private: marks.get(row.events.resourceId)?.isPrivate(row.events.id) ?? true,
            series: series.get(row.events.parentEventId) ?? null,
        }));
    }

    public toEvent(row: JoinedEvent): CalendarEvent {
        return toEvent(row, this.home.user.id);
    }

    public async getEventById(calendarId: string, id: string): Promise<CalendarEvent | null> {
        const [row] = this.joinedEvents(and(eq(schema.events.calendarId, calendarId), eq(schema.events.id, id)));
        return row ? this.toEvent(row) : null;
    }

    public async getEventsByUid(uid: string): Promise<CalendarEvent[]> {
        return this.joinedEvents(eq(schema.events.uid, uid)).map((row) => this.toEvent(row));
    }

    public async getEventsInRange(from: Date, to: Date, calendarId?: string): Promise<EventInRange[]> {
        return occurrences.getEventsInRange(this, from, to, calendarId);
    }

    // --- Announcements ---

    // A team's members hear it whatever the shares say, as only they may open its calendars. Without a calendarId it is
    // about the list of calendars, which a person's sharees get through propagateCalendarShare.
    public announce(type: Parameters<typeof buildCalendarEvent>[0], calendarId?: string): void {
        const ownerId = this.home.user.id;
        const event = buildCalendarEvent(type, ownerId);
        this.home.broadcast(event);
        const owner = parseReference(ownerId);
        const sharedWith = calendarId ? this.calendarById(calendarId)?.shares : null;
        loadedReaders(ownerId, owner?.kind === 'team' ? [owner.ref] : (sharedWith ?? []).map((share) => share.targetId))
            .then((readers) => broadcastToHomes(readers, event))
            .catch((error: unknown) => console.error(`calendar: telling the readers of ${ownerId} failed`, error));
    }

    // --- Events (writes) ---

    public async createEvent(calendarId: string, input: CreateEventRequest, user?: User): Promise<CalendarEvent> {
        return events.createEvent(this, calendarId, input, user);
    }

    public async updateEvent(
        calendarId: string,
        id: string,
        input: EventPatchRequest,
        user?: User,
        expectedEtag?: string,
    ): Promise<CalendarEvent> {
        return events.updateEvent(this, calendarId, id, input, user, expectedEtag);
    }

    public async deleteEvent(
        calendarId: string,
        id: string,
        user?: User,
        expectedEtag?: string,
        at?: SeriesScope,
    ): Promise<void> {
        return events.deleteEvent(this, calendarId, id, user, expectedEtag, at);
    }

    public async moveEvent(
        calendarId: string,
        id: string,
        targetCalendarId: string,
        expectedEtag?: string,
        input?: EventPatchRequest,
        user?: User,
    ): Promise<CalendarEvent> {
        return events.moveEvent(this, calendarId, id, targetCalendarId, expectedEtag, input, user);
    }

    public async moveToOwner(
        calendarId: string,
        id: string,
        target: { ownerId: string; calendarId: string },
        input: EventPatchRequest,
        user: User,
        expectedEtag?: string,
    ): Promise<CalendarEvent> {
        return events.moveToOwner(this, calendarId, id, target, input, user, expectedEtag);
    }

    // A series another owner's Home moves here, for this Home to organize, or null when its mover may not write here.
    public async storeMovedEvent(moved: MovedIn): Promise<CalendarEvent | null> {
        return events.storeMoved(this, moved);
    }

    // A whole `.ics` into one calendar of this Home, each series written through the store a device sync takes.
    public async importEvents(calendarId: string, bytes: Uint8Array): Promise<ImportCountsResult> {
        return importEvents(this, calendarId, bytes);
    }

    // One calendar, or the series `ids` name, as one `.ics`, without what `permission` doesn't let the caller see.
    public async exportEvents(
        calendarId: string,
        permission: CalendarShare['permission'],
        ids?: string[],
    ): Promise<string> {
        return exportEvents(this, calendarId, permission, ids);
    }

    // --- Shared calendars ---

    public async getSharedCalendars(): Promise<SharedCalendar[]> {
        return shares.getSharedCalendars(this);
    }

    public async updateSharedCalendar(
        id: string,
        input: { color?: string | null; visible?: boolean },
    ): Promise<SharedCalendar> {
        return shares.updateSharedCalendar(this, id, input);
    }

    public async deleteSharedCalendar(id: string): Promise<void> {
        shares.deleteSharedCalendar(this, id);
    }

    public async receiveShare(
        ownerUserId: string,
        calendarId: string,
        calendarName: string,
        permission: CalendarShare['permission'],
        actor?: Reference,
        actorName?: string,
    ): Promise<void> {
        shares.receiveShare(this, ownerUserId, calendarId, calendarName, permission, actor, actorName);
    }

    public async removeShare(
        ownerUserId: string,
        calendarId: string,
        actor?: Reference,
        actorName?: string,
    ): Promise<void> {
        shares.removeShare(this, ownerUserId, calendarId, actor, actorName);
    }

    public async ensureSharedEntry(
        ownerUserId: string,
        calendarId: string,
        calendarName: string,
        permission: CalendarShare['permission'],
    ): Promise<void> {
        shares.ensureSharedEntry(this, ownerUserId, calendarId, calendarName, permission);
    }

    public async removeSharedEntriesForOwner(ownerUserId: string): Promise<void> {
        shares.removeSharedEntriesForOwner(this, ownerUserId);
    }

    public async getSharedWith(caller: Caller): Promise<SharedWithMeCalendar[]> {
        return shares.getSharedWith(this, caller);
    }

    public async checkPermission(calendarId: string, caller: Caller): Promise<CalendarShare['permission'] | null> {
        return shares.checkPermission(this, calendarId, caller);
    }

    // --- Invitations ---

    public async receiveRequest(requested: readonly ParsedEvent[], link: InvitationLink): Promise<void> {
        return invitations.receiveRequest(this, requested, link);
    }

    public async cancelInvitationOccurrences(
        orgEventId: string,
        orgUserId: Reference,
        occurrences: readonly (OccurrenceRef & Revision)[],
    ): Promise<void> {
        return invitations.cancelInvitationOccurrences(this, orgEventId, orgUserId, occurrences);
    }

    public async removeInvitation(orgEventId: string, orgUserId: Reference, revision?: Revision): Promise<void> {
        return invitations.removeInvitation(this, orgEventId, orgUserId, revision);
    }

    public async receiveAttendeeStatus(
        eventId: string,
        who: CalendarPerson,
        status: Attendee['status'],
    ): Promise<void> {
        return invitations.receiveAttendeeStatus(this, eventId, who, status);
    }

    public async receiveRsvpForOccurrence(
        eventId: string,
        who: CalendarPerson,
        status: Attendee['status'],
        occurrence: OccurrenceRef,
    ): Promise<void> {
        return invitations.receiveRsvpForOccurrence(this, eventId, who, status, occurrence);
    }

    public async rsvp(eventId: string, user: User, input: Parameters<typeof invitations.rsvp>[3]): Promise<void> {
        return invitations.rsvp(this, eventId, user, input);
    }
}

// The one rule for what a calendar may be called and colored: REST, MKCALENDAR and PROPPATCH all land here.
function validateCalendarProps(props: { name?: string; color?: string }): void {
    if (props.name !== undefined && props.name.trim().length > CALENDAR_NAME_MAX_LENGTH) {
        throw new ApiError(400, `Calendar name is longer than ${CALENDAR_NAME_MAX_LENGTH} characters`);
    }
    // Apple writes the eight-digit form, so all three hex lengths are valid.
    if (props.color !== undefined && !isHexColor(props.color, [3, 6, 8])) {
        throw new ApiError(400, 'Calendar color must be a hex color');
    }
}
