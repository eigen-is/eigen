// Whole-file calendar transfer in the iCalendar format. Export joins the stored events of one
// calendar into a single .ics file. Import splits a file into series and saves each one the way a
// device sync would, so the same rules and limits apply. Routes for "import" and "export" call it.

import { ICS_MAX_BYTES } from '@workspace/lib/constants/calendar';
import type { CalendarShare } from '@workspace/lib/types/calendar';
import { SSEventType } from '@workspace/lib/types/sse';
import type { ImportCountsResult } from '@workspace/lib/types/transfer';
import { cleanAddress } from '@workspace/lib/validation';
import { and, eq, inArray } from 'drizzle-orm';
import type ICAL from 'ical.js';
import {
    ApiError,
    countVEvents,
    decodeUtf8Strict,
    ICS_IMPORT_MAX_EVENTS,
    inChunks,
    insufficientStorage,
    NOT_A_CALENDAR_FILE,
    NOT_UTF8_FILE,
    payloadTooLarge,
} from '../core';
import { keepProperties, newVCalendar, PRODID, parseCalendarStream, serializeResource, spliceBlocks } from '../ical';
import { bareName, calAddress, uidOf } from '../ical/ical-parse';
import { referenceOfUser, stampForAddress } from '../user/references';
import type { Calendar } from './calendar';
import * as davStore from './dav-store';
import { seesWhole } from './event-visibility';
import * as schema from './schema';

// A VTIMEZONE is copied into every series that names it, so an upload well inside its own ceiling can ask for many
// times its size in stored bytes.
const ICS_IMPORT_MAX_WRITTEN_BYTES = 8 * ICS_MAX_BYTES;

const SERIES_PER_CHUNK = 25;

// One resource per series, so a crash mid-import is retryable: the series already written are skipped by UID.
export async function importEvents(
    calendar: Calendar,
    calendarId: string,
    bytes: Uint8Array,
): Promise<ImportCountsResult> {
    if (!calendar.calendarRow(calendarId)) throw new ApiError(404, 'Calendar not found');

    // iCalendar is UTF-8, so another encoding is its own answer rather than "not a calendar".
    const text = decodeUtf8Strict(bytes);
    if (text === null) throw new ApiError(400, NOT_UTF8_FILE);

    if (countVEvents(text) > ICS_IMPORT_MAX_EVENTS) throw new ApiError(413, 'Too many events');

    let roots: ICAL.Component[];
    try {
        roots = parseCalendarStream(text);
    } catch {
        throw new ApiError(400, NOT_A_CALENDAR_FILE);
    }

    // Grouped by UID first: a file may spell a master in one VCALENDAR object and its overrides in the next. A TZID
    // names the zone its own object defines, so each series takes its zones from the objects its VEVENTs came in.
    const series = new Map<
        string,
        { master: ICAL.Component | null; overrides: ICAL.Component[]; zones: Map<string, ICAL.Component> }
    >();
    let vevents = 0;
    for (const root of roots) {
        const defined = new Map<string, ICAL.Component>();
        for (const vtimezone of root.getAllSubcomponents('vtimezone')) {
            const tzid = String(vtimezone.getFirstPropertyValue('tzid') ?? '');
            if (tzid && !defined.has(tzid)) defined.set(tzid, vtimezone);
        }
        const rootEvents = root.getAllSubcomponents('vevent');
        // Detached all at once, because adding a component to a new parent removes it from the old one per item.
        root.removeAllSubcomponents();
        for (const vevent of rootEvents) {
            vevents++;
            if (!uidOf(vevent)) vevent.updatePropertyWithValue('uid', crypto.randomUUID());
            const uid = uidOf(vevent);
            const group = series.get(uid) ?? { master: null, overrides: [], zones: new Map<string, ICAL.Component>() };
            series.set(uid, group);
            // A second master of one UID is a malformed series, which the put seam refuses as one.
            if (group.master || vevent.getFirstProperty('recurrence-id')) group.overrides.push(vevent);
            else group.master = vevent;
            referencedZones(vevent, defined, group.zones);
        }
    }

    // Every VEVENT is a row: one master with 37 000 RECURRENCE-IDs is the write volume of 37 000 masters.
    if (vevents > ICS_IMPORT_MAX_EVENTS) throw new ApiError(413, 'Too many events');

    const actor = referenceOfUser(calendar.home.user);
    const result: ImportCountsResult = { imported: 0, skipped: 0, failed: 0 };
    const held = new Set(
        calendar.db
            .select({ uid: schema.resources.uid })
            .from(schema.resources)
            .all()
            .map((row) => row.uid),
    );
    let written = 0;
    // The store announces nothing, so the file is one event, sent even when a refusal stops it partway.
    try {
        for await (const chunk of inChunks([...series], SERIES_PER_CHUNK)) {
            for (const [uid, group] of chunk) {
                // Overrides with no master have nothing to attach to, and the file goes on without their series.
                if (!group.master) {
                    result.failed++;
                    continue;
                }
                // Before it costs a serialize and a parse, so a retry of a file that landed partway finishes it.
                if (held.has(uid)) {
                    result.skipped++;
                    continue;
                }
                const organizer = dropScheduling(group.master);
                for (const override of group.overrides) dropScheduling(override);
                // Looked up once, at the import, as an address a write adds is.
                const ref = organizer ? ((await stampForAddress(organizer)) ?? undefined) : undefined;

                const resource = newVCalendar();
                for (const vtimezone of group.zones.values()) resource.addSubcomponent(vtimezone);
                resource.addSubcomponent(group.master);
                for (const override of group.overrides) resource.addSubcomponent(override);

                // A fresh name every time: a UID is not a safe uri, and If-None-Match: * turns a UID the Home already
                // holds into a skippable conflict.
                const body = serializeResource(resource);
                // Counted before the put, since a series the store refuses has cost its parse all the same.
                written += Buffer.byteLength(body);
                if (written > ICS_IMPORT_MAX_WRITTEN_BYTES) throw payloadTooLarge();
                const put = await davStore.putResource(calendar, calendarId, `${crypto.randomUUID()}.ics`, body, {
                    ifMatch: null,
                    ifNoneMatch: '*',
                    actor,
                    import: { organizer: organizer ? { address: organizer, ref } : null },
                });
                if (put.ok) {
                    result.imported++;
                } else if (put.error === 'uid-conflict') {
                    result.skipped++;
                } else if (put.error === 'quota') {
                    throw insufficientStorage();
                } else {
                    result.failed++;
                }
            }
        }
    } finally {
        if (result.imported > 0) calendar.announce(SSEventType.CALENDAR_EVENTS_CHANGED, calendarId);
    }
    return result;
}

// The organizer stays behind as one inert line for the inbound-REQUEST rule; a VALARM's own ATTENDEE is its
// recipient, not a guest.
function dropScheduling(vevent: ICAL.Component): string | null {
    takeProperties(vevent, 'attendee');
    const organizer = takeProperties(vevent, 'organizer')[0];
    if (!organizer) return null;
    const address = cleanAddress(calAddress(organizer.getFirstValue()));
    return address.includes('@') ? address : null;
}

// Matched on the bare name: a group prefix ("A.ATTENDEE") names the same property.
function takeProperties(vevent: ICAL.Component, name: string): ICAL.Property[] {
    const found = vevent.getAllProperties().filter((prop) => bareName(prop.name) === name);
    keepProperties(vevent, (prop) => bareName(prop.name) !== name);
    return found;
}

// A zone can hang on any property and inside a subcomponent — a VALARM's absolute TRIGGER names one too.
function referencedZones(
    component: ICAL.Component,
    defined: ReadonlyMap<string, ICAL.Component>,
    into: Map<string, ICAL.Component>,
): void {
    for (const prop of component.getAllProperties()) {
        const raw = prop.getParameter('tzid');
        const tzid = String((Array.isArray(raw) ? raw[0] : raw) ?? '');
        const zone = defined.get(tzid);
        if (zone && !into.has(tzid)) into.set(tzid, zone);
    }
    for (const sub of component.getAllSubcomponents()) referencedZones(sub, defined, into);
}

// --- Export ---

// One VCALENDAR, never a concatenation of objects: many readers take only the first object of a stream. A file travels
// whole, so one with a private event the caller may not see is left out, and asked for by id it is a missing event.
export async function exportEvents(
    calendar: Calendar,
    calendarId: string,
    permission: CalendarShare['permission'],
    ids?: string[],
): Promise<string> {
    if (!calendar.calendarRow(calendarId)) throw new ApiError(404, 'Calendar not found');

    const uris = exportedUris(calendar, calendarId, ids);
    const zones = new Map<string, string[]>();
    const events: string[][] = [];
    for (const uri of uris) {
        // Read one resource at a time: the whole calendar's bytes at once is the one query that would not scale.
        const row = calendar.db
            .select({ id: schema.resources.id, ics: schema.resources.ics })
            .from(schema.resources)
            .where(and(eq(schema.resources.calendarId, calendarId), eq(schema.resources.uri, uri)))
            .get();
        if (!row) continue;
        const hidden = calendar.db
            .select({ visibility: schema.events.visibility })
            .from(schema.events)
            .where(and(eq(schema.events.resourceId, row.id), eq(schema.events.visibility, 'private')))
            .get();
        if (!hidden || seesWhole(permission, hidden)) spliceBlocks(new TextDecoder().decode(row.ics), zones, events);
        else if (ids) throw new ApiError(404, 'Event not found');
    }

    return [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        `PRODID:${PRODID}`,
        ...[...zones.values()].flat(),
        ...events.flat(),
        'END:VCALENDAR',
        '',
    ].join('\r\n');
}

// Ordered by the earliest start among the rows asked for, so a reader meets the events in the order a calendar
// draws them.
function exportedUris(calendar: Calendar, calendarId: string, ids?: string[]): string[] {
    const rows = calendar.db
        .select({ id: schema.events.id, uri: schema.resources.uri, startTime: schema.events.startTime })
        .from(schema.events)
        .innerJoin(schema.resources, eq(schema.events.resourceId, schema.resources.id))
        .where(and(eq(schema.events.calendarId, calendarId), ids ? inArray(schema.events.id, ids) : undefined))
        .all();

    const starts = new Map<string, number>();
    const found = new Set<string>();
    for (const row of rows) {
        const start = row.startTime.getTime();
        starts.set(row.uri, Math.min(starts.get(row.uri) ?? start, start));
        found.add(row.id);
    }
    if (ids?.some((id) => !found.has(id))) throw new ApiError(404, 'Event not found');

    return [...starts.keys()].sort((a, b) => (starts.get(a) ?? 0) - (starts.get(b) ?? 0));
}
