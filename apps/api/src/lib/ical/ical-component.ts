// Writing iCalendar: building a resource from event rows, editing a stored one in place, such as a patch, an
// override or an exclusion, re-stamping a CalDAV PUT with Eigen's own lines, and shaping an iMIP message. The
// calendar store calls it for every write. `ICAL.Component.toString()` is the only serializer, so folding,
// escaping and quoting stay ical.js's problem and an untouched property survives an edit as the client wrote it.

import { localToUtc, normalizeTimezone, utcToLocal } from '@workspace/lib/calendar/calendar-utils';
import { EVENT_MAX_BYTES } from '@workspace/lib/constants/calendar';
import { stripControlChars, stripLineBreaks } from '@workspace/lib/content-line';
import type {
    Attendee,
    CalendarEvent,
    ImipMethod,
    Organizer,
    Reminder,
    UpdateEventInput,
} from '@workspace/lib/types/calendar';
import type { Reference } from '@workspace/lib/types/owner';
import { cleanAddress } from '@workspace/lib/validation';
import ICAL from 'ical.js';
import { payloadTooLarge } from '../core';
import type { ExclusionStamp, RecurrenceId } from './ical-parse';
import {
    calAddress,
    EIGEN,
    icalTimeToInstant,
    icalTimeToRecurrenceKey,
    isEigenName,
    parseResource,
    projectAttendee,
    projectReminders,
    propTzid,
    readExclusionStamps,
    readRecurrenceId,
    readReferenceStamp,
    readStamp,
    readTimestamp,
    readUserStamp,
    recurrenceKeyOf,
    sequenceOf,
    seriesStarts,
    uidOf,
    utcStampString,
} from './ical-parse';
import { buildVTimezone } from './vtimezone';
import { occurrenceStart } from './wall-clock';

export const PRODID = '-//Eigen//CalDAV//EN';

// Who acts, as the caller says, and the revision a message states for the item its edit names. A local write states
// no revision, and the clock stands in for its stamp.
export type WriteContext = { now: Date; actorIsOrganizer: boolean; sequence?: number; dtstamp?: Date | null };

export type EventPatch = Omit<UpdateEventInput, 'calendarId' | 'id' | 'etag' | 'call'>;

// The two texts of a VEVENT that people read a link in.
export type EventText = Pick<CalendarEvent, 'location' | 'description'>;

// An organizer as an event names it: its address as cleanAddress gives it, and the person its stamp names.
export type StoredOrganizer = { address: string; ref?: Reference };

type TrustedStamps = {
    createByUserId?: Reference | null;
    organizerEventId?: string | null;
    organizerUserId?: Reference | null;
    importedOrganizer?: StoredOrganizer | null;
};

// ical.js types every jCal array as `any[]`; narrowed once here to the shape RFC 5545 gives it.
type JCalProperty = [string, Record<string, string | string[]>, string, ...unknown[]];

const PARTSTAT: Record<Attendee['status'], string> = {
    pending: 'NEEDS-ACTION',
    accepted: 'ACCEPTED',
    declined: 'DECLINED',
    tentative: 'TENTATIVE',
};

const ROLE: Record<Attendee['role'], string> = {
    required: 'REQ-PARTICIPANT',
    optional: 'OPT-PARTICIPANT',
};

// The properties a date follows its series in, with the field a patch states each one as.
const FOLLOWED = [
    ['summary', 'title'],
    ['description', 'description'],
    ['location', 'location'],
] as const;

const STAMP_HORIZON_MS = 24 * 60 * 60 * 1000;

// When a VEVENT takes place, and its guests as their lines spell them.
type Schedule = { when: string; guests: string[] };

type Exclusion = { key: string; exclusion: EventToBuild };

type BuildOptions = { master?: ICAL.Component; exclusions?: Exclusion[]; grow?: SizeCap };

export type Revision = { sequence: number; dtstamp?: Date | null };

// A row about to be written, which nobody has judged yet. An occurrence without its master carries the RECURRENCE-ID a
// message or the stored file stated, since it holds no master to name its occurrence through.
export type EventToBuild = Omit<CalendarEvent, 'invitation' | 'callId'> & { recurrenceId?: RecurrenceId | null };

export function buildResource(events: readonly EventToBuild[], grow?: SizeCap): ICAL.Component {
    const vcalendar = newVCalendar();

    // The master leads its group, because every override's RECURRENCE-ID is computed from it.
    const groups = new Map<string, EventToBuild[]>();
    for (const event of events) {
        const group = groups.get(event.uid) ?? [];
        groups.set(event.uid, group);
        if (event.recurrenceDate == null) group.unshift(event);
        else group.push(event);
    }

    for (const group of groups.values()) {
        const lead = group[0].recurrenceDate == null ? group[0] : undefined;
        const exclusions: Exclusion[] = [];
        const overrides: EventToBuild[] = [];
        for (const event of group) {
            if (event === lead) continue;
            if (lead && event.recurrenceDate != null && event.status === 'cancelled') {
                exclusions.push({ key: event.recurrenceDate, exclusion: event });
            } else {
                overrides.push(event);
            }
        }
        const master = lead && buildVEvent(lead, { exclusions, grow });
        if (master) vcalendar.addSubcomponent(master);
        for (const event of overrides) vcalendar.addSubcomponent(buildVEvent(event, { master, grow }));
    }

    syncVTimezones(vcalendar);
    return vcalendar;
}

type SizeCap = (text: string) => void;

// Takes the text a write adds and refuses it past what one event may hold, before the rest is built. A date repeats
// what its series holds and a mail reminder its event's title, so a short message can ask for many times the limit.
export function sizeCap(): SizeCap {
    let written = 0;
    return (text) => {
        written += text.length;
        if (written > EVENT_MAX_BYTES) throw payloadTooLarge();
    };
}

export function newVCalendar(): ICAL.Component {
    const vcalendar = new ICAL.Component('vcalendar');
    vcalendar.addPropertyWithValue('version', '2.0');
    vcalendar.addPropertyWithValue('prodid', PRODID);
    return vcalendar;
}

export function serializeResource(resource: ICAL.Component): string {
    return `${resource.toString()}\r\n`;
}

// `series` is the master of the one occurrence `event` is, since only it knows a moved override's ORIGINAL instant. A
// master travels with its `exceptions`, or the guest draws a moved occurrence at its old slot and a deleted one at all.
export function serializeEventForImip(
    event: EventToBuild,
    method: ImipMethod,
    series?: EventToBuild,
    exceptions: readonly EventToBuild[] = [],
): string {
    const vcalendar = series ? newVCalendar() : buildResource([event, ...exceptions]);
    if (series) {
        // A RECURRENCE-ID names its instant in the SERIES' zone, which the occurrence's own may not be.
        vcalendar.addSubcomponent(buildVEvent(event, { master: buildVEvent(series) }));
        syncVTimezones(vcalendar);
    }
    vcalendar.addPropertyWithValue('method', method);
    for (const vevent of vcalendar.getAllSubcomponents('vevent')) shapeForImip(vevent, method);
    // Nothing that leaves the Home carries an Eigen stamp.
    stripEigenStamps(vcalendar);
    return serializeResource(vcalendar);
}

// What applyEdits does to one occurrence key. A master's `moves` gives each edited and cancelled date's new key by its
// old one, null for a date that goes.
export type VEventEdit =
    | { kind: 'patch'; patch: EventPatch; ctx: WriteContext; moves?: ReadonlyMap<string, string | null> }
    | { kind: 'override'; event: EventToBuild; ctx: WriteContext }
    | { kind: 'exclusion'; id: string; ctx: WriteContext };

type PatchEdit = Extract<VEventEdit, { kind: 'patch' }>;

// What the edits of one applyEdits share. `raised` is the SEQUENCE a scheduling change takes.
type Batch = {
    resource: ICAL.Component;
    vevents: ReadonlyMap<string | null, ICAL.Component>;
    edits: ReadonlyMap<string | null, VEventEdit>;
    raised: number;
    clean: AddressCleaner;
    grow: SizeCap;
    // What counts of a text when a date is compared with its series, such as all but the link of its call.
    said: (text: string) => string;
};

// One pass for a batch keyed by occurrence, the master under null. It runs in the map's order, so a master listed first
// is patched before the overrides and EXDATEs that name their instant through it.
export function applyEdits(
    resource: ICAL.Component,
    edits: ReadonlyMap<string | null, VEventEdit>,
    said: Batch['said'] = (text) => text,
): boolean {
    const vevents = keyVEvents(resource);
    const master = vevents.get(null);
    // Read before any edit, so each item one batch reschedules takes the same number, and a stamp an edit drops from
    // one block still reaches the others.
    const held = revisionsOf(vevents);
    const clean = addressCleaner();
    const stamps = isStamped(resource) ? userStampsOf(resource, clean) : new Map<string, Reference | undefined>();
    const raised = raisedSequence(held);
    const batch: Batch = { resource, vevents, edits, raised, clean, grow: sizeCap(), said };
    // A new item starts from what the file holds for its date, the series' revision when it holds none.
    const heldFor = (key: string) => held.get(key) ?? held.get(null) ?? { sequence: 0, dtstamp: null };
    const replaced = new Set<ICAL.Component>();
    const unexcluded = new Set<string>();
    const exclusions = new Map<string, { id: string; revision: Revision }>();
    let exclusionCtx: WriteContext | undefined;
    let changed = false;
    for (const [key, edit] of edits) {
        const vevent = vevents.get(key);
        if (edit.kind === 'patch') {
            if (!vevent) throw new Error(`applyEdits: the resource holds no VEVENT for ${key ?? 'the master'}`);
            const excluded = edit.moves ? takeExclusions(vevent, edit.moves, heldFor) : [];
            changed = patchVEvent(batch, vevent, edit) || changed;
            if (edit.moves?.size) {
                for (const gone of refile(vevent, vevents, edit.moves, excluded, edit.ctx, raised)) replaced.add(gone);
                changed = true;
            }
            continue;
        }
        if (key === null) throw new Error('applyEdits: the override or exclusion names no occurrence');
        if (vevent) replaced.add(vevent);
        changed = true;
        if (edit.kind === 'exclusion') {
            exclusions.set(key, {
                id: edit.id,
                revision: revisionAfter(edit.ctx, raised, heldFor(key), edit.ctx.sequence),
            });
            exclusionCtx ??= edit.ctx;
            continue;
        }
        // An EXDATE left beside a new override would keep the occurrence out of the expansion and project a second,
        // cancelled row for the same key.
        unexcluded.add(key);
        const { sequence, dtstamp } = heldFor(key);
        const event = { ...edit.event, sequence, updatedAt: dtstamp ?? edit.ctx.now };
        const override = buildVEvent(event, { master, grow: batch.grow });
        // A date reschedules against what its guests held there: its own VEVENT, else the occurrence its master yields
        // where the master doesn't exclude it.
        const before = vevent
            ? scheduleOf(vevent)
            : master && !held.has(key) && scheduleOf(master, instantOf(override, 'recurrence-id', null));
        const kept = !!before && sameSchedule(scheduleOf(override), before, clean);
        touch(override, edit.ctx, kept ? null : raised, edit.ctx.sequence);
        resource.addSubcomponent(override);
    }
    if (replaced.size) keepSubcomponents(resource, (sub) => !replaced.has(sub));

    if (master && unexcluded.size) dropExclusions(master, (key) => unexcluded.has(key));
    // A copy of single dates has no master to hold an EXDATE, so an excluded date just goes with its VEVENT.
    if (master && exclusionCtx) {
        const excluded = exdateKeys(master);
        keepProperties(master, (prop) => prop.name !== EIGEN.exdate || !exclusions.has(String(prop.getFirstValue())));
        // A cancelled date is a change to its series too (RFC 5546 § 2.1.4), made once for the batch.
        touch(master, exclusionCtx, raised);
        for (const [key, { id, revision }] of exclusions) {
            if (!excluded.has(key)) master.addProperty(occurrenceProperty('exdate', master, key));
            master.addProperty(exclusionStamp(key, id, revision.sequence, revision.dtstamp ?? null));
        }
    }
    if (!changed) return false;
    inheritStamps(resource, stamps, clean);
    syncVTimezones(resource);
    return true;
}

// Only changed values are written. The save form carries every field, and writing all of it would rebuild rich VALARMs
// from a {type, minutes} pair, drop unmodelled attendee parameters and rewrite the RRULE from a lossy projection.
export function patchEvent(
    resource: ICAL.Component,
    recurrenceKey: string | null,
    patch: EventPatch,
    ctx: WriteContext,
): boolean {
    return applyEdits(resource, new Map([[recurrenceKey, { kind: 'patch', patch, ctx }]]));
}

// Guests answer the ORGANIZER (RFC 5546), and an event on one person's calendar has none (RFC 5545). So a VEVENT
// names one while it has guests: the file's own line, else one for `organizer`, and none if that has no address.
export function keepOrganizers(resource: ICAL.Component, organizer: Organizer, ctx: WriteContext): boolean {
    const vevents = resource.getAllSubcomponents('vevent');
    const held = vevents.find((vevent) => vevent.hasProperty('organizer'))?.getFirstProperty('organizer');
    const line = held ?? (organizer.email ? addressProperty('organizer', organizer) : undefined);
    const stamps = userStampsOf(resource);
    let changed = false;
    for (const vevent of vevents) {
        const guests = vevent.hasProperty('attendee');
        if (guests === vevent.hasProperty('organizer')) continue;
        if (!guests) clearProperty(vevent, 'organizer');
        else if (line) vevent.addProperty(new ICAL.Property(structuredClone(line.toJSON())));
        else continue;
        touch(vevent, ctx, null);
        changed = true;
    }
    if (changed) inheritStamps(resource, stamps);
    return changed;
}

// A guest's "delete this and following" from `fromKey` is recorded on the master, and every organizer update is held to
// it. The truncated rule's own write drops the overrides and exclusions from that date on.
export function cutGuestCopy(resource: ICAL.Component, fromKey: string): void {
    const master = keyVEvents(resource).get(null);
    if (master) setProperty(master, rawProperty(EIGEN.guestCut, fromKey));
}

// The Meeting of the event a file holds.
export function callIdOf(resource: ICAL.Component): string | null {
    const lead = leadOf(resource);
    return lead ? readStamp(lead, EIGEN.call) : null;
}

export function setCallId(resource: ICAL.Component, callId: string | null): void {
    const lead = leadOf(resource);
    if (lead) setOptional(lead, EIGEN.call, callId, rawProperty);
}

// Each VEVENT's Location and description as `rewrite` gives them, with a new revision only where one changed.
export function rewriteTexts(
    resource: ICAL.Component,
    rewrite: (text: EventText) => EventText,
    ctx: WriteContext,
): void {
    for (const vevent of resource.getAllSubcomponents('vevent')) {
        const textOf = (name: string) => String(vevent.getFirstPropertyValue(name) ?? '') || null;
        const text = { location: textOf('location'), description: textOf('description') };
        const { location, description } = rewrite(text);
        if (location === text.location && description === text.description) continue;
        if (location !== text.location) setOptional(vevent, 'location', location);
        if (description !== text.description) setOptional(vevent, 'description', description);
        touch(vevent, ctx, null);
    }
}

// The file under `uid` and fresh ids, without the properties `dropped` names: a split's later half, or a series moved
// to another owner. It leaves the call behind, since a Meeting belongs to one event.
export function copyResource(resource: ICAL.Component, uid: string, dropped: readonly string[]): ICAL.Component {
    const copy = new ICAL.Component(structuredClone(resource.toJSON()));
    for (const vevent of copy.getAllSubcomponents('vevent')) {
        keepProperties(vevent, (prop) => prop.name !== EIGEN.call && !dropped.includes(prop.name));
        setProperty(vevent, textProperty('uid', uid));
        setProperty(vevent, rawProperty(EIGEN.eventId, crypto.randomUUID()));
        for (const stamp of vevent.getAllProperties(EIGEN.exdate))
            stamp.setParameter(EIGEN.eventId, crypto.randomUUID());
    }
    return copy;
}

// The first date a guest's own cut removed from their copy, null on a copy never cut.
export function guestCutOf(resource: ICAL.Component): string | null {
    const master = keyVEvents(resource).get(null);
    return master ? readStamp(master, EIGEN.guestCut) : null;
}

// RFC 5546 § 2.1.5 orders on SEQUENCE then DTSTAMP. A one-second DTSTAMP cannot separate two revisions, so an equal
// stamp is applied as the redelivery it is and only a strictly lower SEQUENCE loses.
export function isNewerRevision(incoming: Revision, stored: Revision | null): boolean {
    if (!stored) return true;
    if (incoming.sequence !== stored.sequence) return incoming.sequence > stored.sequence;
    if (!incoming.dtstamp || !stored.dtstamp) return true;
    return incoming.dtstamp.getTime() >= stored.dtstamp.getTime();
}

// Each occurrence's revision by its key, the master's under null. A cancelled occurrence keeps no VEVENT, so its
// revision is the stamp beside its EXDATE, or the series' own number when a client wrote that EXDATE itself.
export function storedRevisions(resource: ICAL.Component): Map<string | null, Revision> {
    return revisionsOf(keyVEvents(resource));
}

// The number the organizer's next scheduling change takes: one above every revision the file holds, so it outranks
// whatever a guest holds of any date, the series' number or the date's own (RFC 5546 § 2.1.4).
export function raisedSequence(revisions: ReadonlyMap<string | null, Revision>): number {
    let highest = 0;
    for (const { sequence } of revisions.values()) highest = Math.max(highest, sequence);
    return highest + 1;
}

// The one rule for a revision (RFC 5546 § 2.1.4). A receiver mirrors what a message states, as a number of its own
// would outrank the organizer's next update; their scheduling change takes `raised`, any other write keeps `held`.
export function revisionAfter(ctx: WriteContext, raised: number | null, held: Revision, stated?: number): Revision {
    const stamped = !!ctx.dtstamp || ctx.actorIsOrganizer;
    return {
        sequence: stated ?? (ctx.actorIsOrganizer && raised !== null ? raised : held.sequence),
        dtstamp: stamped ? (clampStamp(ctx.dtstamp, ctx.now) ?? ctx.now) : held.dtstamp,
    };
}

// The RECURRENCE-ID each stored occurrence names, as the organizer wrote it, by its key; the master's under null.
export function storedRecurrenceIds(resource: ICAL.Component): Map<string | null, RecurrenceId | null> {
    return new Map([...keyVEvents(resource)].map(([key, vevent]) => [key, readRecurrenceId(vevent)]));
}

// The inbound-REQUEST rule matches the sender against this, so the imported organizer wins over the ORGANIZER the
// file carries. Either line names its person by its stamp, and an outsider by the address alone.
export function storedOrganizer(resource: ICAL.Component): StoredOrganizer | null {
    const vevent = keyVEvents(resource).get(null);
    const line = vevent?.getFirstProperty(EIGEN.importedOrganizer) ?? vevent?.getFirstProperty('organizer');
    if (!line) return null;
    const address = addressOf(line);
    return address ? { address, ref: readUserStamp(line) } : null;
}

// The link comes from trusted message fields only: the relay envelope, or the address of a DKIM-aligned iMIP sender.
export function stampInvitationLink(
    resource: ICAL.Component,
    link: { organizerEventId: string; organizerUserId: Reference },
): void {
    for (const vevent of resource.getAllSubcomponents('vevent')) {
        keepProperties(vevent, (prop) => prop.name !== EIGEN.organizerEvent && prop.name !== EIGEN.organizerUser);
        vevent.addProperty(rawProperty(EIGEN.organizerEvent, link.organizerEventId));
        vevent.addProperty(rawProperty(EIGEN.organizerUser, link.organizerUserId));
    }
}

// Eigen's lines come back from the stored resource by UID and recurrence key, as clients rewrite RECURRENCE-ID and
// EXDATE freely. A person stamp comes back by address, and `found` stamps the addresses the stored event does not list.
export function restampResource(
    incoming: ICAL.Component,
    stored: ICAL.Component | null,
    trusted: TrustedStamps,
    found: ReadonlyMap<string, Reference>,
): void {
    stripEigenStamps(incoming);

    const storedVEvents = stored?.getAllSubcomponents('vevent') ?? [];
    const storedStarts = seriesStarts(storedVEvents);
    const storedByKey = new Map<
        string,
        TrustedStamps & {
            eventId: string | null;
            color: string | null;
            guestCut: string | null;
            imported: ICAL.Property | null;
        }
    >();
    const storedStamps = new Map<string, ExclusionStamp>();
    for (const vevent of storedVEvents) {
        const uid = uidOf(vevent);
        const key = recurrenceKeyOf(vevent, storedStarts);
        storedByKey.set(occurrenceMatchKey(uid, key), {
            eventId: readStamp(vevent, EIGEN.eventId),
            createByUserId: readReferenceStamp(vevent, EIGEN.createdBy),
            organizerEventId: readStamp(vevent, EIGEN.organizerEvent),
            organizerUserId: readReferenceStamp(vevent, EIGEN.organizerUser),
            color: readStamp(vevent, EIGEN.color),
            guestCut: readStamp(vevent, EIGEN.guestCut),
            imported: vevent.getFirstProperty(EIGEN.importedOrganizer),
        });
        for (const [exKey, stamp] of readExclusionStamps(vevent))
            storedStamps.set(occurrenceMatchKey(uid, exKey), stamp);
    }

    // One stored id belongs to one row, so a second claimant of the same stored VEVENT gets a fresh id.
    const claimed = new Set<string>();
    const claim = (storedId: string | null | undefined): string => {
        const id = storedId && !claimed.has(storedId) ? storedId : crypto.randomUUID();
        claimed.add(id);
        return id;
    };

    // The imported organizer rides as an inert line of its own, which no client reads as an ORGANIZER.
    const organizer = trusted.importedOrganizer;
    const importedLine = organizer && rawProperty(EIGEN.importedOrganizer, organizer.address);
    if (importedLine && organizer.ref) importedLine.setParameter(EIGEN.user, organizer.ref);

    const incomingVEvents = incoming.getAllSubcomponents('vevent');
    const incomingStarts = seriesStarts(incomingVEvents);
    for (const vevent of incomingVEvents) {
        const uid = uidOf(vevent);
        const match = storedByKey.get(occurrenceMatchKey(uid, recurrenceKeyOf(vevent, incomingStarts)));

        addStamp(vevent, EIGEN.eventId, claim(match?.eventId));
        addStamp(vevent, EIGEN.createdBy, trusted.createByUserId ?? match?.createByUserId);
        addStamp(vevent, EIGEN.organizerEvent, trusted.organizerEventId ?? match?.organizerEventId);
        addStamp(vevent, EIGEN.organizerUser, trusted.organizerUserId ?? match?.organizerUserId);
        addStamp(vevent, EIGEN.color, match?.color);
        const imported = importedLine ?? match?.imported;
        if (imported) vevent.addProperty(new ICAL.Property(structuredClone(imported.toJSON())));
        addStamp(vevent, EIGEN.guestCut, match?.guestCut);

        // Read once: the scan for SEQUENCE lengthens with every stamp this loop adds.
        const sequence = sequenceOf(vevent);
        for (const key of exdateKeys(vevent)) {
            const prior = storedStamps.get(occurrenceMatchKey(uid, key));
            vevent.addProperty(
                exclusionStamp(key, claim(prior?.id), prior?.sequence ?? sequence, prior?.dtstamp ?? null),
            );
        }
    }
    // The call is the event's, whichever VEVENT leads the file now.
    if (stored) setCallId(incoming, callIdOf(stored));
    inheritStamps(incoming, new Map([...found, ...userStampsOf(stored)]));
}

// Each address of the event with its person stamp from any block, undefined for one listed with none.
export function userStampsOf(
    resource: ICAL.Component | null,
    clean = addressCleaner(),
): ReadonlyMap<string, Reference | undefined> {
    return new Map(
        [...linesByAddress(resource, clean)].map(([address, lines]) => [
            address,
            lines.map(readUserStamp).find((ref) => ref),
        ]),
    );
}

// A PUT to a linked copy keeps the stored file, which is the organizer's, and takes only the client's alarms.
export function adoptAlarms(stored: ICAL.Component, incoming: ICAL.Component): void {
    const incomingVEvents = incoming.getAllSubcomponents('vevent');
    const incomingStarts = seriesStarts(incomingVEvents);
    const byKey = new Map(
        incomingVEvents.map((v) => [occurrenceMatchKey(uidOf(v), recurrenceKeyOf(v, incomingStarts)), v]),
    );
    const storedVEvents = stored.getAllSubcomponents('vevent');
    const storedStarts = seriesStarts(storedVEvents);
    for (const vevent of storedVEvents) {
        const match = byKey.get(occurrenceMatchKey(uidOf(vevent), recurrenceKeyOf(vevent, storedStarts)));
        if (!match) continue;
        keepSubcomponents(vevent, (sub) => sub.name !== 'valarm');
        const alarms = match.getAllSubcomponents('valarm');
        // Detached all at once, because adding a component to a new parent removes it from the old one per item.
        keepSubcomponents(match, (sub) => sub.name !== 'valarm');
        for (const alarm of alarms) {
            // The one write path that keeps a client's own subcomponents: its Eigen lines are still untrusted.
            stripEigenStamps(alarm);
            vevent.addSubcomponent(alarm);
        }
    }
}

// A stamp far ahead of the receiver's clock would outrank every genuine update at the same SEQUENCE (RFC 5546 § 2.1.5).
export function clampStamp(dtstamp: Date | null | undefined, now: Date): Date | null {
    if (!dtstamp) return null;
    return dtstamp.getTime() > now.getTime() + STAMP_HORIZON_MS ? now : dtstamp;
}

// Every removal is one rebuild, because ical.js scans and splices the whole list per item it removes.
export function keepProperties(comp: ICAL.Component, keep: (prop: ICAL.Property) => boolean): void {
    const kept = comp.getAllProperties().filter(keep);
    comp.removeAllProperties();
    for (const prop of kept) comp.addProperty(prop);
}

function keepSubcomponents(comp: ICAL.Component, keep: (sub: ICAL.Component) => boolean): void {
    const kept = comp.getAllSubcomponents().filter(keep);
    comp.removeAllSubcomponents();
    for (const sub of kept) comp.addSubcomponent(sub);
}

function buildVEvent(event: EventToBuild, options: BuildOptions = {}): ICAL.Component {
    const { master, exclusions = [], grow } = options;
    const vevent = new ICAL.Component('vevent');
    // A row holding a non-IANA zone serializes as absolute UTC, rather than letting Intl throw and 500 a whole CalDAV
    // collection.
    const tzid = normalizeTimezone(event.timezone);

    vevent.addProperty(textProperty('uid', event.uid));
    vevent.addProperty(textProperty('summary', event.title));
    vevent.addProperty(timeProperty('dtstart', event.startTime, tzid, event.allDay));
    vevent.addProperty(endProperty(event.endTime, tzid, event.allDay));
    if (event.description) vevent.addProperty(textProperty('description', event.description));
    if (event.location) vevent.addProperty(textProperty('location', event.location));
    vevent.addProperty(textProperty('status', event.status.toUpperCase()));
    vevent.addPropertyWithValue('sequence', event.sequence);
    vevent.addProperty(utcStamp('created', event.createdAt));
    vevent.addProperty(utcStamp('last-modified', event.updatedAt));
    vevent.addProperty(utcStamp('dtstamp', event.updatedAt));
    if (event.rrule) vevent.addProperty(rruleProperty(event.rrule));

    // A cancelled exception rides as an EXDATE in the master's own DTSTART form, never as a STATUS:CANCELLED override,
    // which Thunderbird omits from its next PUT.
    for (const { key } of exclusions) vevent.addProperty(occurrenceProperty('exdate', vevent, key));

    // Without its master, an occurrence writes the organizer's RECURRENCE-ID back in the zone it was written in, so the
    // key it is read back under stays the one it was filed under.
    if (event.recurrenceDate) {
        const stated = master ? null : event.recurrenceId;
        vevent.addProperty(
            stated
                ? timeProperty('recurrence-id', stated.instant, stated.timezone, false)
                : occurrenceProperty('recurrence-id', master ?? vevent, event.recurrenceDate),
        );
    }

    if (event.data?.url) vevent.addProperty(rawProperty('url', event.data.url));

    const organizer = event.data?.organizer;
    if (organizer) vevent.addProperty(addressProperty('organizer', organizer));

    for (const attendee of event.data?.attendees ?? []) vevent.addProperty(attendeeProperty(attendee));
    grow?.(vevent.toString());

    // Eigen's own lines come last, in restampResource's order, so re-stamping a freshly built resource produces the
    // same bytes.
    addStamp(vevent, EIGEN.eventId, event.id);
    addStamp(vevent, EIGEN.createdBy, event.createByUserId);
    addStamp(vevent, EIGEN.organizerEvent, event.data?.organizerEventId);
    addStamp(vevent, EIGEN.organizerUser, organizer?.userId);
    addStamp(vevent, EIGEN.color, event.data?.color);
    for (const { key, exclusion } of exclusions) {
        vevent.addProperty(exclusionStamp(key, exclusion.id, exclusion.sequence, null));
    }

    const recipient = organizer?.email ?? '';
    for (const reminder of event.data?.reminders ?? []) {
        const alarm = alarmComponent(reminder, event.title, recipient);
        grow?.(alarm.toString());
        vevent.addSubcomponent(alarm);
    }

    return vevent;
}

// The caller syncs the zones once its batch is done.
function patchVEvent(batch: Batch, vevent: ICAL.Component, edit: PatchEdit): boolean {
    const { vevents, raised, clean } = batch;
    const { patch, ctx } = edit;
    const dtstart = vevent.getFirstProperty('dtstart');
    const storedTz = propTzid(dtstart);
    const tzid = patch.timezone !== undefined ? normalizeTimezone(patch.timezone) : storedTz;
    const storedStart = dtstart?.getFirstValue();
    const allDay = patch.allDay ?? (storedStart instanceof ICAL.Time && storedStart.isDate);
    const scheduled = scheduleOf(vevent);

    let changed = vevent === vevents.get(null) && followMaster(batch, vevent, edit);

    changed = setOptional(vevent, 'summary', patch.title) || changed;
    changed = setOptional(vevent, 'description', patch.description) || changed;
    changed = setOptional(vevent, 'location', patch.location) || changed;
    if (patch.status !== undefined) {
        changed = setProperty(vevent, textProperty('status', patch.status.toUpperCase())) || changed;
    }

    // A submitted bound is one the caller found moved against the index row; a zone only Eigen named is re-spelled.
    const whenChanged = patch.startTime !== undefined || patch.endTime !== undefined || patch.allDay !== undefined;
    const zoneChanged = storedTz !== null && tzid !== storedTz;

    if (whenChanged || zoneChanged) {
        const bounds: Array<[string, Date | undefined]> = [
            ['dtstart', patch.startTime],
            ['dtend', patch.endTime],
        ];
        for (const [name, submitted] of bounds) {
            const instant = submitted ?? instantOf(vevent, name, storedTz);
            if (!instant) continue;
            const written =
                name === 'dtend' ? endProperty(instant, tzid, allDay) : timeProperty(name, instant, tzid, allDay);
            changed = setProperty(vevent, written) || changed;
        }
        // RFC 5545 §3.6.1: a VEVENT states its length as a DTEND or as a DURATION, never both.
        if (vevent.getFirstProperty('dtend')) changed = clearProperty(vevent, 'duration') || changed;
    }

    // A null rule ends the repeat, and the dates RDATE adds go with it. The callers name one only for a series the user
    // stopped, never for the rules the index cannot expand and so projects as null, such as sub-daily.
    const ruleMoved =
        patch.rrule === null
            ? [clearProperty(vevent, 'rrule'), clearProperty(vevent, 'rdate')].includes(true)
            : !!patch.rrule && setProperty(vevent, rruleProperty(patch.rrule));
    changed = ruleMoved || changed;

    const data = patch.data;
    if (data) {
        changed = setOptional(vevent, 'url', data.url, rawProperty) || changed;
        changed = setOptional(vevent, EIGEN.color, data.color, rawProperty) || changed;
        const { organizer } = data;
        const line = vevent.getFirstProperty('organizer');
        if (organizer && (!line || addressOf(line, clean) !== clean(organizer.email))) {
            changed = setProperty(vevent, addressProperty('organizer', organizer)) || changed;
        } else if (line) {
            changed = restamp(line, organizer?.ref) || changed;
        }
        if (data.attendees) changed = patchAttendees(vevent, data.attendees, clean) || changed;
        if (data.reminders) changed = patchReminders(vevent, data.reminders) || changed;
    }

    if (ctx.sequence !== undefined && sequenceOf(vevent) !== ctx.sequence) changed = true;

    if (!changed) return false;
    touch(vevent, ctx, ruleMoved || !sameSchedule(scheduleOf(vevent), scheduled, clean) ? raised : null, ctx.sequence);
    return true;
}

// A referenced VTIMEZONE is the client's own and stays; an unreferenced one goes. A referenced IANA zone the file
// leaves undefined gets Eigen's, or strict parsers such as ical.js read its wall times as floating (RFC 5545 §3.6.5).
function syncVTimezones(resource: ICAL.Component): void {
    const vevents = resource.getAllSubcomponents('vevent');
    const referenced = new Set<string>();
    for (const vevent of vevents) {
        for (const prop of vevent.getAllProperties()) {
            const raw = prop.getParameter('tzid');
            const tzid = Array.isArray(raw) ? raw[0] : raw;
            if (tzid) referenced.add(String(tzid));
        }
    }

    keepSubcomponents(
        resource,
        (sub) => sub.name !== 'vtimezone' || referenced.delete(String(sub.getFirstPropertyValue('tzid') ?? '')),
    );
    const added = [...referenced].filter((tzid) => normalizeTimezone(tzid) === tzid);
    if (!added.length) return;
    const years = vevents.flatMap((vevent) =>
        ['dtstart', 'dtend', 'recurrence-id'].flatMap((name) => instantOf(vevent, name, null)?.getUTCFullYear() ?? []),
    );
    if (!years.length) return;

    // Only irregular zones need the horizon, as regular ones compress to open-ended RRULE observances. The span cap
    // keeps a far-future event from stalling the transition scan.
    const minYear = Math.min(...years);
    const stated = Math.max(...years);
    const hasRrule = vevents.some((vevent) => vevent.getFirstProperty('rrule'));
    const horizon = hasRrule ? Math.max(stated, new Date().getUTCFullYear() + 5) : stated;
    const maxYear = Math.min(horizon, minYear + 50);

    // A client reads top to bottom, so a TZID met before its definition is floating to it: new blocks go in front and
    // re-adding the VEVENTs moves them behind.
    for (const tzid of added) {
        resource.addSubcomponent(parseResource(buildVTimezone(tzid, minYear, maxYear).join('\r\n')));
    }
    keepSubcomponents(resource, (sub) => sub.name !== 'vevent');
    for (const vevent of vevents) resource.addSubcomponent(vevent);
}

function stripEigenStamps(comp: ICAL.Component): void {
    keepProperties(comp, (prop) => !isEigenName(prop.name));
    for (const prop of comp.getAllProperties()) dropEigenParameters(prop);
    for (const sub of comp.getAllSubcomponents()) stripEigenStamps(sub);
}

// Whether the property carried any `X-EIGEN-*` parameter, such as a person stamp.
export function dropEigenParameters(prop: ICAL.Property): boolean {
    const [, params]: JCalProperty = prop.toJSON();
    const eigen = Object.keys(params).filter(isEigenName);
    for (const name of eigen) prop.removeParameter(name);
    return eigen.length > 0;
}

// RFC 5546 shape: the organizer rides as an ACCEPTED attendee and a REQUEST asks for replies. No VALARM ever, or an
// `email` reminder would mail the organizer from every guest's client.
function shapeForImip(vevent: ICAL.Component, method: ImipMethod): void {
    keepSubcomponents(vevent, (sub) => sub.name !== 'valarm');
    if (method !== 'REQUEST') return;

    const attendees = vevent.getAllProperties('attendee');
    for (const prop of attendees) prop.setParameter('rsvp', 'TRUE');
    const organizer = vevent.getFirstProperty('organizer');
    const address = organizer && addressOf(organizer);
    if (!address || attendees.some((prop) => addressOf(prop) === address)) return;
    const email = calAddress(organizer.getFirstValue());
    vevent.addProperty(
        attendeeProperty({ email, name: organizer.getFirstParameter('cn'), status: 'accepted', role: 'required' }),
    );
}

// A series-wide edit reaches an override whose value equals the master's BEFORE the edit, and a guest it adds or drops
// joins or leaves every override's list, unless the batch settles that itself. It runs before the master is patched.
function followMaster(batch: Batch, master: ICAL.Component, { patch, ctx, moves }: PatchEdit): boolean {
    const { resource, vevents, edits, raised, clean, grow, said } = batch;
    const textOf = (vevent: ICAL.Component, name: string) => said(String(vevent.getFirstPropertyValue(name) ?? ''));
    const fields = FOLLOWED.map(([name, field]) => ({ name, field, before: textOf(master, name) })).filter(
        ({ field, before }) => patch[field] !== undefined && said(patch[field] ?? '') !== before,
    );
    // The guests the edit adds, and the addresses of those it drops.
    const added = new Map<string, Attendee>();
    const dropped = new Set<string>();
    if (patch.data?.attendees) {
        for (const guest of patch.data.attendees) added.set(clean(guest.email), guest);
        for (const address of new Set(master.getAllProperties('attendee').map((prop) => addressOf(prop, clean)))) {
            if (!added.delete(address)) dropped.add(address);
        }
    }
    if (!fields.length && !added.size && !dropped.size) return false;

    const uid = uidOf(master);
    const keys = new Map([...vevents].map(([key, vevent]) => [vevent, key]));
    let changed = false;
    for (const vevent of resource.getAllSubcomponents('vevent')) {
        if (vevent === master || uidOf(vevent) !== uid || !vevent.getFirstProperty('recurrence-id')) continue;
        // A date listed twice has its key on the first VEVENT alone, the one an edit reaches.
        const key = keys.get(vevent);
        const edit = key ? edits.get(key) : undefined;
        if ((edit && edit.kind !== 'patch') || (key && moves?.get(key) === null)) continue;
        const scheduled = scheduleOf(vevent);
        let followed = false;
        for (const { name, field, before } of fields) {
            if (edit?.patch[field] !== undefined || textOf(vevent, name) !== before) continue;
            if (!setOptional(vevent, name, patch[field])) continue;
            grow(vevent.getFirstProperty(name)?.toICALString() ?? '');
            followed = true;
        }
        if ((added.size || dropped.size) && !edit?.patch.data?.attendees) {
            const own = attendeesByAddress(vevent, clean);
            followed = dropAttendees(vevent, own, (address) => dropped.has(address)) || followed;
            for (const [address, guest] of added) {
                if (own.has(address)) continue;
                const line = attendeeProperty(guest);
                grow(line.toICALString());
                vevent.addProperty(line);
                followed = true;
            }
        }
        if (!followed) continue;
        touch(vevent, ctx, sameSchedule(scheduleOf(vevent), scheduled, clean) ? null : raised);
        changed = true;
    }
    return changed;
}

// Files each edited date, and each exclusion `takeExclusions` took out, again from the new master under the key `moves`
// gives it, and returns the edited dates it gives none, which go. A rewritten line is a scheduling change.
function refile(
    master: ICAL.Component,
    vevents: ReadonlyMap<string | null, ICAL.Component>,
    moves: ReadonlyMap<string, string | null>,
    excluded: readonly Excluded[],
    ctx: WriteContext,
    raised: number,
): ICAL.Component[] {
    // A message states the master's SEQUENCE, which is no revision of the dates it carries along.
    const own = { ...ctx, sequence: undefined };
    const gone: ICAL.Component[] = [];
    for (const [key, to] of moves) {
        const vevent = vevents.get(key);
        if (!vevent) continue;
        if (!to) gone.push(vevent);
        else if (setProperty(vevent, occurrenceProperty('recurrence-id', master, to))) touch(vevent, own, raised);
    }
    for (const { key, id, line, held } of excluded) {
        const to = moves.get(key);
        if (!to) continue;
        const moved = occurrenceProperty('exdate', master, to);
        const { sequence, dtstamp } =
            propertyKey(moved) === propertyKey(line) ? held : revisionAfter(own, raised, held);
        master.addProperty(moved);
        master.addProperty(exclusionStamp(to, id, sequence, dtstamp ?? null));
    }
    return gone;
}

// An exclusion's key, the id its cancelled row keeps, its EXDATE line and the revision the file held for it.
type Excluded = { key: string; id: string; line: ICAL.Property; held: Revision };

// Takes the exclusions `moves` names out of a master, while its DTSTART is still the one they are keyed through.
function takeExclusions(
    master: ICAL.Component,
    moves: ReadonlyMap<string, string | null>,
    heldFor: (key: string) => Revision,
): Excluded[] {
    const stamps = readExclusionStamps(master);
    const excluded = [...exdateKeys(master)]
        .filter((key) => moves.has(key))
        .map((key) => ({
            key,
            id: stamps.get(key)?.id ?? crypto.randomUUID(),
            line: occurrenceProperty('exdate', master, key),
            held: heldFor(key),
        }));
    dropExclusions(master, (key) => moves.has(key));
    return excluded;
}

// What a guest's calendar is rescheduled by (RFC 5546 § 2.1.4), never a title, a color or the same instants in another
// zone. `start` restates it for a master read as the occurrence an override replaces.
function scheduleOf(vevent: ICAL.Component, start?: Date | null): Schedule {
    const value = vevent.getFirstPropertyValue('dtstart');
    const begin = instantOf(vevent, 'dtstart', null);
    const end = instantOf(vevent, 'dtend', null);
    const duration = vevent.getFirstPropertyValue('duration');
    const length =
        begin && end
            ? end.getTime() - begin.getTime()
            : duration instanceof ICAL.Duration
              ? duration.toSeconds() * 1000
              : null;
    const when = JSON.stringify([
        (start ?? begin)?.getTime(),
        length,
        value instanceof ICAL.Time && value.isDate,
        String(vevent.getFirstPropertyValue('status') ?? 'CONFIRMED').toUpperCase(),
    ]);
    return { when, guests: vevent.getAllProperties('attendee').map((prop) => calAddress(prop.getFirstValue())) };
}

// The addresses are cleaned only where the lines differ.
function sameSchedule(a: Schedule, b: Schedule, clean: AddressCleaner): boolean {
    if (a.when !== b.when || a.guests.length !== b.guests.length) return false;
    if (a.guests.every((guest, i) => guest === b.guests[i])) return true;
    const others = b.guests.map(clean).toSorted();
    return a.guests
        .map(clean)
        .toSorted()
        .every((guest, i) => guest === others[i]);
}

type AddressCleaner = (spelling: string) => string;

// cleanAddress for one write, which cleans each spelling once.
function addressCleaner(): AddressCleaner {
    const cleaned = new Map<string, string>();
    return (spelling) => {
        const address = cleaned.get(spelling) ?? cleanAddress(spelling);
        cleaned.set(spelling, address);
        return address;
    };
}

// The mailbox a line names, for a comparison alone: the line itself stays as it was written.
function addressOf(prop: ICAL.Property, clean: AddressCleaner = cleanAddress): string {
    return clean(calAddress(prop.getFirstValue()));
}

function attendeesByAddress(vevent: ICAL.Component, clean: AddressCleaner): Map<string, ICAL.Property[]> {
    return Map.groupBy(vevent.getAllProperties('attendee'), (prop) => addressOf(prop, clean));
}

// A stamp belongs to its address in the whole event, so every line takes its address's stamp from `stored`, and a
// reference this write put on a line replaces the stored one. With no stamp on either side no address needs cleaning.
function inheritStamps(
    next: ICAL.Component,
    stored: ReadonlyMap<string, Reference | undefined>,
    clean = addressCleaner(),
): void {
    if (!stored.size && !isStamped(next)) return;
    for (const [address, lines] of linesByAddress(next, clean)) {
        const held = stored.get(address);
        const written = lines.map(readUserStamp).findLast((ref) => ref && ref !== held);
        for (const prop of lines) restamp(prop, written ?? held);
    }
}

function personLines(resource: ICAL.Component | null): ICAL.Property[] {
    return (resource?.getAllSubcomponents('vevent') ?? []).flatMap((vevent) => [
        ...vevent.getAllProperties('organizer'),
        ...vevent.getAllProperties('attendee'),
    ]);
}

function isStamped(resource: ICAL.Component): boolean {
    return personLines(resource).some((line) => readUserStamp(line));
}

function linesByAddress(resource: ICAL.Component | null, clean: AddressCleaner): Map<string, ICAL.Property[]> {
    return Map.groupBy(personLines(resource), (prop) => addressOf(prop, clean));
}

// Each property is touched in place rather than re-emitted, so CUTYPE, RSVP, SCHEDULE-STATUS and every X- parameter a
// client hung on it survive. A file may list one mailbox in two spellings, so a line takes the row in its own first.
function patchAttendees(vevent: ICAL.Component, attendees: readonly Attendee[], clean: AddressCleaner): boolean {
    const listed = attendeesByAddress(vevent, clean);
    const bySpelling = new Map(attendees.map((attendee) => [attendee.email, attendee]));
    const byMailbox = new Map(attendees.map((attendee) => [clean(attendee.email), attendee]));
    let changed = false;
    for (const [address, lines] of listed) {
        for (const prop of lines) {
            const attendee = bySpelling.get(calAddress(prop.getFirstValue())) ?? byMailbox.get(address);
            if (!attendee) continue;
            const stored = new Map(attendeeParameters(projectAttendee(prop)));
            for (const [name, value] of attendeeParameters(attendee)) {
                if (stored.get(name) === value) continue;
                if (value) prop.setParameter(name, value);
                else prop.removeParameter(name);
                changed = true;
            }
            changed = restamp(prop, attendee.ref) || changed;
        }
    }
    for (const attendee of attendees) {
        if (listed.has(clean(attendee.email))) continue;
        vevent.addProperty(attendeeProperty(attendee));
        changed = true;
    }
    return dropAttendees(vevent, listed, (address) => !byMailbox.has(address)) || changed;
}

function dropAttendees(
    vevent: ICAL.Component,
    byAddress: ReadonlyMap<string, ICAL.Property[]>,
    drops: (address: string) => boolean,
): boolean {
    const gone = new Set([...byAddress].flatMap(([address, props]) => (drops(address) ? props : [])));
    if (gone.size) keepProperties(vevent, (prop) => !gone.has(prop));
    return gone.size > 0;
}

// A row with no reference keeps the stamp the line holds. Compared as written, since an organizer's may name a team.
function restamp(prop: ICAL.Property, ref: Reference | undefined): boolean {
    if (!ref || prop.getFirstParameter(EIGEN.user) === ref) return false;
    prop.setParameter(EIGEN.user, ref);
    return true;
}

function patchReminders(vevent: ICAL.Component, reminders: readonly Reminder[]): boolean {
    const current = projectReminders(vevent);
    const same =
        current.length === reminders.length &&
        current.every((r, i) => r.type === reminders[i].type && r.minutes === reminders[i].minutes);
    if (same) return false;

    keepSubcomponents(vevent, (sub) => sub.name !== 'valarm');
    const title = String(vevent.getFirstPropertyValue('summary') ?? '');
    const recipient = calAddress(vevent.getFirstPropertyValue('organizer'));
    for (const reminder of reminders) vevent.addSubcomponent(alarmComponent(reminder, title, recipient));
    return true;
}

// One occurrence across two versions of a file, such as the stored resource and a PUT that replaces it.
function occurrenceMatchKey(uid: string, recurrenceKey: string | null): string {
    return `${uid}|${recurrenceKey ?? ''}`;
}

// The VEVENT a file's own facts stand on: its master, or the first date of a file that holds single dates.
function leadOf(resource: ICAL.Component): ICAL.Component | undefined {
    const vevents = resource.getAllSubcomponents('vevent');
    return vevents.find((vevent) => !vevent.hasProperty('recurrence-id')) ?? vevents[0];
}

// Each VEVENT by the occurrence key its RECURRENCE-ID names, the master under null.
function keyVEvents(resource: ICAL.Component): Map<string | null, ICAL.Component> {
    const vevents = resource.getAllSubcomponents('vevent');
    const starts = seriesStarts(vevents);
    const keyed = new Map<string | null, ICAL.Component>();
    for (const vevent of vevents) {
        const key = recurrenceKeyOf(vevent, starts);
        if (!keyed.has(key)) keyed.set(key, vevent);
    }
    return keyed;
}

function setProperty(comp: ICAL.Component, prop: ICAL.Property): boolean {
    const current = comp.getFirstProperty(prop.name);
    if (current && propertyKey(current) === propertyKey(prop)) return false;
    clearProperty(comp, prop.name);
    comp.addProperty(prop);
    return true;
}

// What a property says: its value, and the TZID that is half of a time's value. Any other parameter is the client's, so
// LANGUAGE on a title is no reason to rewrite it.
function propertyKey(prop: ICAL.Property): string {
    return `${prop.getFirstParameter('tzid')}|${prop.getFirstValue()}`;
}

function clearProperty(comp: ICAL.Component, name: string): boolean {
    const present = comp.hasProperty(name);
    if (present) keepProperties(comp, (prop) => prop.name !== name);
    return present;
}

function setOptional(comp: ICAL.Component, name: string, value?: string | null, build = textProperty): boolean {
    if (value === undefined) return false;
    if (value) return setProperty(comp, build(name, value));
    return !!comp.getFirstPropertyValue(name) && clearProperty(comp, name);
}

function revisionsOf(vevents: ReadonlyMap<string | null, ICAL.Component>): Map<string | null, Revision> {
    const revisions = new Map<string | null, Revision>();
    const master = vevents.get(null);
    if (master) {
        const stamps = readExclusionStamps(master);
        for (const key of exdateKeys(master)) {
            const stamp = stamps.get(key);
            revisions.set(key, { sequence: stamp?.sequence ?? sequenceOf(master), dtstamp: stamp?.dtstamp ?? null });
        }
    }
    for (const [key, vevent] of vevents) {
        revisions.set(key, { sequence: sequenceOf(vevent), dtstamp: readTimestamp(vevent, 'dtstamp') });
    }
    return revisions;
}

// `raised` is passed for a scheduling change, and `stated` is the number a message gives the item it names.
function touch(vevent: ICAL.Component, ctx: WriteContext, raised: number | null, stated?: number): void {
    setProperty(vevent, utcStamp('last-modified', ctx.now));
    const held = sequenceOf(vevent);
    const { sequence, dtstamp } = revisionAfter(ctx, raised, { sequence: held, dtstamp: null }, stated);
    if (dtstamp) setProperty(vevent, utcStamp('dtstamp', dtstamp));
    if (sequence !== held) vevent.updatePropertyWithValue('sequence', sequence);
}

// Drop one occurrence's EXDATE value and the stamp beside it, whatever form the client wrote them in.
function dropExclusions(vevent: ICAL.Component, drops: (recurrenceKey: string) => boolean): boolean {
    const start = vevent.getFirstProperty('dtstart');
    const gone = new Set(vevent.getAllProperties(EIGEN.exdate).filter((stamp) => drops(String(stamp.getFirstValue()))));
    let removed = gone.size > 0;
    for (const prop of vevent.getAllProperties('exdate')) {
        const values = prop.getValues();
        const tzid = propTzid(prop);
        const kept = values.filter((v) => !(v instanceof ICAL.Time) || !drops(icalTimeToRecurrenceKey(v, tzid, start)));
        if (kept.length === values.length) continue;
        removed = true;
        if (kept.length) prop.setValues(kept);
        else gone.add(prop);
    }
    if (gone.size) keepProperties(vevent, (prop) => !gone.has(prop));
    return removed;
}

// ical.js keeps `EXDATE:a,b` as one two-valued property and clients rewrite the form freely, so only the recurrence key
// identifies an exclusion.
function exdateKeys(vevent: ICAL.Component): Set<string> {
    const start = vevent.getFirstProperty('dtstart');
    const keys = new Set<string>();
    for (const prop of vevent.getAllProperties('exdate')) {
        const tzid = propTzid(prop);
        for (const value of prop.getValues()) {
            if (value instanceof ICAL.Time) keys.add(icalTimeToRecurrenceKey(value, tzid, start));
        }
    }
    return keys;
}

// An EXDATE and a RECURRENCE-ID both name the ORIGINAL occurrence in the master's DTSTART form, value type included
// (RFC 5545 §3.8.4.4). The moved start of the override that replaced it, or its own all-day toggle, would match none.
function occurrenceProperty(name: string, master: ICAL.Component, key: string): ICAL.Property {
    const dtstart = master.getFirstProperty('dtstart');
    const value = dtstart?.getFirstValue();
    if (!(value instanceof ICAL.Time) || value.isDate)
        return timeProperty(name, new Date(`${key}T00:00:00Z`), null, true);
    const tzid = propTzid(dtstart);
    const rule = master.getFirstPropertyValue('rrule');
    const start = icalTimeToInstant(value, tzid, null);
    return timeProperty(name, occurrenceStart(start, tzid, rule ? String(rule) : null, key), tzid, false);
}

function exclusionStamp(key: string, id: string, sequence: number, dtstamp: Date | null): ICAL.Property {
    const prop = new ICAL.Property(EIGEN.exdate);
    prop.setValue(key);
    prop.setParameter(EIGEN.eventId, id);
    prop.setParameter(EIGEN.sequence, String(sequence));
    // A cancelled occurrence keeps no VEVENT, so its revision stamp rides here for the RFC 5546 ordering rule.
    if (dtstamp) prop.setParameter(EIGEN.dtstamp, utcStampString(dtstamp));
    return prop;
}

function instantOf(vevent: ICAL.Component, name: string, fallbackTz: string | null): Date | null {
    const prop = vevent.getFirstProperty(name);
    const value = prop?.getFirstValue();
    if (!(value instanceof ICAL.Time)) return null;
    if (value.isDate) return new Date(Date.UTC(value.year, value.month - 1, value.day));
    return icalTimeToInstant(value, propTzid(prop), fallbackTz);
}

function timeProperty(name: string, instant: Date, tzid: string | null, allDay: boolean): ICAL.Property {
    const prop = new ICAL.Property(name);
    prop.setValue(icalTime(instant, tzid, allDay));
    if (tzid && !allDay) prop.setParameter('tzid', tzid);
    return prop;
}

function icalTime(instant: Date, tzid: string | null, allDay: boolean): ICAL.Time {
    if (allDay) {
        return ICAL.Time.fromData({
            year: instant.getUTCFullYear(),
            month: instant.getUTCMonth() + 1,
            day: instant.getUTCDate(),
            isDate: true,
        });
    }
    if (tzid) {
        const local = utcToLocal(instant, tzid);
        return ICAL.Time.fromData({
            year: local.year,
            month: local.month,
            day: local.day,
            hour: local.hour,
            minute: local.minute,
            second: local.second,
        });
    }
    return ICAL.Time.fromJSDate(instant, true);
}

// An end inside a repeated hour reads back as the first pass, so it rides as a UTC DTEND, legal beside a TZID DTSTART,
// and the duration survives.
function endProperty(instant: Date, tzid: string | null, allDay: boolean): ICAL.Property {
    if (!tzid || allDay) return timeProperty('dtend', instant, tzid, allDay);
    const local = utcToLocal(instant, tzid);
    const resolved = localToUtc(tzid, local.year, local.month, local.day, local.hour, local.minute, local.second);
    if (resolved.getTime() === instant.getTime()) return timeProperty('dtend', instant, tzid, allDay);
    return utcStamp('dtend', instant);
}

function utcStamp(name: string, instant: Date): ICAL.Property {
    const prop = new ICAL.Property(name);
    prop.setValue(ICAL.Time.fromJSDate(instant, true));
    return prop;
}

// C0 control bytes are illegal XML character data: one echoed into a calendar-data REPORT wedges the whole collection
// client-side.
function textProperty(name: string, value: string): ICAL.Property {
    const prop = new ICAL.Property(name);
    prop.setValue(stripControlChars(value));
    return prop;
}

// ical.js writes these verbatim rather than as escaped TEXT, so a CR or LF would split the content line.
function rawProperty(name: string, value: string): ICAL.Property {
    const prop = new ICAL.Property(name);
    prop.setValue(stripLineBreaks(value));
    return prop;
}

function addressProperty(name: string, person: Organizer | Attendee): ICAL.Property {
    const prop = new ICAL.Property(name);
    prop.setValue(`mailto:${stripLineBreaks(person.email)}`);
    if (person.name) prop.setParameter('cn', stripLineBreaks(person.name));
    if (person.ref) prop.setParameter(EIGEN.user, person.ref);
    return prop;
}

function attendeeProperty(attendee: Attendee): ICAL.Property {
    const prop = addressProperty('attendee', attendee);
    prop.setParameter('cutype', 'INDIVIDUAL');
    for (const [name, value] of attendeeParameters(attendee)) {
        if (value) prop.setParameter(name, stripLineBreaks(value));
    }
    return prop;
}

// CUTYPE and RSVP are absent on purpose: a stored CUTYPE=ROOM, and the RSVP a client asked for, outlive an Eigen edit.
function attendeeParameters(attendee: Attendee): Array<[string, string]> {
    return [
        ['partstat', PARTSTAT[attendee.status]],
        ['role', ROLE[attendee.role]],
        ['cn', attendee.name ?? ''],
    ];
}

function rruleProperty(rrule: string): ICAL.Property {
    const prop = new ICAL.Property('rrule');
    // A client may send the "RRULE:" prefix rrule.js prints, and ical.js would read that rule with no FREQ.
    prop.setValue(ICAL.Recur.fromString(rrule.replace(/^RRULE:/i, '')));
    return prop;
}

// RFC 5545 §3.6.6: an EMAIL alarm needs a SUMMARY, a DESCRIPTION and an ATTENDEE, so a mail reminder naming nobody
// degrades to DISPLAY.
function alarmComponent(reminder: Reminder, title: string, recipient: string): ICAL.Component {
    const alarm = new ICAL.Component('valarm');
    const mails = reminder.type === 'email' && recipient !== '';
    alarm.addProperty(textProperty('action', mails ? 'EMAIL' : 'DISPLAY'));
    const trigger = new ICAL.Property('trigger');
    trigger.setValue(ICAL.Duration.fromSeconds(-reminder.minutes * 60));
    alarm.addProperty(trigger);
    alarm.addProperty(textProperty('description', mails ? title : 'Reminder'));
    if (mails) {
        alarm.addProperty(textProperty('summary', title));
        alarm.addProperty(addressProperty('attendee', { email: recipient }));
    }
    return alarm;
}

function addStamp(vevent: ICAL.Component, name: string, value: string | null | undefined): void {
    if (!value) return;
    vevent.addProperty(rawProperty(name, value));
}
