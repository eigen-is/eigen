// The law of a picked repeat rule, on random series: the event follows the new rule from the date the user opened, and
// a date changed or deleted on its own stays where it is when the new rule has its day, and goes when it doesn't. The
// expected dates come from a day-by-day walk written here, which shares nothing with the code under test.

import { expect, test } from 'bun:test';
import { occurrenceDateToString } from '@workspace/lib/calendar/calendar-utils';
import type { CalendarEvent } from '@workspace/lib/types/calendar';
import { editSeries } from '../../lib/calendar/series-edit';
import { ApiError } from '../../lib/core/errors';
import { buildResource } from '../../lib/ical/ical-component';
import { DAY_MS, expandWallClock, fromWallClock } from '../../lib/ical/wall-clock';
import { seededRandom } from '../seeded-random';

const HOUR = 60 * 60 * 1000;
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const SHOWN = 40;
// A date moved by hand has two days, so the opened one is drawn like that most often.
const BY_HAND = ['moved by hand', 'moved by hand', 'moved by hand'] as const;

// Days are whole numbers counted from 1 January 1970, a Thursday.
type Rule = { freq: 'DAILY' | 'WEEKLY' | 'MONTHLY'; weekdays?: number[]; monthDay?: number; interval?: number };
type End = { count?: number; until?: number };

const dayFrom = (key: string) => Date.parse(key) / DAY_MS;
const keyOf = (day: number) => occurrenceDateToString(new Date(day * DAY_MS));
const weekdayOf = (day: number) => (day + 4) % 7;
const monthDayOf = (day: number) => new Date(day * DAY_MS).getUTCDate();
const monthOf = (day: number) => {
    const date = new Date(day * DAY_MS);
    return date.getUTCFullYear() * 12 + date.getUTCMonth();
};

function textOf({ freq, weekdays, monthDay, interval }: Rule, { count, until }: End): string {
    const parts = [`FREQ=${freq}`];
    if (interval) parts.push(`INTERVAL=${interval}`);
    if (weekdays) parts.push(`BYDAY=${weekdays.map((weekday) => WEEKDAYS[weekday]).join(',')}`);
    if (monthDay) parts.push(`BYMONTHDAY=${monthDay}`);
    if (count) parts.push(`COUNT=${count}`);
    if (until) parts.push(`UNTIL=${keyOf(until).replaceAll('-', '')}`);
    return parts.join(';');
}

// Whether a rule names a day, its interval and its end left out.
const names = ({ weekdays, monthDay }: Rule, day: number) =>
    (!weekdays || weekdays.includes(weekdayOf(day))) && (!monthDay || monthDay === monthDayOf(day));

// The day, the week from Monday or the month a day is in, which an interval counts.
function periodOf({ freq }: Rule, day: number): number {
    if (freq === 'MONTHLY') return monthOf(day);
    return freq === 'WEEKLY' ? Math.floor((day + 3) / 7) : day;
}

const isDate = (rule: Rule, anchor: number, day: number) =>
    names(rule, day) && (periodOf(rule, day) - periodOf(rule, anchor)) % (rule.interval ?? 1) === 0;

function firstDate(rule: Rule, anchor: number, from: number): number {
    let day = from;
    while (!isDate(rule, anchor, day)) day++;
    return day;
}

// Every date of a series up to `last`, and past it the first forty.
function datesOf(rule: Rule, { count = Infinity, until = Infinity }: End, start: number, last: number): number[] {
    const dates: number[] = [];
    for (let day = start; day <= until && dates.length < count && (day <= last || dates.length < SHOWN); day++) {
        if (isDate(rule, start, day)) dates.push(day);
    }
    return dates;
}

// A series with dates renamed, given a time of their own, moved by hand, cancelled or added, and the save that opens
// one of its dates, sometimes moves it, and picks another rule for all events.
function pickAtRandom(seed: number) {
    const random = seededRandom(seed);
    const below = (count: number) => Math.floor(random() * count);
    const pick = <T>(items: readonly T[]): T => items[below(items.length)];
    const eitherWay = (days: number) => pick([1, -1]) * (1 + below(days));
    const zone = pick([null, 'UTC', 'Europe/Amsterdam', 'America/New_York', 'Pacific/Auckland']);
    const allDay = zone === null;
    const clock = allDay ? 0 : pick([0, 4, 10, 19, 23]) * HOUR;
    const ownClock = allDay ? 0 : (clock + 12 * HOUR) % DAY_MS;
    const length = allDay ? DAY_MS : HOUR;
    const at = (day: number, time: number) => {
        const wall = new Date(day * DAY_MS + time);
        return allDay ? wall : fromWallClock(wall, zone);
    };
    const setWith = (weekday: number) =>
        [...new Set([weekday, below(7), (weekday + 1 + below(6)) % 7])].sort((a, b) => a - b);

    const drawnStart = dayFrom('2027-01-01') + below(420);
    const start = monthDayOf(drawnStart) > 28 ? drawnStart - 3 : drawnStart;
    const oldRule: Rule = {
        ...pick<Rule>([
            { freq: 'DAILY' },
            { freq: 'WEEKLY', weekdays: [weekdayOf(start)] },
            { freq: 'WEEKLY', weekdays: setWith(weekdayOf(start)) },
            { freq: 'MONTHLY', monthDay: monthDayOf(start) },
        ]),
        ...pick([{}, { interval: 2 }]),
    };
    const oldEnd: End = pick([{}, { count: 2 + below(29) }]);
    const early = datesOf(oldRule, oldEnd, start, start).slice(0, 20);

    // The opened date, as the series gave it and as the form shows it once the user moved it.
    const opened = below(4) ? pick(early) : start;
    const openedAs = pick(['plain', 'plain', 'renamed', 'own time', ...BY_HAND] as const);
    // The user leaves it there, or moves it by a few days or to the day of another date.
    const typed = pick([0, 0, eitherWay(10), pick(early) - opened]);
    const rowOf = (day: number, kind: 'plain' | 'renamed' | 'own time' | 'moved by hand' | 'cancelled' | 'extra') => ({
        day,
        kind,
        shown: kind === 'moved by hand' ? day + eitherWay(3) : day,
        time: kind === 'own time' ? ownClock : clock,
    });
    const openedRow = rowOf(opened, openedAs);
    // Its own day moved as far as the user typed, and the day the form shows: two days for a date moved by hand before.
    const ownDay = opened + typed;
    const target = openedRow.shown + typed;

    // An edited or deleted date is often on the day the opened one goes to.
    const heldDays = [ownDay, target, ...early.toSorted(() => random() - 0.5)].filter(
        (day, index, days) => early.includes(day) && day !== opened && days.indexOf(day) === index,
    );
    const rows = heldDays
        .slice(0, 2 + below(3))
        .map((day) => rowOf(day, pick(['renamed', 'own time', 'moved by hand', 'cancelled', 'cancelled'])));
    if (openedAs !== 'plain') rows.push(openedRow);
    const extra = below(2) && target >= start ? target : start + 1 + below(20);
    const isOld = new Set(datesOf(oldRule, oldEnd, start, extra));
    const hasExtra = below(3) === 0 && !isOld.has(extra);
    if (hasExtra) rows.push(rowOf(extra, 'extra'));

    // The rule a plain move leaves: one weekday or month day goes along with the date, any other rule stays.
    const keptRule: Rule = { ...oldRule };
    if (oldRule.weekdays?.length === 1) keptRule.weekdays = [weekdayOf(ownDay)];
    if (oldRule.monthDay) keptRule.monthDay = monthDayOf(ownDay);
    const isMove = (rule: Rule) => textOf(rule, {}) === textOf(keptRule, {});
    // The law names no place for these moves: an extra date in the way, and a set of weekdays moved by part of a week.
    // Each is drawn with another rule instead.
    const isClearMove = !hasExtra && (!oldRule.weekdays?.[1] || typed % 7 === 0);
    const weekday = weekdayOf(target);
    const others = [1, 2, 3, 4, 5, 6].map((days) => (weekday + days) % 7).toSorted(() => random() - 0.5);
    const candidates: Rule[] = [
        { freq: 'DAILY' },
        { freq: 'WEEKLY', weekdays: [weekday] },
        { freq: 'WEEKLY', weekdays: [weekday], interval: 2 },
        { freq: 'WEEKLY', weekdays: setWith(weekday) },
        { freq: 'WEEKLY', weekdays: others.slice(0, 2).sort((a, b) => a - b) },
        { freq: 'WEEKLY', weekdays: [1, 2, 3, 4, 5] },
    ];
    if (ownDay !== target) {
        const ownWeekday = weekdayOf(ownDay);
        candidates.push(
            { freq: 'WEEKLY', weekdays: [ownWeekday] },
            { freq: 'WEEKLY', weekdays: setWith(ownWeekday) },
            { freq: 'WEEKLY', weekdays: others.filter((other) => other !== ownWeekday).slice(0, 1) },
        );
    }
    for (const day of new Set([ownDay, target])) {
        if (monthDayOf(day) <= 28) candidates.push({ freq: 'MONTHLY', monthDay: monthDayOf(day) });
    }
    const isMoveDrawn = isClearMove && monthDayOf(ownDay) <= 28 && below(3) === 0;
    const rule = isMoveDrawn ? keptRule : pick(candidates.filter((candidate) => isClearMove || !isMove(candidate)));

    // The law: the opened date gets its own day when the new rule names it, else the day it shows on, else none. An
    // interval counts from there, and the series starts no later than that.
    const openedDay = isMove(rule) ? goesAlong(opened) : [ownDay, target].find((day) => names(rule, day));
    const anchor = openedDay ?? firstDate({ ...rule, interval: 1 }, target, target);
    const newStart = isMove(rule)
        ? goesAlong(start)
        : firstDate(rule, anchor, Math.min(anchor, opened === start ? ownDay : start));
    // The law leaves an end before the first date to another check when the opened date has no day, so it is not drawn.
    // Nor is the rule the series has, which is no pick. An end between the opened date's two days is drawn often.
    const between = Math.min(ownDay, target) + below(Math.abs(target - ownDay));
    const untils = [target - 20 + below(200), ...(ownDay === target ? [] : [between, between])];
    const ends: End[] = [
        {},
        { count: 2 + below(29) },
        ...untils.filter((until) => openedDay !== undefined || until >= newStart).map((until) => ({ until })),
    ];
    const oldText = textOf(oldRule, oldEnd);
    const end = pick(ends.filter((drawn) => textOf(rule, drawn) !== oldText));

    // Where a plain move takes a day: as many days on, or to the new day of its own month.
    function goesAlong(from: number): number {
        if (!oldRule.monthDay) return from + typed;
        const month = monthOf(from) + monthOf(ownDay) - monthOf(opened);
        return Date.UTC(Math.floor(month / 12), month % 12, monthDayOf(ownDay)) / DAY_MS;
    }

    const last = Math.max(ownDay, target, ...rows.map((row) => Math.max(row.day, goesAlong(row.day))));
    const dates = datesOf(rule, end, newStart, last);
    const typedClock = !allDay && below(4) === 0 ? 9 * HOUR : null;
    const typedStart = at(target, typedClock ?? openedRow.time);
    const about =
        `seed ${seed}: ${oldText} from ${keyOf(start)} in ${zone}, ${keyOf(opened)} (${openedAs}) to ${keyOf(target)}, ` +
        `picked ${textOf(rule, end)}, held ${rows.map((row) => `${keyOf(row.day)} ${row.kind}`).join(', ')}`;
    return {
        about,
        zone,
        start: at(start, clock),
        length,
        oldText,
        picked: textOf(rule, end),
        opened,
        openedDay,
        typedStart,
        rows: rows.map((row) => ({ ...row, startTime: at(row.shown, row.time) })),
        isMove: isMove(rule),
        dates,
        goesAlong,
        // The new series' time on a day.
        slotOf: (date: number) => at(date, typedClock ?? clock),
    };
}

type Drawn = ReturnType<typeof pickAtRandom>;

// The save through editSeries: what the series shows after it, where each held date ended and when it starts, or the
// status it was refused with.
function save({ zone, start, length, oldText, picked, opened, typedStart, rows }: Drawn) {
    const master: CalendarEvent = {
        id: 'series',
        calendarId: 'calendar',
        uid: 'series@eigen',
        etag: '',
        uri: 'series.ics',
        title: 'Series',
        description: null,
        location: null,
        startTime: start,
        endTime: new Date(start.getTime() + length),
        allDay: zone === null,
        rrule: oldText,
        timezone: zone,
        status: 'confirmed',
        visibility: 'public',
        availability: 'busy',
        sequence: 0,
        invitation: false,
        parentEventId: null,
        recurrenceDate: null,
        data: null,
        createByUserId: null,
        createdAt: start,
        updatedAt: start,
    };
    const dates = rows.map(
        ({ day, kind, startTime }): CalendarEvent => ({
            ...master,
            id: keyOf(day),
            title: kind === 'renamed' ? 'Renamed' : master.title,
            startTime,
            endTime: new Date(startTime.getTime() + length),
            rrule: null,
            status: kind === 'cancelled' ? 'cancelled' : 'confirmed',
            parentEventId: master.id,
            recurrenceDate: keyOf(day),
        }),
    );
    const patch = { startTime: typedStart, endTime: new Date(typedStart.getTime() + length), rrule: picked };
    const ctx = { now: new Date(0), actorIsOrganizer: true };
    try {
        const { edits } = editSeries(buildResource([master]), { master, dates }, 'all', keyOf(opened), patch, ctx);
        const edit = edits?.get(null);
        if (edit?.kind !== 'patch') throw new Error('The save left the series alone');
        const first = edit.patch.startTime ?? start;
        const from = new Date(first.getTime() - DAY_MS);
        const to = new Date('2180-01-01T00:00:00Z');
        const held = rows.map(({ day, kind, startTime }) => {
            const key = keyOf(day);
            const own = edits?.get(key);
            return {
                key,
                kind,
                place: edit.moves?.has(key) ? (edit.moves.get(key) ?? null) : key,
                startTime: (own?.kind === 'patch' && own.patch.startTime) || startTime,
            };
        });
        return { status: 200, shown: expandWallClock(edit.patch.rrule ?? oldText, first, zone, from, to, SHOWN), held };
    } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        return { status: error.status, shown: [], held: [] };
    }
}

// The day each held date is under after the save, or null when it goes.
function placeOf({ isMove, goesAlong, opened, openedDay, dates, rows }: Drawn, row: Drawn['rows'][number]) {
    const ifShown = (day: number) => (dates.includes(day) ? keyOf(day) : null);
    if (isMove) return ifShown(goesAlong(row.day));
    // An edited date already on the opened date's new day keeps it, and a deletion there makes way.
    const inTheWay = openedDay === opened ? undefined : rows.find(({ day }) => day === openedDay);
    if (row === inTheWay && row.kind === 'cancelled') return null;
    const isFree = !inTheWay || inTheWay.kind === 'cancelled';
    if (row.day === opened && openedDay !== undefined && isFree) return keyOf(openedDay);
    return row.kind === 'extra' ? keyOf(row.day) : ifShown(row.day);
}

test.each([0, 50, 100, 150, 200, 250, 300, 350, 400, 450, 500, 550])(
    'a picked rule counts from the opened date and leaves every other edited date where it is: fifty seeds from %i',
    (from) => {
        for (let seed = from; seed < from + 50; seed++) {
            const drawn = pickAtRandom(seed);
            const { about, isMove, opened, openedDay, typedStart, dates, rows, slotOf } = drawn;
            const { status, shown, held } = save(drawn);
            // A rule that ends before the opened date's own new day is refused, whatever day the form shows, and no other.
            const isRefused = openedDay !== undefined && !dates.includes(openedDay);
            expect(status, about).toBe(isRefused ? 400 : 200);
            if (isRefused) continue;

            const wanted = dates.slice(0, SHOWN);
            expect(
                shown.map((date) => date.occurrenceDate),
                about,
            ).toEqual(wanted.map(keyOf));
            expect(
                shown.map((date) => date.startTime),
                about,
            ).toEqual(wanted.map(slotOf));

            const taken = held.flatMap(({ place }) => place ?? []);
            expect(taken, about).toEqual([...new Set(taken)]);
            const places = held.map(({ key, kind, place }) => ({ key, kind, place }));
            expect(places, about).toEqual(
                rows.map((row) => ({ key: keyOf(row.day), kind: row.kind, place: placeOf(drawn, row) })),
            );
            if (isMove) continue;

            const stays = held.flatMap(({ key, kind, place, startTime }, index) => {
                const row = rows[index];
                if (place === null || kind === 'cancelled') return [];
                if (row.day === opened) {
                    // The law doesn't say where it shows when the same save moves it and it keeps its old day.
                    const isPlaced = openedDay !== undefined && place === keyOf(openedDay);
                    const isUnsaid = !isPlaced && typedStart.getTime() !== row.startTime.getTime();
                    return isUnsaid ? [] : { key, startTime, wanted: typedStart };
                }
                return { key, startTime, wanted: kind === 'renamed' ? slotOf(row.day) : row.startTime };
            });
            expect(
                stays.map(({ key, startTime }) => [key, startTime]),
                about,
            ).toEqual(stays.map(({ key, wanted }) => [key, wanted]));
        }
    },
);
