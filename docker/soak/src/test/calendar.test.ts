import { expect, test } from 'bun:test';
import type { Belief, Listed } from '../calendar';
import { calendarMarkerOf, compareCalendar, newEvent, wrote } from '../calendar';
import type { Window } from '../lib';
import { isTolerated } from '../lib';

const restart: Window = { kind: 'restart', start: 50_000, back: 55_000, end: 60_000 };
const kill: Window = { kind: 'kill', start: 80_000, back: 85_000, end: 90_000 };
const windows = [restart, kill];
const calm = 100;

function event(recurring = false): Belief {
    const belief = newEvent(0, 'evt-u0-1', 'cal0', recurring);
    wrote(belief, calm, { id: 'e1', etag: 'tag1' });
    return belief;
}
const own = (b: Belief, n = 1): Listed[] =>
    Array.from({ length: n }, () => ({ id: b.id ?? '', title: b.title, etag: b.etag, organizerEventId: null }));
const copy = (b: Belief, title = b.title): Listed => ({ id: 'c1', title, etag: 'x', organizerEventId: b.id });
const whats = (problems: readonly { what: string }[]) => problems.map((p) => p.what);

test('a marker sits in the title', () => {
    expect(calendarMarkerOf('evt-u3-57 r2')).toBe('evt-u3-57');
    expect(calendarMarkerOf('[canary] cnry0a1b')).toBeUndefined();
});

test('a created single event is listed once with its title and etag', () => {
    const b = event();
    expect(b.title).toBe('evt-u0-1 r0');
    expect(compareCalendar(0, [b], own(b), windows)).toEqual([]);
    expect(whats(compareCalendar(0, [b], [], windows))).toEqual(['calendar events']);
    expect(whats(compareCalendar(0, [b], [...own(b), { ...own(b)[0], id: 'e2' }], windows))).toEqual([
        'calendar events',
    ]);
});

test('an edit moves the title and the etag the check expects', () => {
    const b = event();
    const before = own(b);
    wrote(b, calm, { title: 'evt-u0-1 r1', etag: 'tag2' });
    expect(compareCalendar(0, [b], own(b), windows)).toEqual([]);
    expect(compareCalendar(0, [b], before, windows)[0].detail).toContain('believed');
});

test('a recurring event is listed once per occurrence', () => {
    const b = event(true);
    expect(compareCalendar(0, [b], own(b, 3), windows)).toEqual([]);
    expect(whats(compareCalendar(0, [b], own(b, 1), windows))).toEqual(['calendar events']);
});

test('a deleted event is gone, and an event nobody believes is named', () => {
    const b = event();
    const listed = own(b);
    wrote(b, calm, { live: false });
    expect(compareCalendar(0, [b], [], windows)).toEqual([]);
    expect(whats(compareCalendar(0, [b], listed, windows))).toEqual(['calendar events']);
    const stray: Listed = { id: 'z', title: 'evt-u0-9 r0', etag: 't', organizerEventId: null };
    expect(compareCalendar(0, [], [stray], windows)[0].detail).toContain('never believed');
});

test('an invited user holds a copy that follows the last write, and a removed one holds none', () => {
    const b = event();
    wrote(b, calm, { guests: [1, 2], etag: 'tag2' });
    expect(compareCalendar(1, [b], [copy(b)], windows)).toEqual([]);
    wrote(b, calm, { guests: [2], title: 'evt-u0-1 r1', etag: 'tag3' });
    expect(compareCalendar(1, [b], [], windows)).toEqual([]);
    expect(compareCalendar(2, [b], [copy(b)], windows)).toEqual([]);
    expect(whats(compareCalendar(2, [b], [copy(b, 'evt-u0-1 r0')], windows))).toEqual(['calendar copies']);
    expect(whats(compareCalendar(2, [b], [], windows))).toEqual(['calendar copies']);
    wrote(b, calm, { live: false });
    expect(compareCalendar(2, [b], [], windows)).toEqual([]);
    expect(whats(compareCalendar(2, [b], [copy(b)], windows))).toEqual(['calendar copies']);
});

test('a copy whose push may have run into a kill is RELAY_LOST, tolerated, even after a 200', () => {
    const b = event();
    wrote(b, kill.start - 1000, { guests: [1], etag: 'tag2' });
    const missing = compareCalendar(1, [b], [], windows);
    expect(whats(missing)).toEqual(['RELAY_LOST']);
    expect(missing.every(isTolerated)).toBe(true);
    wrote(b, kill.back, { title: 'evt-u0-1 r1', etag: 'tag3' });
    expect(whats(compareCalendar(1, [b], [copy(b, 'evt-u0-1 r0')], windows))).toEqual(['RELAY_LOST']);
    wrote(b, kill.back + 1000, { guests: [], etag: 'tag4' });
    expect(whats(compareCalendar(1, [b], [copy(b, 'evt-u0-1 r1')], windows))).toEqual(['calendar copies']);
});

test('a restart drains its pushes, so a copy it lost fails, and so does one lost far from a kill', () => {
    const b = event();
    wrote(b, restart.start + 100, { guests: [1], etag: 'tag2' });
    expect(whats(compareCalendar(1, [b], [], windows))).toEqual(['calendar copies']);
    wrote(b, kill.start - 60_000, { title: 'evt-u0-1 r1', etag: 'tag3' });
    expect(whats(compareCalendar(1, [b], [copy(b, 'evt-u0-1 r0')], windows))).toEqual(['calendar copies']);
});

test('an uncertain edit leaves its event listed once in any title; its copy may be stale, never doubled', () => {
    const b = event();
    wrote(b, calm, { guests: [1] });
    b.uncertain = true;
    const problems = compareCalendar(0, [b], own(b), windows);
    expect(whats(problems)).toEqual(['uncertain']);
    expect(problems.every(isTolerated)).toBe(true);
    expect(whats(compareCalendar(0, [b], [{ ...own(b)[0], title: 'evt-u0-1 r9' }], windows))).toEqual(['uncertain']);
    expect(whats(compareCalendar(0, [b], [], windows))).toEqual(['uncertain', 'calendar events']);
    expect(whats(compareCalendar(1, [b], [], windows))).toEqual(['uncertain']);
    expect(whats(compareCalendar(1, [b], [copy(b)], windows))).toEqual(['uncertain']);
    expect(whats(compareCalendar(1, [b], [copy(b), { ...copy(b), id: 'c2' }], windows))).toEqual(['calendar copies']);
});

test('an uncertain write whose push may have run into a kill is RELAY_LOST, not uncertain', () => {
    const b = event();
    wrote(b, kill.start + 10, { guests: [1], etag: 'tag2' });
    b.uncertain = true;
    expect(whats(compareCalendar(1, [b], [], windows))).toEqual(['RELAY_LOST']);
});

test('an uncertain create or delete may leave its event missing', () => {
    const b = event();
    wrote(b, calm, { live: false });
    b.uncertain = true;
    b.mayBeGone = true;
    for (const listed of [[], own(b)]) expect(whats(compareCalendar(0, [b], listed, windows))).toEqual(['uncertain']);
});
