// The schema of a home's calendar.db, as versioned migrations: the calendars, the iCalendar bytes of each event with
// the rows projected from them, and the calendars other owners share with this home. Calendar opens the file through
// the managed database, which runs the migrations it lacks.

import type { Database } from 'bun:sqlite';
import type { DatabaseConfig } from '../core/managed-database';
import { parseResource } from '../ical';
import type { EventMarks } from '../ical/ical-parse';
import { EIGEN, marksReader, readStamp } from '../ical/ical-parse';
import * as schema from './schema';

export const CALENDAR_DB_CONFIG: DatabaseConfig<typeof schema> = {
    name: 'calendar',
    currentVersion: 5,
    schema,
    // FULL: a calendar's bytes live here, so an acknowledged PUT must survive a power loss.
    synchronous: 'FULL',
    migrations: [
        {
            version: 1,
            up: (db) =>
                db.exec(`
                CREATE TABLE IF NOT EXISTS calendars (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    color TEXT NOT NULL,
                    isDefault INTEGER NOT NULL DEFAULT 0,
                    ctag INTEGER NOT NULL DEFAULT 0,
                    shares TEXT,
                    visible INTEGER NOT NULL DEFAULT 1,
                    createdAt INTEGER DEFAULT (unixepoch()),
                    updatedAt INTEGER DEFAULT (unixepoch())
                );

                CREATE TABLE IF NOT EXISTS shared_calendars (
                    id TEXT PRIMARY KEY,
                    ownerUserId TEXT NOT NULL,
                    calendarId TEXT NOT NULL,
                    calendarName TEXT NOT NULL,
                    calendarColor TEXT NOT NULL,
                    permission TEXT NOT NULL,
                    color TEXT,
                    visible INTEGER NOT NULL DEFAULT 1,
                    createdAt INTEGER DEFAULT (unixepoch()),
                    updatedAt INTEGER DEFAULT (unixepoch())
                );

                CREATE INDEX IF NOT EXISTS idx_shared_calendars_ownerUserId ON shared_calendars(ownerUserId);
            `),
        },
        {
            // Only `calendars` and `shared_calendars` of a v1 database carry rows no blob holds, so they are kept.
            // v1's event tables are dropped and the blob shape is written fresh.
            version: 2,
            up: (db) =>
                db.exec(`
                DROP TABLE IF EXISTS events;
                DROP TABLE IF EXISTS event_tombstones;

                CREATE TABLE calendars_v2 (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    color TEXT NOT NULL,
                    isDefault INTEGER NOT NULL DEFAULT 0,
                    visible INTEGER NOT NULL DEFAULT 1,
                    ctag INTEGER NOT NULL DEFAULT 0,
                    syncGen INTEGER NOT NULL DEFAULT 1,
                    shares TEXT,
                    createdAt INTEGER NOT NULL DEFAULT (unixepoch()),
                    updatedAt INTEGER NOT NULL DEFAULT (unixepoch())
                );
                -- The clock seeds the carried generation, so every token a client holds from before is refused.
                INSERT INTO calendars_v2 (id, name, color, isDefault, visible, ctag, syncGen, shares, createdAt, updatedAt)
                    SELECT id, name, color, isDefault, visible, ctag, unixepoch(), shares,
                           COALESCE(createdAt, unixepoch()), COALESCE(updatedAt, unixepoch())
                    FROM calendars;
                DROP TABLE calendars;
                ALTER TABLE calendars_v2 RENAME TO calendars;

                CREATE TABLE shared_calendars_v2 (
                    id TEXT PRIMARY KEY,
                    ownerUserId TEXT NOT NULL,
                    calendarId TEXT NOT NULL,
                    calendarName TEXT NOT NULL,
                    calendarColor TEXT NOT NULL,
                    permission TEXT NOT NULL,
                    color TEXT,
                    visible INTEGER NOT NULL DEFAULT 1,
                    createdAt INTEGER NOT NULL DEFAULT (unixepoch()),
                    updatedAt INTEGER NOT NULL DEFAULT (unixepoch())
                );
                INSERT INTO shared_calendars_v2
                    SELECT id, ownerUserId, calendarId, calendarName, calendarColor, permission, color, visible,
                           COALESCE(createdAt, unixepoch()), COALESCE(updatedAt, unixepoch())
                    FROM shared_calendars;
                DROP TABLE shared_calendars;
                ALTER TABLE shared_calendars_v2 RENAME TO shared_calendars;

                CREATE TABLE resources (
                    id TEXT PRIMARY KEY,
                    calendarId TEXT NOT NULL,
                    uri TEXT NOT NULL,
                    uid TEXT NOT NULL,
                    ics BLOB NOT NULL,
                    etag TEXT NOT NULL,
                    resourceCtag INTEGER NOT NULL,
                    hasUnindexedRecurrence INTEGER NOT NULL DEFAULT 0,
                    FOREIGN KEY (calendarId) REFERENCES calendars(id) ON DELETE CASCADE
                );

                CREATE TABLE events (
                    id TEXT PRIMARY KEY,
                    resourceId TEXT NOT NULL,
                    calendarId TEXT NOT NULL,
                    uid TEXT NOT NULL,
                    title TEXT NOT NULL,
                    description TEXT,
                    location TEXT,
                    startTime INTEGER NOT NULL,
                    endTime INTEGER NOT NULL,
                    allDay INTEGER NOT NULL DEFAULT 0,
                    rrule TEXT,
                    timezone TEXT,
                    parentEventId TEXT,
                    recurrenceDate TEXT,
                    status TEXT NOT NULL DEFAULT 'confirmed',
                    data TEXT,
                    organizerEventId TEXT,
                    organizerUserId TEXT,
                    sequence INTEGER NOT NULL DEFAULT 0,
                    createByUserId TEXT,
                    createdAt INTEGER NOT NULL DEFAULT (unixepoch()),
                    updatedAt INTEGER NOT NULL DEFAULT (unixepoch()),
                    FOREIGN KEY (resourceId) REFERENCES resources(id) ON DELETE CASCADE,
                    FOREIGN KEY (calendarId) REFERENCES calendars(id) ON DELETE CASCADE
                );

                CREATE TABLE resource_tombstones (
                    calendarId TEXT NOT NULL,
                    uri TEXT NOT NULL,
                    deletedAtCtag INTEGER NOT NULL,
                    PRIMARY KEY (calendarId, uri)
                );

                CREATE INDEX idx_shared_calendars_ownerUserId ON shared_calendars(ownerUserId);
                CREATE UNIQUE INDEX idx_resources_calendar_uri ON resources(calendarId, uri);
                CREATE UNIQUE INDEX idx_resources_calendar_uid ON resources(calendarId, uid);
                CREATE INDEX idx_resources_uid ON resources(uid);
                CREATE INDEX idx_resources_calendar_ctag ON resources(calendarId, resourceCtag);
                CREATE INDEX idx_events_calendar_start ON events(calendarId, startTime);
                CREATE INDEX idx_events_calendar_end ON events(calendarId, endTime);
                CREATE INDEX idx_events_parent ON events(parentEventId);
                CREATE INDEX idx_events_linked ON events(organizerEventId, organizerUserId);
                CREATE INDEX idx_events_resource ON events(resourceId);
                CREATE INDEX idx_events_uid_calendar ON events(calendarId, uid);
                CREATE INDEX idx_events_uid ON events(uid);
                CREATE INDEX idx_resource_tombstones_cal_ctag ON resource_tombstones(calendarId, deletedAtCtag);
            `),
        },
        {
            // Events and shares from before 0.5.0 name people by address, so every calendar is emptied and keeps its
            // name and color. The counters move, so a client's sync token is refused and its next sync starts over.
            version: 3,
            up: (db) =>
                db.exec(`
                DELETE FROM resources;
                DELETE FROM resource_tombstones;
                DELETE FROM shared_calendars;
                UPDATE calendars SET shares = NULL, ctag = ctag + 1, syncGen = MAX(syncGen + 1, unixepoch());
            `),
        },
        {
            // A range read asks for a calendar's series, which sit among all its events, so these get their own index.
            version: 4,
            up: (db) =>
                db.exec(`
                CREATE INDEX IF NOT EXISTS idx_events_calendar_series ON events(calendarId, startTime)
                    WHERE rrule IS NOT NULL AND parentEventId IS NULL;
            `),
        },
        {
            // Whether an event is private and whether it takes up time, which only its file told until now.
            version: 5,
            up: (db) => {
                db.exec(`
                ALTER TABLE events ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public';
                ALTER TABLE events ADD COLUMN availability TEXT NOT NULL DEFAULT 'busy';
            `);
                fillMarks(db);
            },
        },
    ],
};

type EventRow = { id: string; parentEventId: string | null };

// One file at a time, so memory stays bounded by the largest. A file is parsed only when it can hold a mark: Outlook
// writes a CLASS:PUBLIC in every event, and that line says nothing.
function fillMarks(db: Database): void {
    const fileOf = db.query<{ ics: Uint8Array }, [string]>('SELECT ics FROM resources WHERE id = ?');
    const rowsOf = db.query<EventRow, [string]>('SELECT id, parentEventId FROM events WHERE resourceId = ?');
    const mark = db.query('UPDATE events SET visibility = ?, availability = ? WHERE id = ?');
    for (const { id } of db.query<{ id: string }, []>('SELECT id FROM resources').all()) {
        const ics = new TextDecoder().decode(fileOf.get(id)?.ics);
        const text = ics.replaceAll('\r\n ', '').replaceAll('\r\nCLASS:PUBLIC\r\n', '\r\n');
        const hasClass = text.includes('CLASS');
        if (!hasClass && !/TRANSPARENT/i.test(text)) continue;
        const marks = storedMarks(ics);
        const unread: EventMarks = { visibility: hasClass ? 'private' : 'public', availability: 'busy' };
        for (const row of rowsOf.all(id)) {
            // A row no VEVENT names is a deleted date, which is as visible as its series.
            const series = row.parentEventId ? marks?.get(row.parentEventId) : undefined;
            const { visibility, availability } =
                marks?.get(row.id) ?? (series ? { ...series, availability: 'busy' } : unread);
            if (visibility === 'private' || availability === 'free') mark.run(visibility, availability, row.id);
        }
    }
}

// The marks of a file's rows by their id, or null for a file that doesn't tell each of its VEVENTs by an id of its own.
function storedMarks(ics: string): Map<string, EventMarks> | null {
    try {
        const vevents = parseResource(ics).getAllSubcomponents('vevent');
        const readMarks = marksReader(vevents);
        const marks = new Map<string, EventMarks>();
        for (const vevent of vevents) {
            const id = readStamp(vevent, EIGEN.eventId);
            if (!id || marks.has(id)) return null;
            marks.set(id, readMarks(vevent));
        }
        return marks;
    } catch {
        return null;
    }
}
