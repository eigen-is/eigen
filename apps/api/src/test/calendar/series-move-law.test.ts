import { expect, test } from 'bun:test';
import { occurrenceDateToString } from '@workspace/lib/calendar/calendar-utils';
import { editSeries } from '../../lib/calendar/series-edit';
import { buildResource } from '../../lib/ical/ical-component';
import { computeOccurrenceTimes, DAY_MS, expandWallClock, fromWallClock } from '../../lib/ical/wall-clock';
import { seededRandom } from '../seeded-random';
import { seriesMaster } from '../series-test-helpers';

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
function drawAtRandom(seed: number, isSet: boolean) {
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
    const interval = 1 + below(2);
    const endless = `${rule};INTERVAL=${interval}`;
    const count = 2 + below(20);
    const until = at(datesOf(endless, at(start))[count - 1].occurrenceDate)
        .toISOString()
        .replace(/[-:]|\.\d+/g, '');
    const rrule = endless + pick(['', `;COUNT=${count}`, isSet ? '' : `;UNTIL=${allDay ? until.slice(0, 8) : until}`]);

    const endTime = new Date(at(start).getTime() + length);
    const master = seriesMaster({ startTime: at(start), endTime, allDay, rrule, timezone: zone });
    const old = datesOf(rrule, master.startTime).map((date) => date.occurrenceDate);
    const [opened, ...others] = [1, 2, 3, 4].map(() => old[below(Math.min(old.length, 20))]);
    const target = later(opened, pick([1, -1]) * (1 + below(40)));
    // Beside a set, an extra date is edited too, half the time on the day the opened one goes to.
    const extra = below(2) ? target : later(start, 1 + below(20));
    const typed = { startTime: at(target), endTime: new Date(at(target).getTime() + length) };
    const ctx = { now: new Date(0), actorIsOrganizer: true };
    const save = (keys: readonly string[]) => {
        const dates = keys.map((key) => ({
            ...master,
            ...computeOccurrenceTimes(master, key),
            id: key,
            rrule: null,
            parentEventId: master.id,
            recurrenceDate: key,
        }));
        return editSeries(buildResource([master]), { master, dates }, 'all', opened, typed, ctx).edits;
    };
    const about = `seed ${seed}: ${rrule} from ${start} in ${zone}, ${opened} to ${target}`;
    const edited = isSet ? [...others, extra] : others;
    return { about, steps, rrule, interval, start, old, opened, target, edited, master, at, datesOf, save };
}

function moveAtRandom(seed: number, isSet = false) {
    const { master, at, datesOf, save, ...drawn } = drawAtRandom(seed, isSet);
    const { rrule, opened } = drawn;
    const keys = [...new Set(isSet ? [opened, ...drawn.edited] : drawn.edited)];
    const edit = save(keys)?.get(null);
    if (edit?.kind !== 'patch') throw new Error('The save left the series alone');
    const moved = datesOf(edit.patch.rrule ?? rrule, edit.patch.startTime ?? master.startTime);
    const now = moved.map((date) => date.occurrenceDate);
    // The clock and the zone stay, so each date starts at the wall-clock time it had.
    expect(moved.map((date) => date.startTime)).toEqual(now.map(at));
    return { ...drawn, about: `${drawn.about}, edited ${keys}`, keys, now, moves: [...(edit.moves ?? [])] };
}

// The dates the moved series should have: each as many days on, or the new day of its month as many months on.
function datesAfter({ steps, rrule, interval, start, old, opened, target, now }: ReturnType<typeof moveAtRandom>) {
    if (steps === 'days') return old.map((key) => later(key, (Date.parse(target) - Date.parse(opened)) / DAY_MS));
    const along = monthOf(target) - monthOf(opened);
    const step = rrule.includes('YEARLY') ? 12 * interval : interval;
    const end = rrule.includes('UNTIL') && monthOf(old[old.length - 1]) + along;
    const dates: string[] = [];
    // Without an end the same number of dates, or more when the date the user moved would else fall after the last.
    const goesOn = (month: number) => (end ? month <= end : dates.length < old.length || !dates.includes(target));
    for (let month = monthOf(start) + along; goesOn(month); month += step) {
        if (steps === 'weekdays') {
            dates.push(now.find((date) => monthOf(date) === month) ?? `none in month ${month}`);
        } else if (dayOf(target) <= monthLength(month)) {
            dates.push(occurrenceDateToString(dateIn(month, dayOf(target))));
        }
    }
    return dates;
}

test.each([0, 50, 100, 150, 200])('a moved series keeps its dates and its edits: fifty seeds from %i', (from) => {
    for (let seed = from; seed < from + 50; seed++) {
        const drawn = moveAtRandom(seed);
        const { about, steps, old, opened, target, keys, now, moves } = drawn;
        expect({ about, now }).toEqual({ about, now: expect.arrayContaining([target]) });
        expect({ about, now }).toEqual({ about, now: datesAfter(drawn) });
        if (steps === 'weekdays') {
            const names = new Set(now.map(weekdayOf));
            const nths = Math.min(new Set(now.map(nthOf)).size, new Set(now.map(nthFromEnd)).size);
            expect({ about, names: names.size, nths }).toEqual({ about, names: 1, nths: 1 });
        }
        // An edited date goes along with its series, or goes when the series has no date in its month.
        const placeOf = (key: string) =>
            steps === 'days'
                ? now[old.indexOf(key)]
                : now.find((date) => monthOf(date) - monthOf(target) === monthOf(key) - monthOf(opened));
        expect({ about, moves }).toEqual({ about, moves: keys.map((key) => [key, placeOf(key) ?? null]) });
    }
});

test('a series of several days goes along by whole weeks, and every edited date with it', () => {
    for (let seed = 0; seed < 100; seed++) {
        const { about, rrule, old, opened, target, keys, now, moves } = moveAtRandom(seed, true);
        const days = (Date.parse(target) - Date.parse(opened)) / DAY_MS;
        const along = rrule.includes('WEEKLY') ? days - (days % 7) : 0;
        expect({ about, now }).toEqual({ about, now: old.map((key) => later(key, along)) });
        const went = new Map(moves);
        const places = keys.map((key) => (went.has(key) ? went.get(key) : key));
        // An extra date stays and keeps its day, so the opened date keeps its own key there.
        const extras = keys.filter((key) => !old.includes(key));
        const wanted = keys.map((key) => {
            const place = extras.includes(key) ? key : later(key, along);
            if (place === key || !extras.includes(place)) return place;
            return key === opened ? key : null;
        });
        expect({ about, places }).toEqual({ about, places: wanted });
    }
});

test('a date of several days without an edit of its own goes along by whole weeks, or its move is refused', () => {
    let along = 0;
    for (let seed = 0; seed < 200; seed++) {
        const { about, rrule, old, opened, target, edited, datesOf, save } = drawAtRandom(seed, true);
        const days = (Date.parse(target) - Date.parse(opened)) / DAY_MS;
        const move = () => save(edited.filter((key) => key !== opened))?.get(null);
        if (!rrule.includes('WEEKLY') || days % 7) {
            expect(move, about).toThrow('This event repeats on fixed days.');
            continue;
        }
        const edit = move();
        if (edit?.kind !== 'patch' || !edit.patch.startTime) throw new Error(`Nothing moved: ${about}`);
        const now = datesOf(edit.patch.rrule ?? rrule, edit.patch.startTime).map((date) => date.occurrenceDate);
        expect({ about, now }).toEqual({ about, now: old.map((key) => later(key, days)) });
        along++;
    }
    expect(along).toBeGreaterThan(0);
});
