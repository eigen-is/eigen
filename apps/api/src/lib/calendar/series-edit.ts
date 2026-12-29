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
import { MAX_RECURRENCE_START } from '../ical/recurrence-limits';
import {
    computeOccurrenceTimes,
    DAY_MS,
    expandWallClock,
    fromWallClock,
    ruleYields,
    seriesDay,
} from '../ical/wall-clock';
import { eventForResource, validateEventInput } from './event-input';
import { firstFrom, isSeriesMove, lengthOf, movedRule, seriesMoves, settleRule, truncateRRule } from './recurrence';
import { dateOf } from './series';
import type { CreateEventArgs, Series } from './types';

type Edits = Map<string | null, VEventEdit>;

// Whether the series' rule, as it was before the edit, yields a date by its key.
type Yields = ReturnType<typeof ruleYields>;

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
    const { master } = series;
    const edited: Partial<CalendarEvent> =
        series.dates.find((date) => date.recurrenceDate === at && date.status !== 'cancelled') ?? {};
    const { title, description, location, startTime, endTime, allDay, timezone, status, data } = edited;
    const { visibility, availability } = edited;
    const own = { title, description, location, startTime, endTime, allDay, timezone, status };
    const shown = { ...own, visibility, availability, ...typed, data: data ? { ...data, ...typed.data } : typed.data };
    const one = { master: { ...master, ...computeOccurrenceTimes(master, at), rrule: null }, dates: [] };
    const gone = new Map(series.dates.flatMap((date) => date.recurrenceDate ?? []).map((date) => [date, null]));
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
    const opened = key ?? occurrenceDateToString(seriesDay(master));
    // A date on a day of its own hands on only what the user typed now, so the move is that of its slot.
    const slot = { ...master, ...computeOccurrenceTimes(master, opened) };
    const move = { from: new Date(opened), to: new Date(dayOf(wall(slot)) + typedDays) };
    const kept = master.rrule ? movedRule(master.rrule, master, { allDay, timezone }, move) : null;
    const isMoved = !!kept?.along.days || clock !== clockOf(held) || switched;
    // A picked rule starts where the user put the date, but in the months the old one keeps.
    const goesByRule = kept && (!picked || kept.along.months !== null);
    const wallStart = (goesByRule ? kept.start.getTime() : dayOf(held) + typedDays) + clock;
    // A series nothing moved keeps its instant, which a wall clock can't always name twice.
    const startTime =
        wallStart === held && !switched ? master.startTime : fromWallClock(new Date(wallStart), zone({ allDay }));
    const length = lengthOf(to) === lengthOf(date) ? lengthOf(master) : lengthOf(to);
    const endTime = new Date(startTime.getTime() + length);
    const rrule = picked || (isMoved && kept ? kept.rrule : master.rrule);
    const placed = { startTime, endTime, allDay, timezone, rrule };
    validateEventInput(placed);
    const goal = picked ? goalOf(picked, move.to, new Date(dayOf(now))) : undefined;
    // An imported start its rule leaves out stays where it is until the user moves the series or picks a rule.
    const isSameDay = seriesDay(placed).getTime() === seriesDay(master).getTime();
    const after = goal || !isSameDay ? settleRule(placed, goal) : placed;
    const { moves, patches } =
        kept && isSeriesMove(master, after)
            ? seriesMoves(series, yields, after, {
                  move,
                  along: kept.along,
                  picked: goal && { goal, shown: new Date(dayOf(was)) },
              })
            : { moves: new Map<string, string | null>(), patches: new Map<string, EventPatch>() };
    const attendees = typed.data?.attendees;
    const patch = {
        ...moved({ ...typed, ...after, timezone: timezone ?? typed.timezone }, stored),
        rrule: after.rrule !== stored.rrule ? after.rrule : undefined,
        data: typed.data && { ...typed.data, attendees: attendees && seriesGuests(master, date, attendees) },
    };
    const edits: Edits = new Map([[null, { kind: 'patch', patch, ctx, moves: new Map([...dropped, ...moves]) }]]);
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

// The day a picked rule gives the opened date: the one its series gives it when the rule names that, else the first the
// rule names from the day the date shows on, since the user may have moved it by hand before.
function goalOf(picked: string, slot: Date, shown: Date): Date {
    return firstFrom(picked, slot).getTime() === slot.getTime() ? slot : firstFrom(picked, shown);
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
