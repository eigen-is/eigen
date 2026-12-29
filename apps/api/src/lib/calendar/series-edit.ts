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
import type { Yields } from './recurrence';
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
        const edits = alone ?? (patch && seriesEdits(master, series, yields, key, patch, ctx, new Map()));
        return { scope: 'all', key: at, edits };
    }
    // An imported file can hold edited dates after its rule has ended, and a cut there would give the rule a later end.
    const { rrule: rule, startTime, timezone } = master;
    const last = new Date(MAX_RECURRENCE_START);
    const ended = !expandWallClock(rule, startTime, timezone, new Date(at), last, 1).length;
    if (ended && patch && (!patch.rrule || patch.rrule === rule)) {
        return { scope: 'this', key: at, edits: dateEdits(series, at, patch, ctx) };
    }
    const later = new Map(keys.filter((date) => date >= at).map((date) => [date, null]));
    const cut: Edits = ended
        ? new Map([...later.keys()].flatMap((date) => [...dateEdits(series, date, null, ctx)]))
        : new Map([[null, { kind: 'patch', patch: { rrule: truncateRRule(rule, at, master) }, ctx, moves: later }]]);
    if (!patch) return { scope: 'this-and-following', key: at, edits: cut };
    // The later half starts at the date's own slot, and a COUNT keeps what the earlier half didn't spend.
    const before = new Date(Date.parse(at) - 1);
    const left = rule.replace(/COUNT=(\d+)/i, (_, count) => {
        const spent = expandWallClock(rule, startTime, timezone, seriesDay(master), before).length;
        return `COUNT=${Number(count) - spent}`;
    });
    const rest = {
        master: { ...master, ...computeOccurrenceTimes(master, at), rrule: left },
        dates: series.dates.filter((date) => later.has(date.recurrenceDate ?? '')),
    };
    const gone = new Map(keys.filter((date) => !later.has(date)).map((date) => [date, null]));
    // An RDATE's date stays with the earlier half alone, or a client would show it twice.
    const copy = copyResource(file, crypto.randomUUID(), ['rdate']);
    const edits = alone ?? seriesEdits(master, rest, yields, at, patch, ctx, gone);
    return { scope: 'this-and-following', key: at, edits: cut, split: { file: copy, edits } };
}

// A new date of a series is one VEVENT inside its master's file, and a cancelled one rides as an EXDATE.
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

// "Does not repeat" leaves the date the user opened as the one event in the series' place, as it shows with what the
// save typed, and every other date goes.
function dateAlone(series: Series, yields: Yields, at: string, typed: EventPatch, ctx: WriteContext): Edits {
    const { master, dates } = series;
    const own = dates.find((date) => date.recurrenceDate === at && date.status !== 'cancelled');
    const shown = { ...own, ...typed, data: own?.data ? { ...own.data, ...typed.data } : typed.data };
    const one = { master: { ...master, ...computeOccurrenceTimes(master, at), rrule: null }, dates: [] };
    const gone = new Map(dates.flatMap((date) => date.recurrenceDate ?? []).map((date) => [date, null]));
    return seriesEdits(master, one, yields, at, shown, ctx, gone);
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

// The whole series from the date the user opened, or from the series itself when `key` is null. `stored` is the master
// as the file holds it, and `dropped` the dates a split's later half leaves out.
function seriesEdits(
    stored: CalendarEvent,
    series: Series,
    yields: Yields,
    key: string | null,
    typed: EventPatch,
    ctx: WriteContext,
    dropped: ReadonlyMap<string, null>,
): Edits {
    const { master } = series;
    const date = key ? dateOf(series, key) : master;
    // Every clock is read in the series' own zone, where its rule steps, so a date at its own time or in its own zone
    // gives the series neither. A new start alone keeps the date's length.
    const start = typed.startTime ?? date.startTime;
    const to = {
        startTime: start,
        endTime: typed.endTime ?? new Date(start.getTime() + lengthOf(date)),
        allDay: typed.allDay ?? date.allDay,
        timezone: typed.timezone ?? date.timezone,
    };
    const allDay = to.allDay === date.allDay ? master.allDay : to.allDay;
    const timezone = allDay ? null : to.timezone === date.timezone ? master.timezone : to.timezone;
    const zone = (at: Pick<CalendarEvent, 'allDay'>) => (at.allDay ? 'UTC' : (timezone ?? master.timezone ?? 'UTC'));
    const wall = (at: Pick<CalendarEvent, 'startTime' | 'allDay'>) => wallClockDate(at.startTime, zone(at)).getTime();
    const dayOf = (time: number) => Math.floor(time / DAY_MS) * DAY_MS;
    const clockOf = (time: number) => time - dayOf(time);
    const [was, now, held] = [wall(date), wall(to), wall(master)];
    const typedDays = dayOf(now) - dayOf(was);
    const clock = clockOf(now) !== clockOf(was) || to.allDay !== date.allDay ? clockOf(now) : clockOf(held);
    const switched = allDay !== master.allDay || timezone !== master.timezone;
    const picked = typed.rrule !== stored.rrule && typed.rrule;
    const first = occurrenceDateToString(seriesDay(master));
    const opened = key ?? first;
    // A date on a day of its own hands on only what the user typed now, so the move is that of its slot.
    const slot = { ...master, ...computeOccurrenceTimes(master, opened) };
    const move = { from: new Date(opened), to: new Date(dayOf(wall(slot)) + typedDays) };
    const kept = master.rrule ? movedRule(master.rrule, master, { allDay, timezone }, move) : null;
    const goesAlong = !!kept && kept.along(move.from).getTime() !== move.from.getTime();
    // Tuesdays picked for a date moved to Tuesday, or another end alone, is that move and no other rule.
    const isOther = !!picked && !(kept && withoutEnd(picked) === withoutEnd(kept.rrule));
    // Under another rule a series still begins where it began, or on the day the user put its first date.
    const from = opened === first ? now : Math.min(now, held);
    const day = isOther ? dayOf(from) : (kept?.start.getTime() ?? dayOf(held) + typedDays);
    // A series nothing moved keeps its instant, which a wall clock can't always name twice.
    const startTime =
        day + clock === held && !switched ? master.startTime : fromWallClock(new Date(day + clock), zone({ allDay }));
    const length = lengthOf(to) === lengthOf(date) ? lengthOf(master) : lengthOf(to);
    const endTime = new Date(startTime.getTime() + length);
    const isMoved = goesAlong || clock !== clockOf(held) || switched;
    const rrule = picked || (isMoved && kept ? kept.rrule : master.rrule);
    const placed = { startTime, endTime, allDay, timezone, rrule };
    validateEventInput(placed);
    // The interval of another rule counts from the first day it has, from the one the opened date shows on.
    const anchor = isOther ? firstFrom(picked, new Date(dayOf(now))) : kept?.start;
    // An imported start its rule leaves out stays where it is until the user moves the series or picks a rule.
    const after = picked || goesAlong ? settleRule(placed, anchor) : placed;
    const shown = occurrenceDateToString(new Date(now));
    const isDate = ruleYields(after.rrule, after.startTime, after.timezone, [shown])(shown);
    const begin = seriesDay(after);
    // A picked end may not take away the day the user is looking at.
    if (
        picked &&
        !isDate &&
        isExpandableRrule(picked, begin) &&
        firstFrom(picked, new Date(shown), begin).getTime() === Date.parse(shown)
    ) {
        throw new ApiError(
            400,
            'This schedule ends before the date you opened. Choose a later end, or This and following events.',
        );
    }
    let moves = new Map<string, string | null>();
    if (isOther) moves = pickedMoves(series, yields, after, opened, shown);
    else if (kept && isSeriesMove(master, after)) moves = seriesMoves(series, yields, after, opened, kept.along);
    const attendees = typed.data?.attendees;
    const patch = {
        ...moved({ ...typed, ...after, timezone: timezone ?? typed.timezone }, stored),
        rrule: after.rrule !== stored.rrule ? after.rrule : undefined,
        data: typed.data && { ...typed.data, attendees: attendees && seriesGuests(master, date, attendees) },
    };
    const edits: Edits = new Map([[null, { kind: 'patch', patch, ctx, moves: new Map([...dropped, ...moves]) }]]);
    const patches = new Map<string, EventPatch>();
    for (const row of series.dates) {
        const at = row.recurrenceDate;
        const place = at && moves.get(at);
        if (!place || row.status === 'cancelled') continue;
        // A date at its old slot takes the new one. A time of its own goes along, and stays under another rule, the
        // opened date's too, which may show on another day than its key.
        const atSlot = row.startTime.getTime() === computeOccurrenceTimes(master, at).startTime.getTime();
        const days = isOther ? 0 : daysBetween(new Date(at), new Date(place));
        const startTime = atSlot
            ? computeOccurrenceTimes(after, place).startTime
            : laterInZone(row.startTime, row.timezone ?? 'UTC', days);
        const ownLength = lengthOf(row) === lengthOf(master) ? lengthOf(after) : lengthOf(row);
        const times = { startTime, endTime: new Date(startTime.getTime() + ownLength) };
        validateEventInput(times);
        patches.set(at, { ...times, ...(atSlot && { allDay: after.allDay, timezone: after.timezone }) });
    }
    for (const [at, shifted] of patches) edits.set(at, { kind: 'patch', patch: shifted, ctx });
    if (key && date.parentEventId && date.status !== 'cancelled') {
        const shifted = patches.get(key);
        const own = moved({ ...typed, endTime: to.endTime }, date);
        const times = {
            startTime: own.startTime ?? shifted?.startTime,
            endTime: own.endTime ?? shifted?.endTime,
            allDay: own.allDay ?? shifted?.allDay,
            timezone: own.timezone ?? shifted?.timezone,
        };
        edits.set(key, { kind: 'patch', patch: { ...own, ...times, rrule: undefined }, ctx });
    }
    return edits;
}

// The form and an organizer's message restate every field, so a bound is written only where it moved against the row. An
// end is written beside a new start too, since a file may state a length in its place, which would move the end.
export function moved(patch: EventPatch, row: CalendarEvent): EventPatch {
    const startMoved = !!patch.startTime && patch.startTime.getTime() !== row.startTime.getTime();
    const endMoved = patch.endTime?.getTime() !== row.endTime.getTime();
    return {
        ...patch,
        title: patch.title?.trim(),
        startTime: startMoved ? patch.startTime : undefined,
        endTime: startMoved || endMoved ? patch.endTime : undefined,
        allDay: patch.allDay !== row.allDay ? patch.allDay : undefined,
    };
}

// The series' guests, less those the opened date had and the save left out, plus every guest the save lists. A guest
// the series lists keeps the answer it holds, since the opened date's answer may be theirs for that date alone.
function seriesGuests(master: CalendarEvent, date: CalendarEvent, typed: readonly Attendee[]): Attendee[] {
    const held = new Map((master.data?.attendees ?? []).map((guest) => [guestKey(guest), guest]));
    const away = new Set([...(date.data?.attendees ?? []), ...typed].map(guestKey));
    const kept = [...held.values()].filter((guest) => !away.has(guestKey(guest)));
    return [
        ...kept,
        ...typed.map((guest) => ({ ...guest, status: held.get(guestKey(guest))?.status ?? guest.status })),
    ];
}
