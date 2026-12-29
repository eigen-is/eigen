// What one web write does to a series: the date the user opened alone, that date and every later one, or all of them,
// worked out from the series as it is. It returns the edits applyEdits makes to the stored file, and for a split the
// file of the new series with the edits that file takes. The event writes call it inside the write lock, and the
// invitation receiver builds and patches a date of a series here too. It reads and writes nothing itself.

import { guestKey, occurrenceDateToString, wallClockDate } from '@workspace/lib/calendar/calendar-utils';
import type { Attendee, CalendarEvent, RecurrenceScope } from '@workspace/lib/types/calendar';
import type ICAL from 'ical.js';
import { ApiError } from '../core';
import { copyResource } from '../ical';
import type { EventPatch, VEventEdit, WriteContext } from '../ical/ical-component';
import { isExpandableRrule, MAX_RECURRENCE_START } from '../ical/recurrence-limits';
import {
    computeOccurrenceTimes,
    DAY_MS,
    expandWallClock,
    fromWallClock,
    laterInZone,
    ruleYields,
    seriesDay,
} from '../ical/wall-clock';
import { eventForResource, validateEventInput } from './event-input';
import type { Moves, Schedule, Yields } from './recurrence';
import {
    daysBetween,
    firstFrom,
    isSeriesMove,
    lengthOf,
    movedRule,
    pickedMoves,
    seriesMoves,
    settleRule,
    truncateRRule,
    withoutEnd,
} from './recurrence';
import { dateOf } from './series';
import type { CreateEventArgs, Series } from './types';

type Edits = Map<string | null, VEventEdit>;

// `scope` and `key` are what the write took: a split from the first date is the whole series. `edits` null means the
// whole series goes.
type SeriesEdit = {
    scope: RecurrenceScope;
    key: string;
    edits: Edits | null;
    split?: { file: ICAL.Component; edits: Edits };
};

// `key` null names the series itself, and `patch` null deletes. A copy of single dates is only ever one date.
export function editSeries(
    file: ICAL.Component,
    series: Series,
    scope: RecurrenceScope,
    key: string | null,
    patch: EventPatch | null,
    ctx: WriteContext,
): SeriesEdit {
    const { master } = series;
    const keys = series.dates.flatMap((date) => date.recurrenceDate ?? []);
    const first = master.recurrenceDate ?? occurrenceDateToString(seriesDay(master));
    const at = key ?? first;
    const yields = ruleYields(master.rrule, master.startTime, master.timezone, [at, ...keys]);
    if (at !== first && !keys.includes(at) && !yields(at)) throw new ApiError(404, 'Event not found');

    if (master.recurrenceDate || (scope === 'this' && master.rrule)) {
        return { scope: 'this', key: at, edits: dateEdits(series, at, patch, ctx) };
    }
    const alone = master.rrule && patch?.rrule === null ? dateAlone(series, yields, at, patch, ctx) : null;
    if (!master.rrule || scope === 'all' || at === first) {
        const edits = alone ?? (patch && seriesEdits(series, series, yields, key, patch, ctx));
        return { scope: 'all', key: at, edits };
    }
    // An imported file can hold edited dates after its rule has ended, and a cut there would give the rule a later end.
    const { rrule: rule, startTime, timezone } = master;
    const ended = !expandWallClock(rule, startTime, timezone, new Date(at), new Date(MAX_RECURRENCE_START), 1).length;
    if (ended && patch && (!patch.rrule || patch.rrule === rule)) {
        return { scope: 'this', key: at, edits: dateEdits(series, at, patch, ctx) };
    }
    const later = keys.filter((date) => date >= at);
    const gone = new Map(later.map((date) => [date, null]));
    const cut: Edits = ended
        ? new Map(later.flatMap((date) => [...dateEdits(series, date, null, ctx)]))
        : new Map([[null, { kind: 'patch', patch: { rrule: truncateRRule(rule, at, master) }, ctx, moves: gone }]]);
    if (!patch) return { scope: 'this-and-following', key: at, edits: cut };
    // The later half starts at the date's own slot, and a COUNT keeps what the earlier half didn't spend.
    const before = new Date(Date.parse(at) - 1);
    const left = rule.replace(/COUNT=(\d+)/i, (_, count) => {
        const spent = expandWallClock(rule, startTime, timezone, seriesDay(master), before).length;
        return `COUNT=${Number(count) - spent}`;
    });
    const rest = {
        master: { ...master, ...computeOccurrenceTimes(master, at), rrule: left },
        dates: series.dates.filter((date) => (date.recurrenceDate ?? '') >= at),
    };
    // An RDATE's date stays with the earlier half alone, or a client would show it twice.
    const copy = copyResource(file, crypto.randomUUID(), ['rdate']);
    const edits = alone ?? seriesEdits(series, rest, yields, at, patch, ctx);
    return { scope: 'this-and-following', key: at, edits: cut, split: { file: copy, edits } };
}

// A new date of a series is one VEVENT inside its master's file, and a cancelled one rides as an EXDATE.
export function exceptionEdit(parent: CalendarEvent, input: CreateEventArgs, ctx: WriteContext): VEventEdit {
    const id = crypto.randomUUID();
    if (input.status === 'cancelled') return { kind: 'exclusion', id, ctx };
    const { calendarId, uid } = parent;
    const event = eventForResource({ id, calendarId, uid, input: { ...input, rrule: null }, now: ctx.now });
    return { kind: 'override', event, ctx };
}

// The form and an organizer's message restate every field, so a bound is written only where it moved against the row. An
// end is written beside a new start too, since a file may state a length in its place, which would move the end.
export function moved({ startTime, endTime, allDay, ...patch }: EventPatch, row: CalendarEvent): EventPatch {
    const startMoved = !!startTime && startTime.getTime() !== row.startTime.getTime();
    const endMoved = startMoved || endTime?.getTime() !== row.endTime.getTime();
    return {
        ...patch,
        title: patch.title?.trim(),
        ...(startMoved && { startTime }),
        ...(endTime && endMoved && { endTime }),
        ...(allDay !== undefined && allDay !== row.allDay && { allDay }),
    };
}

// "Does not repeat" leaves the date the user opened as the one event in the series' place, as it shows with what the
// save typed, and every other date goes.
function dateAlone(series: Series, yields: Yields, at: string, typed: EventPatch, ctx: WriteContext): Edits {
    const { master, dates } = series;
    const own = dates.find((date) => date.recurrenceDate === at && date.status !== 'cancelled');
    const shown = { ...own, ...typed, data: own?.data ? { ...own.data, ...typed.data } : typed.data };
    const one = { master: { ...master, ...computeOccurrenceTimes(master, at), rrule: null }, dates: [] };
    return seriesEdits(series, one, yields, at, shown, ctx);
}

// One date as the write leaves it: its own VEVENT patched, a new one from the date as it shows, or an EXDATE. A date
// cancelled already stays so, unless the edit confirms it again.
function dateEdits(series: Series, key: string, patch: EventPatch | null, ctx: WriteContext): Edits {
    const held = [series.master, ...series.dates].find((date) => date.recurrenceDate === key);
    const excluded = !!held?.parentEventId && held.status === 'cancelled';
    const fields = patch ?? { status: 'cancelled' as const };
    if (excluded && (fields.status ?? 'cancelled') === 'cancelled') return new Map();
    if (fields.status === 'cancelled') {
        return new Map([[key, { kind: 'exclusion', id: held?.id ?? crypto.randomUUID(), ctx }]]);
    }
    const kept = held && !excluded ? held : null;
    // A cancelled date's row holds no description or location, so the date starts as its series yields it.
    const date = kept ?? dateOf({ master: series.master, dates: [] }, key);
    validateEventInput({ startTime: fields.startTime ?? date.startTime, endTime: fields.endTime ?? date.endTime });
    if (kept) return new Map([[key, { kind: 'patch', patch: { ...moved(fields, kept), rrule: undefined }, ctx }]]);
    const own = { ...date, ...fields, recurrenceDate: key, data: { ...date.data, ...fields.data } };
    return new Map([[key, exceptionEdit(series.master, own, ctx)]]);
}

// The whole series from the date the user opened, or from the series itself when `key` is null. `stored` is the series
// as the file holds it, and the dates `series` leaves out of it go.
function seriesEdits(
    stored: Series,
    series: Series,
    yields: Yields,
    key: string | null,
    typed: EventPatch,
    ctx: WriteContext,
): Edits {
    const { master } = series;
    const date = key ? dateOf(series, key) : master;
    // The date as the user left it. A new start alone keeps its length.
    const start = typed.startTime ?? date.startTime;
    const to = { ...date, endTime: new Date(start.getTime() + lengthOf(date)), ...typed };
    validateEventInput(to);
    const changed = moved({ ...typed, endTime: to.endTime }, date);
    const editedKey = date.parentEventId && date.status !== 'cancelled' ? key : null;
    // The series takes only what the user changed, so a date with a time or zone of its own gives it neither.
    const length = lengthOf(to) === lengthOf(date) ? lengthOf(master) : lengthOf(to);
    const allDay = changed.allDay ?? master.allDay;
    const typedZone = typed.timezone && typed.timezone !== date.timezone ? typed.timezone : null;
    const timezone = allDay ? null : (typedZone ?? master.timezone);
    // Days and clocks are read in the series' own zone, where its rule steps.
    const wallOf = (at: Pick<CalendarEvent, 'startTime' | 'allDay'>) => {
        const zone = at.allDay ? 'UTC' : (timezone ?? master.timezone ?? 'UTC');
        const time = wallClockDate(at.startTime, zone).getTime();
        const day = Math.floor(time / DAY_MS) * DAY_MS;
        return { day, clock: time - day };
    };
    const [was, now, held] = [wallOf(date), wallOf(to), wallOf(master)];
    const typedDays = now.day - was.day;
    const clock = now.clock !== was.clock || to.allDay !== date.allDay ? now.clock : held.clock;
    const isRetimed = clock !== held.clock || allDay !== master.allDay || timezone !== master.timezone;
    const startingOn = (day: number, rrule: string | null) => {
        // A series nothing moved keeps its instant, which a wall clock can't always name twice.
        const isMoved = isRetimed || day !== held.day;
        const startTime = isMoved ? fromWallClock(new Date(day + clock), timezone ?? 'UTC') : master.startTime;
        const placed = { startTime, endTime: new Date(startTime.getTime() + length), allDay, timezone, rrule };
        validateEventInput(placed);
        return placed;
    };

    const first = occurrenceDateToString(seriesDay(master));
    const opened = key ?? first;
    // A date on a day of its own hands on only what the user typed now, so the move is that of its slot.
    const slot = wallOf({ ...master, ...computeOccurrenceTimes(master, opened) });
    const move = { from: new Date(opened), to: new Date(slot.day + typedDays) };
    const kept = master.rrule ? movedRule(master.rrule, master, { allDay, timezone }, move) : null;
    const picked = typed.rrule !== stored.master.rrule && typed.rrule;
    let after: Schedule;
    let moves: Moves = new Map();
    // The opened date's key in the new series, if that has the date.
    let day: string | undefined;
    // Tuesdays picked for a date moved to Tuesday, or another end alone, is that move and no other rule.
    if (picked && !(kept && withoutEnd(picked) === withoutEnd(kept.rrule))) {
        // A date moved by hand before is still that of its own day in a rule that has it, else of the day it shows on.
        const own = [move.to, new Date(now.day)].find((at) => firstFrom(picked, at).getTime() === at.getTime());
        day = own && occurrenceDateToString(own);
        const counted = own ?? firstFrom(picked, new Date(now.day));
        // The series still begins where it began, or on the day the user put its first date.
        const begins = opened === first ? move.to.getTime() : held.day;
        after = settleRule(startingOn(Math.min(counted.getTime(), begins), picked), counted);
        moves = pickedMoves(series, yields, after, opened, day ?? opened);
    } else if (kept) {
        day = occurrenceDateToString(kept.along(move.from));
        // Only a date with an edit of its own can leave the days its rule keeps.
        if (typedDays && !editedKey && day !== occurrenceDateToString(move.to)) {
            throw new ApiError(400, 'This event repeats on fixed days. To move them, change the days under Repeat.');
        }
        const goesAlong = day !== opened;
        const rrule = picked || (goesAlong || isRetimed ? kept.rrule : master.rrule);
        const placed = startingOn(kept.start.getTime(), rrule);
        // An imported start its rule leaves out stays where it is until the user moves the series or picks a rule.
        after = picked || goesAlong ? settleRule(placed, kept.start) : placed;
        if (isSeriesMove(master, after)) moves = seriesMoves(series, yields, after, opened, kept.along);
    } else {
        after = startingOn(held.day + typedDays, null);
    }
    // A picked end may not take away the date the user opened.
    const shows = (rrule: string | null) => !!day && ruleYields(rrule, after.startTime, after.timezone, [day])(day);
    if (picked && !shows(after.rrule) && shows(withoutEnd(picked)) && isExpandableRrule(picked, after.startTime)) {
        throw new ApiError(400, 'This schedule ends before the date you opened. Choose a later end.');
    }

    const attendees = typed.data?.attendees;
    const patch = {
        ...moved({ ...typed, ...after, timezone: timezone ?? typed.timezone }, stored.master),
        rrule: after.rrule !== stored.master.rrule ? after.rrule : undefined,
        data: typed.data && { ...typed.data, attendees: attendees && seriesGuests(master, date, attendees) },
    };
    const staying = new Set(series.dates);
    for (const row of stored.dates) if (row.recurrenceDate && !staying.has(row)) moves.set(row.recurrenceDate, null);
    const edits: Edits = new Map([[null, { kind: 'patch', patch, ctx, moves }]]);
    if (editedKey) {
        edits.set(editedKey, { kind: 'patch', patch: { ...changed, rrule: undefined }, ctx });
    }
    for (const row of series.dates) {
        const at = row.recurrenceDate;
        const place = at && at !== key && moves.get(at);
        if (!place || row.status === 'cancelled') continue;
        // A date at its old slot takes the new one, and one at a time of its own goes as many days along as its key.
        const [oldSlot, newSlot] = [computeOccurrenceTimes(master, at), computeOccurrenceTimes(after, place)];
        const atSlot = row.startTime.getTime() === oldSlot.startTime.getTime();
        const days = daysBetween(new Date(at), new Date(place));
        const startTime = atSlot ? newSlot.startTime : laterInZone(row.startTime, row.timezone ?? 'UTC', days);
        const ownLength = lengthOf(row) === lengthOf(master) ? lengthOf(after) : lengthOf(row);
        const times = { startTime, endTime: new Date(startTime.getTime() + ownLength) };
        validateEventInput(times);
        const patch = { ...times, ...(atSlot && { allDay: after.allDay, timezone: after.timezone }) };
        edits.set(at, { kind: 'patch', patch, ctx });
    }
    return edits;
}

// The series' guests, less those the opened date had and the save left out, plus every guest the save lists. A guest
// the series lists keeps the answer it holds, since the opened date's answer may be theirs for that date alone.
function seriesGuests(master: CalendarEvent, date: CalendarEvent, typed: readonly Attendee[]): Attendee[] {
    const held = new Map((master.data?.attendees ?? []).map((guest) => [guestKey(guest), guest]));
    const away = new Set([...(date.data?.attendees ?? []), ...typed].map(guestKey));
    return [
        ...[...held.values()].filter((guest) => !away.has(guestKey(guest))),
        ...typed.map((guest) => ({ ...guest, status: held.get(guestKey(guest))?.status ?? guest.status })),
    ];
}
