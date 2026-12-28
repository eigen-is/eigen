import { expect, test } from 'bun:test';
import { occurrenceDateToString } from '@workspace/lib/calendar/calendar-utils';
import type { CalendarEvent } from '@workspace/lib/types/calendar';
import { editSeries } from '../../lib/calendar/series-edit';
import { buildResource } from '../../lib/ical/ical-component';
import { computeOccurrenceTimes, DAY_MS, expandWallClock, fromWallClock } from '../../lib/ical/wall-clock';

const HOUR = 60 * 60 * 1000;
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

// The same draws on every machine, so a failing seed repeats.
function drawsFrom(seed: number): (below: number) => number {
    let state = seed;
    return (below) => {
        state = (state + 0x6d2b79f5) | 0;
        let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
        mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
        return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
    };
}

const later = (key: string, days: number) => occurrenceDateToString(new Date(Date.parse(key) + days * DAY_MS));
const monthOf = (key: string) => Number(key.slice(0, 4)) * 12 + Number(key.slice(5, 7));
const dayOf = (key: string) => Number(key.slice(8));
const weekdayOf = (key: string) => WEEKDAYS[new Date(key).getUTCDay()];
// Months count from the year 0, so two of them subtract.
const dateIn = (month: number, day: number) => new Date(Date.UTC(Math.floor((month - 1) / 12), (month - 1) % 12, day));
const monthLength = (month: number) => dateIn(month + 1, 0).getUTCDate();
// Which of its month's weekdays a day is, from the start or from the end.
const nthOf = (key: string) => Math.ceil(dayOf(key) / 7);
const nthFromEnd = (key: string) => Math.ceil((monthLength(monthOf(key)) - dayOf(key) + 1) / 7);

// A series that names one day of its day, week, month or year, with a random end, zone and three edited dates, and the
// save that moves one of its dates up to six weeks either way for all events.
function moveAtRandom(seed: number) {
    const below = drawsFrom(seed);
    const pick = <T>(items: readonly T[]): T => items[below(items.length)];
    const zone = pick([null, 'UTC', 'Europe/Amsterdam', 'America/New_York', 'Pacific/Auckland']);
    const allDay = zone === null;
    const clock = allDay ? 0 : pick([0, 4, 10, 19, 23]) * HOUR;
    const length = allDay ? DAY_MS : HOUR;
    const at = (key: string) => {
        const wall = new Date(Date.parse(key) + clock);
        return allDay ? wall : fromWallClock(wall, zone);
    };
    // Sixty dates, or every one of a rule with fewer.
    const datesOf = (rrule: string, first: Date) =>
        expandWallClock(rrule, first, zone, new Date(first.getTime() - DAY_MS), new Date('2180-01-01T00:00:00Z'), 60);

    const start = later('2027-01-01', below(420));
    const [month, day, weekday] = [Number(start.slice(5, 7)), dayOf(start), weekdayOf(start)];
    const nth = nthFromEnd(start) === 1 && (nthOf(start) === 5 || below(2)) ? -1 : nthOf(start);
    const [steps, rule] = pick([
        ['days', 'FREQ=DAILY'],
        ['days', `FREQ=WEEKLY;BYDAY=${weekday}`],
        ['month days', `FREQ=MONTHLY;BYMONTHDAY=${day}`],
        ['month days', 'FREQ=MONTHLY'],
        ['month days', `FREQ=YEARLY;BYMONTH=${month};BYMONTHDAY=${day}`],
        ['month days', 'FREQ=YEARLY'],
        ['weekdays', `FREQ=MONTHLY;BYDAY=${nth}${weekday}`],
        ['weekdays', `FREQ=MONTHLY;BYDAY=${weekday};BYSETPOS=${nth}`],
        ['weekdays', `FREQ=YEARLY;BYMONTH=${month};BYDAY=${nth}${weekday}`],
    ] as const);
    const endless = `${rule};INTERVAL=${1 + below(2)}`;
    const count = 2 + below(20);
    const until = at(datesOf(endless, at(start))[count - 1].occurrenceDate)
        .toISOString()
        .replace(/[-:]|\.\d+/g, '');
    const rrule = endless + pick(['', `;COUNT=${count}`, `;UNTIL=${allDay ? until.slice(0, 8) : until}`]);

    const master: CalendarEvent = {
        id: 'series',
        calendarId: 'calendar',
        uid: 'series@eigen',
        etag: '',
        uri: 'series.ics',
        title: 'Series',
        description: null,
        location: null,
        startTime: at(start),
        endTime: new Date(at(start).getTime() + length),
        allDay,
        rrule,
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
        createdAt: at(start),
        updatedAt: at(start),
    };
    const old = datesOf(rrule, master.startTime).map((date) => date.occurrenceDate);
    const [opened, ...edited] = [1, 2, 3, 4].map(() => old[below(Math.min(old.length, 20))]);
    const dates = [...new Set(edited)].map((key) => ({
        ...master,
        ...computeOccurrenceTimes(master, key),
        id: key,
        rrule: null,
        parentEventId: master.id,
        recurrenceDate: key,
    }));
    const target = later(opened, pick([1, -1]) * (1 + below(40)));
    const typed = { startTime: at(target), endTime: new Date(at(target).getTime() + length) };
    const ctx = { now: new Date(0), actorIsOrganizer: true };
    const { edits } = editSeries(buildResource([master]), { master, dates }, 'all', opened, typed, ctx);
    const edit = edits?.get(null);
    if (edit?.kind !== 'patch') throw new Error('The save left the series alone');
    const moved = datesOf(edit.patch.rrule ?? rrule, edit.patch.startTime ?? master.startTime);
    return { steps, rrule, start, zone, old, opened, target, dates, moved, moves: edit.moves, at };
}

// Where a date of the old series goes: as many days on, or to the new day of its month as many months on.
function placeOf(key: string, { steps, opened, target, moved }: ReturnType<typeof moveAtRandom>): string | undefined {
    if (steps === 'days') return later(key, (Date.parse(target) - Date.parse(opened)) / DAY_MS);
    const month = monthOf(key) + monthOf(target) - monthOf(opened);
    if (steps === 'weekdays') return moved.map((date) => date.occurrenceDate).find((date) => monthOf(date) === month);
    return dayOf(target) <= monthLength(month) ? occurrenceDateToString(dateIn(month, dayOf(target))) : undefined;
}

const CHUNK = 50;

test.each([0, 1, 2, 3, 4])('a moved series keeps its dates and its edits: seeds from 50 x %i', (chunk) => {
    for (let seed = chunk * CHUNK; seed < (chunk + 1) * CHUNK; seed++) {
        const drawn = moveAtRandom(seed);
        const { steps, rrule, start, zone, old, opened, target, dates, moved, moves, at } = drawn;
        const about = `seed ${seed}: ${rrule} from ${start} in ${zone}, ${opened} to ${target}`;
        const now = moved.map((date) => date.occurrenceDate);
        expect({ about, starts: moved.map((date) => date.startTime) }).toEqual({ about, starts: now.map(at) });
        expect({ about, now }).toEqual({ about, now: expect.arrayContaining([target]) });
        const places = old.flatMap((key) => placeOf(key, drawn) ?? []);
        if (steps !== 'month days' || Math.max(dayOf(opened), dayOf(target)) <= 28) {
            expect({ about, now }).toEqual({ about, now: places });
        } else {
            // A month without the day has no date, so the same COUNT ends in another month, but never before the date
            // the user moved.
            const end = rrule.includes('UNTIL') ? '9999' : now[now.length - 1];
            const kept = places.filter((place) => place <= end);
            expect({ about, now }).toEqual({ about, now: expect.arrayContaining(kept) });
            if (rrule.includes('COUNT') && now[now.length - 1] !== target) {
                expect({ about, count: now.length }).toEqual({ about, count: old.length });
            }
        }
        if (steps === 'weekdays') {
            const names = new Set(now.map(weekdayOf));
            const nths = Math.min(new Set(now.map(nthOf)).size, new Set(now.map(nthFromEnd)).size);
            expect({ about, names: names.size, nths }).toEqual({ about, names: 1, nths: 1 });
        }
        // An edited date stays while its day is still a date of the series, and else goes along, unless that place is
        // taken by one that stayed.
        const staying = dates.map(({ recurrenceDate }) => recurrenceDate).filter((key) => now.includes(key));
        const goes = dates.map(({ recurrenceDate: key }): [string, string | null] => {
            const place = placeOf(key, drawn);
            if (staying.includes(key)) return [key, key];
            return [key, place && now.includes(place) && !staying.includes(place) ? place : null];
        });
        expect({ about, moves: [...(moves ?? [])] }).toEqual({ about, moves: goes });
    }
});
