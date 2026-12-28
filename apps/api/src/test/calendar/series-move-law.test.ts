import { expect, test } from 'bun:test';
import { occurrenceDateToString } from '@workspace/lib/calendar/calendar-utils';
import type { CalendarEvent } from '@workspace/lib/types/calendar';
import { editSeries } from '../../lib/calendar/series-edit';
import { buildResource } from '../../lib/ical/ical-component';
import { computeOccurrenceTimes, DAY_MS, expandWallClock, fromWallClock } from '../../lib/ical/wall-clock';
import { seededRandom } from '../seeded-random';

const HOUR = 60 * 60 * 1000;
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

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

// A series that names one day of its day, week, month or year, or with `isSet` several days, with a random end, zone and
// three edited dates, and the save that moves one of its dates up to six weeks either way for all events.
function moveAtRandom(seed: number, isSet = false) {
    const random = seededRandom(seed);
    const below = (count: number) => Math.floor(random() * count);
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
    const other = later(start, 1 + below(6));
    const sets = [
        ['set', `FREQ=WEEKLY;BYDAY=${weekday},${weekdayOf(other)}`],
        ['set', `FREQ=MONTHLY;BYMONTHDAY=${day},${dayOf(other)}`],
    ] as const;
    const singles = [
        ['days', 'FREQ=DAILY'],
        ['days', `FREQ=WEEKLY;BYDAY=${weekday}`],
        ['month days', `FREQ=MONTHLY;BYMONTHDAY=${day}`],
        ['month days', 'FREQ=MONTHLY'],
        ['month days', `FREQ=YEARLY;BYMONTH=${month};BYMONTHDAY=${day}`],
        ['month days', 'FREQ=YEARLY'],
        ['weekdays', `FREQ=MONTHLY;BYDAY=${nth}${weekday}`],
        ['weekdays', `FREQ=MONTHLY;BYDAY=${weekday};BYSETPOS=${nth}`],
        ['weekdays', `FREQ=YEARLY;BYMONTH=${month};BYDAY=${nth}${weekday}`],
    ] as const;
    const [steps, rule] = isSet ? pick(sets) : pick(singles);
    const endless = `${rule};INTERVAL=${1 + below(2)}`;
    const count = 2 + below(20);
    const until = at(datesOf(endless, at(start))[count - 1].occurrenceDate)
        .toISOString()
        .replace(/[-:]|\.\d+/g, '');
    const rrule = endless + pick(['', `;COUNT=${count}`, isSet ? '' : `;UNTIL=${allDay ? until.slice(0, 8) : until}`]);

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
    // Beside a set, the opened date is edited too, and one edited date is no date of the rule.
    const extra = later(start, 1 + below(20));
    const keys = [...new Set(isSet ? [...edited, opened, extra] : edited)];
    const dates = keys.map((key) => ({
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
    const now = moved.map((date) => date.occurrenceDate);
    // The clock and the zone stay, so each date starts at the wall-clock time it had.
    expect(moved.map((date) => date.startTime)).toEqual(now.map(at));
    return { steps, rrule, start, zone, old, opened, target, keys, now, moves: [...(edit.moves ?? [])] };
}

// Where a date of the old series goes: as many days on, or to the new day of its month as many months on.
function placeOf(key: string, { steps, opened, target, now }: ReturnType<typeof moveAtRandom>): string | undefined {
    if (steps === 'days') return later(key, (Date.parse(target) - Date.parse(opened)) / DAY_MS);
    const month = monthOf(key) + monthOf(target) - monthOf(opened);
    if (steps === 'weekdays') return now.find((date) => monthOf(date) === month);
    return dayOf(target) <= monthLength(month) ? occurrenceDateToString(dateIn(month, dayOf(target))) : undefined;
}

test.each([0, 50, 100, 150, 200])('a moved series keeps its dates and its edits: fifty seeds from %i', (from) => {
    for (let seed = from; seed < from + 50; seed++) {
        const drawn = moveAtRandom(seed);
        const { steps, rrule, start, zone, old, opened, target, keys, now, moves } = drawn;
        const about = `seed ${seed}: ${rrule} from ${start} in ${zone}, ${opened} to ${target}`;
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
        // An edited date goes along with its series, or goes when the series has no such date.
        const goes = keys.map((key): [string, string | null] => {
            const place = placeOf(key, drawn);
            return [key, place && now.includes(place) ? place : null];
        });
        expect({ about, moves }).toEqual({ about, moves: goes });
    }
});

test('an edited date moved in a set of days is kept, and no two edited dates share a day', () => {
    // Seed 1974 takes the opened date onto the one that is no date of the rule.
    for (let seed = 1900; seed < 2000; seed++) {
        const { rrule, start, opened, target, keys, moves } = moveAtRandom(seed, true);
        const about = `seed ${seed}: ${rrule} from ${start}, ${opened} to ${target}, edited ${keys}`;
        const went = new Map(moves);
        const places = keys.flatMap((key) => (went.has(key) ? (went.get(key) ?? []) : [key]));
        expect({ about, days: new Set(places).size }).toEqual({ about, days: places.length });
        expect({ about, opened: went.get(opened) }).not.toEqual({ about, opened: null });
    }
});
