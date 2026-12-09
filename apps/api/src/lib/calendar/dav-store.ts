// The calendar store as CalDAV sees it: index reads such as a sync delta or a time-range match, the bytes
// of one resource, and the PUT and DELETE that write them. Callers such as the CalDAV server and the
// calendar import use it. A PUT is judged whole inside the calendar's write lock, its parse included,
// against the state it overwrites.

import type { Reference } from '@workspace/lib/types/owner';
import { CONTROL_CHARS } from '@workspace/lib/validation';
import { and, eq, gt, gte, inArray, isNotNull, isNull, lte, or } from 'drizzle-orm';
import type ICAL from 'ical.js';
import type { DeleteResourceResult, PutResourceResult, ResourcePreconditions } from '../core';
import { ApiError, failsPreconditions, normalizeResourceUri } from '../core';
import { adoptAlarms, parseResource, restampResource, userStampsOf } from '../ical';
import type { StoredOrganizer } from '../ical/ical-component';
import { EIGEN, readStamp, uidOf } from '../ical/ical-parse';
import { acceptStamp, stampForAddress } from '../user/references';
import type { Calendar } from './calendar';
import {
    EVENT_MAX_BYTES,
    PURGED_RESOURCE,
    prepareResource,
    resourceBytes,
    sanitizeCalendarId,
    sanitizeEventUri,
} from './resource-store';
import * as schema from './schema';

// The size lets a REPORT weigh a row against its byte budget before reading the bytes at all.
export type ResourceRow = {
    id: string;
    uri: string;
    uid: string;
    etag: string;
    size: number;
    hasUnindexedRecurrence: boolean;
};

const RESOURCE_ROW = {
    id: schema.resources.id,
    uri: schema.resources.uri,
    uid: schema.resources.uid,
    etag: schema.resources.etag,
    size: resourceBytes,
    hasUnindexedRecurrence: schema.resources.hasUnindexedRecurrence,
};

// A uri is unique as written within its calendar; only the Unicode form is folded, so an NFD href still finds its row.
const atUri = (calendarId: string, uri: string) =>
    and(eq(schema.resources.calendarId, calendarId), eq(schema.resources.uri, normalizeResourceUri(uri)));

// --- Index reads: what the protocol handlers sit on ---

// A single-row lookup that leaves the blob alone: a PROPFIND never returns the bytes.
export function getResourceMeta(calendar: Calendar, calendarId: string, uri: string): ResourceRow | null {
    return calendar.db.select(RESOURCE_ROW).from(schema.resources).where(atUri(calendarId, uri)).get() ?? null;
}

export async function listResources(calendar: Calendar, calendarId: string): Promise<ResourceRow[]> {
    return calendar.db
        .select(RESOURCE_ROW)
        .from(schema.resources)
        .where(eq(schema.resources.calendarId, calendarId))
        .all();
}

export async function getResourcesByUris(
    calendar: Calendar,
    calendarId: string,
    uris: string[],
): Promise<ResourceRow[]> {
    if (!uris.length) return [];
    return calendar.db
        .select(RESOURCE_ROW)
        .from(schema.resources)
        .where(
            and(
                eq(schema.resources.calendarId, calendarId),
                inArray(schema.resources.uri, uris.map(normalizeResourceUri)),
            ),
        )
        .all();
}

// One statement, without expanding a rule: a single event or an override matches by its own times, a series by
// everything from its start on, and a resource whose recurrence the index can't expand (a stripped rule, an RDATE) in
// every window. Each branch names the calendar, so SQLite reads each through its own index.
export async function getResourcesInRange(
    calendar: Calendar,
    calendarId: string,
    from: Date,
    to: Date,
): Promise<ResourceRow[]> {
    const inCalendar = eq(schema.events.calendarId, calendarId);
    const reaching = calendar.db
        .select({ id: schema.events.resourceId })
        .from(schema.events)
        .where(
            or(
                and(
                    inCalendar,
                    isNull(schema.events.rrule),
                    lte(schema.events.startTime, to),
                    gte(schema.events.endTime, from),
                ),
                and(
                    inCalendar,
                    isNotNull(schema.events.rrule),
                    isNull(schema.events.parentEventId),
                    lte(schema.events.startTime, to),
                ),
            ),
        );
    return calendar.db
        .select(RESOURCE_ROW)
        .from(schema.resources)
        .where(
            and(
                eq(schema.resources.calendarId, calendarId),
                or(eq(schema.resources.hasUnindexedRecurrence, true), inArray(schema.resources.id, reaching)),
            ),
        )
        .all();
}

// The resources changed after collection token N — one indexed scan, the sync-collection delta.
export async function getChangedResourcesSince(
    calendar: Calendar,
    calendarId: string,
    sinceCtag: number,
): Promise<ResourceRow[]> {
    return calendar.db
        .select(RESOURCE_ROW)
        .from(schema.resources)
        .where(and(eq(schema.resources.calendarId, calendarId), gt(schema.resources.resourceCtag, sinceCtag)))
        .all();
}

export async function getDeletedResourcesSince(
    calendar: Calendar,
    calendarId: string,
    sinceCtag: number,
): Promise<{ uri: string }[]> {
    return calendar.db
        .select({ uri: schema.resourceTombstones.uri })
        .from(schema.resourceTombstones)
        .where(
            and(
                eq(schema.resourceTombstones.calendarId, calendarId),
                gt(schema.resourceTombstones.deletedAtCtag, sinceCtag),
            ),
        )
        .all();
}

// --- Bytes ---

// Body and validator are one row by construction: the etag was hashed from these very bytes at the write.
export async function getResource(
    calendar: Calendar,
    calendarId: string,
    uri: string,
): Promise<{ bytes: Uint8Array; etag: string } | null> {
    const row = calendar.db
        .select({ ics: schema.resources.ics, etag: schema.resources.etag })
        .from(schema.resources)
        .where(atUri(calendarId, uri))
        .get();
    return row ? { bytes: row.ics, etag: row.etag } : null;
}

// --- Writes ---

export type PutResourceOptions = ResourcePreconditions & {
    actor?: Reference | null;
    // Set by a whole-file import alone: it files one UID once per Home, where a device owns only the calendar it syncs.
    import?: { organizer: StoredOrganizer | null };
};

export async function putResource(
    calendar: Calendar,
    calendarId: string,
    uri: string,
    body: string,
    options: PutResourceOptions,
): Promise<PutResourceResult> {
    if (sanitizeCalendarId(calendarId) !== calendarId) return { ok: false, error: 'invalid' };
    if (sanitizeEventUri(uri) !== uri) return { ok: false, error: 'invalid' };

    // Bounded before any parse, so a hostile payload never reaches the component builder.
    if (Buffer.byteLength(body) > EVENT_MAX_BYTES) return { ok: false, error: 'too-large' };

    return calendar.writeLock.run(async (): Promise<PutResourceResult> => {
        // Sanitizing an id is not knowing it exists, and a write would otherwise file a resource under nobody's
        // calendar.
        if (!calendar.calendarRow(calendarId)) return { ok: false, error: 'no-collection' };

        const existing = calendar.db
            .select({
                id: schema.resources.id,
                uid: schema.resources.uid,
                ics: schema.resources.ics,
                etag: schema.resources.etag,
                size: resourceBytes,
            })
            .from(schema.resources)
            .where(atUri(calendarId, uri))
            .get();
        if (failsPreconditions(options, existing?.etag)) return { ok: false, error: 'precondition' };

        // The stored resource decides the linked-copy rule and the stamps to carry over.
        const stored = existing ? parseResource(new TextDecoder().decode(existing.ics)) : null;

        let incoming: ICAL.Component;
        try {
            incoming = parseResource(body);
        } catch {
            return { ok: false, error: 'invalid', reason: 'data', message: 'invalid iCalendar data' };
        }
        const linked = !!stored && isLinkedCopy(stored);
        // A stamp is kept, never looked up again, so only an address the stored event does not list names someone new,
        // unless the body carries a stamp the line may keep, as a phone's move to another calendar does.
        const held = userStampsOf(stored);
        const found = new Map<string, Reference>();
        for (const [address, stamp] of linked ? [] : userStampsOf(incoming)) {
            if (held.has(address)) continue;
            const person = (stamp ? await acceptStamp(stamp, address) : null) ?? (await stampForAddress(address));
            if (person) found.set(address, person);
        }
        // Keying the body's RECURRENCE-ID or EXDATE throws on a date no key can name, refused as an unreadable body is.
        let resource: ICAL.Component;
        try {
            if (stored && linked) {
                adoptAlarms(stored, incoming);
                resource = stored;
            } else {
                // Nothing the body says about an Eigen line is trusted: the stamps come back from the stored resource.
                restampResource(
                    incoming,
                    stored,
                    {
                        createByUserId: stored ? undefined : (options.actor ?? undefined),
                        importedOrganizer: stored ? undefined : (options.import?.organizer ?? undefined),
                    },
                    found,
                );
                resource = incoming;
            }
        } catch {
            return { ok: false, error: 'invalid', reason: 'data', message: 'invalid iCalendar data' };
        }

        const vevents = incoming.getAllSubcomponents('vevent');
        if (!vevents.length) return { ok: false, error: 'invalid', reason: 'component', message: 'no VEVENT found' };
        // One resource is one series: a second UID's overrides would otherwise hang off this master.
        const uids = new Set(vevents.map(uidOf));
        if (uids.size > 1) return { ok: false, error: 'invalid', reason: 'object', message: 'one UID per resource' };
        const uid = [...uids][0];
        if (!uid) return { ok: false, error: 'invalid', reason: 'data', message: 'UID is required' };
        if (!isStorableUid(uid)) return { ok: false, error: 'invalid', reason: 'data', message: 'UID is not storable' };

        // Inside the lock, or two writers of one UID both read "nobody holds it" and the UNIQUE index 500s.
        const holder = calendar.db
            .select({ id: schema.resources.id, uri: schema.resources.uri })
            .from(schema.resources)
            .where(
                options.import
                    ? eq(schema.resources.uid, uid)
                    : and(eq(schema.resources.calendarId, calendarId), eq(schema.resources.uid, uid)),
            )
            .get();
        if (holder && holder.id !== existing?.id) return { ok: false, error: 'uid-conflict', conflictUri: holder.uri };
        if (existing && uid !== existing.uid) return { ok: false, error: 'uid-conflict' };

        // Prepared once here: the write below lands exactly the rows, bytes and hash these refusals judged.
        const prepared = prepareResource(calendarId, resource, existing?.id ?? null);
        // A PUT is all-or-nothing: one unreadable VEVENT makes the payload malformed, where an import drops that member
        // and keeps going.
        if (prepared.skipped || prepared.duplicateMaster) {
            return { ok: false, error: 'invalid', reason: 'object', message: 'invalid iCalendar data' };
        }
        // A zero-length event is legal (RFC 5545 §3.6.1); one that ends before it starts is refused here as on the REST
        // write.
        if (prepared.rows.some((row) => row.endTime < row.startTime)) {
            return { ok: false, error: 'invalid', reason: 'data', message: 'event ends before it starts' };
        }

        // A client whose bytes are not what got stored has nothing to attach a validator to (RFC 4791 § 5.3.4).
        const validator = prepared.text === body ? prepared.etag : null;

        // Judged on the bytes by their hash: rewriting an unchanged resource bumps the ctag and resyncs every client
        // for nothing.
        if (existing && prepared.etag === existing.etag) {
            return { ok: true, id: prepared.id, etag: validator, created: false, unchanged: true };
        }

        // Size and quota are only known once the stamps and stored alarms decided the bytes, so both map to protocol
        // errors here, not a 500.
        try {
            // sanitizeEventUri already accepted this spelling, so the stored uri is the NFC one.
            await calendar.writeResource({ calendarId, uri, prepared, creditBytes: existing?.size ?? 0 });
        } catch (e) {
            if (e instanceof ApiError && e.status === 413) return { ok: false, error: 'too-large' };
            if (e instanceof ApiError && e.status === 507) return { ok: false, error: 'quota' };
            // The same answer a create gets when the name is taken: the client re-reads and picks another.
            if (e instanceof ApiError && e.status === 412) return { ok: false, error: 'precondition' };
            throw e;
        }

        return { ok: true, id: prepared.id, etag: validator, created: !existing, unchanged: false };
    });
}

// An unknown uri is a 404, deliberately unlike REST's idempotent no-op.
export async function deleteResource(
    calendar: Calendar,
    calendarId: string,
    uri: string,
    pre: Pick<ResourcePreconditions, 'ifMatch'>,
): Promise<DeleteResourceResult> {
    return calendar.writeLock.run(async (): Promise<DeleteResourceResult> => {
        const row = calendar.db.select(PURGED_RESOURCE).from(schema.resources).where(atUri(calendarId, uri)).get();
        if (!row) return { ok: false, error: 'not-found' };
        if (failsPreconditions({ ...pre, ifNoneMatch: null }, row.etag)) return { ok: false, error: 'precondition' };
        await calendar.purgeResource(row);
        return { ok: true, id: row.id };
    });
}

// A UID travels into etags and sync deltas, so an unprintable or endless one is refused rather than stored.
const MAX_UID_LENGTH = 255;
function isStorableUid(uid: string): boolean {
    return uid.length <= MAX_UID_LENGTH && !CONTROL_CHARS.test(uid);
}

// A copy of somebody else's event: the server's own organizer stamp says so, where the ORGANIZER address is the
// client's to spell.
function isLinkedCopy(stored: ICAL.Component): boolean {
    return stored.getAllSubcomponents('vevent').some((vevent) => readStamp(vevent, EIGEN.organizerEvent) !== null);
}
