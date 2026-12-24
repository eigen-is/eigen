import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FreeBusyBlock, SharedWithMeCalendar } from '@workspace/lib/types/calendar';
import type { AccessChange, CalendarLevel } from '../access';
import { expectedAccess } from '../access';
import { makeCalendar } from '../calendar';
import type { Belief, ListedEvent } from '../calendar-beliefs';
import {
    calendarMarkerOf,
    compareCalendar,
    newEvent,
    rangeProblem,
    settleSharedCreate,
    sharedWithMeProblem,
    wrote,
} from '../calendar-beliefs';
import type { Window } from '../harness';
import { isTolerated } from '../harness';
import { fakeRun } from './fake';

const restart: Window = { kind: 'restart', start: 50_000, back: 55_000, end: 60_000 };
const kill: Window = { kind: 'kill', start: 80_000, back: 85_000, end: 90_000 };
const windows = [restart, kill];
const calm = 100;

function event(recurring = false): Belief {
    const belief = newEvent(0, 'evt-u0-1', 'cal0', recurring);
    wrote(belief, calm, { id: 'e1', etag: 'tag1' });
    return belief;
}
const own = (b: Belief, n = 1): ListedEvent[] =>
    Array.from({ length: n }, () => ({ id: b.id ?? '', title: b.title, etag: b.etag, organizerEventId: null }));
const copy = (b: Belief, title = b.title): ListedEvent => ({ id: 'c1', title, etag: 'x', organizerEventId: b.id });
const whats = (problems: readonly { what: string }[]) => problems.map((p) => p.what);

test("the final check reads a user's events over the API and finds them as believed", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'soak-calendar-test-'));
    const belief = event();
    const state = {
        counter: 1,
        calendars: ['c0', 'c1'],
        events: { [belief.marker]: belief },
        canaries: [],
        shares: [],
    };
    writeFileSync(join(dir, 'calendar.json'), JSON.stringify(state));
    const startTime = new Date(Date.UTC(2030, 0, 5));
    const stored = {
        id: belief.id,
        title: belief.title,
        etag: belief.etag,
        data: null,
        startTime,
        endTime: new Date(startTime.getTime() + 3_600_000),
        dates: [{ startTime, occurrenceDate: '2030-01-05' }],
    };
    const { run, stop } = fakeRun(dir, (request) =>
        Response.json(new URL(request.url).pathname.startsWith('/calendar/u0/') ? [stored] : []),
    );
    const problems = await makeCalendar(run).final();
    stop();
    rmSync(dir, { recursive: true, force: true });
    expect(problems).toEqual([]);
});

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
    const stray: ListedEvent = { id: 'z', title: 'evt-u0-9 r0', etag: 't', organizerEventId: null };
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

const block: FreeBusyBlock = { startTime: new Date(0), endTime: new Date(1), allDay: true, status: 'confirmed' };
const token = '[shared] cnry0123456789abcdef';

test('a free-busy read shows blocks; any title or token in it is a LEAK', () => {
    expect(rangeProblem('free-busy', [block, block], [token])).toBeNull();
    expect(rangeProblem('free-busy', [{ title: token }], [])?.cls).toBe('LEAK');
    expect(rangeProblem('free-busy', [{ title: 'evt-u0-4 r0' }], [])?.cls).toBe('LEAK');
});

test('a read or write read lists every believed title, else FAIL_OUTCOME', () => {
    const titles = [token, 'evt-u0-4 r0'];
    for (const level of ['read', 'write'] as const) {
        expect(rangeProblem(level, [{ title: 'evt-u0-4 r0' }, { title: token }], titles)).toBeNull();
        expect(rangeProblem(level, [{ title: token }], titles)?.cls).toBe('FAIL_OUTCOME');
        expect(rangeProblem(level, [block], [token])?.cls).toBe('FAIL_OUTCOME');
    }
});

test('shared-with-me lists the calendar at its level, and never once it is revoked', () => {
    const entry: SharedWithMeCalendar = { calendarId: 'cal1', name: 'Shared', color: 'x', permission: 'read' };
    expect(sharedWithMeProblem('read', [entry], 'cal1')).toBeNull();
    expect(sharedWithMeProblem('write', [entry], 'cal1')?.cls).toBe('FAIL_OUTCOME');
    expect(sharedWithMeProblem('free-busy', [], 'cal1')?.cls).toBe('FAIL_OUTCOME');
    expect(sharedWithMeProblem('none', [], 'cal1')).toBeNull();
    expect(sharedWithMeProblem('none', [{ ...entry, calendarId: 'other' }], 'cal1')).toBeNull();
    expect(sharedWithMeProblem('none', [entry], 'cal1')?.cls).toBe('LEAK');
});

test("a grantee's event in a shared calendar is its owner's: made, refused or uncertain", () => {
    const made = newEvent(0, 'evt-u0-5', 'cal1', false);
    settleSharedCreate(made, 'ok', { id: 'e5', etag: 't5' });
    expect(compareCalendar(0, [made], own(made), windows)).toEqual([]);
    expect(compareCalendar(1, [made], [], windows)).toEqual([]);
    const refused = newEvent(0, 'evt-u0-6', 'cal1', false);
    settleSharedCreate(refused, 'refused', null);
    expect(refused.uncertain).toBeUndefined();
    expect(compareCalendar(0, [refused], [], windows)).toEqual([]);
    const stray: ListedEvent = { id: 'e6', title: refused.title, etag: 't', organizerEventId: null };
    expect(whats(compareCalendar(0, [refused], [stray], windows))).toEqual(['calendar events']);
    for (const cls of ['ACCESS_RACE', 'chaos', 'FAIL_5XX'] as const) {
        const raced = newEvent(0, 'evt-u0-7', 'cal1', false);
        settleSharedCreate(raced, cls, null);
        expect(whats(compareCalendar(0, [raced], [], windows))).toEqual(['uncertain']);
    }
});

test('the revoke makes each shared calendar a canary, once however often the final check runs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'soak-calendar-test-'));
    const log = [{ from: 1, to: 2, level: 'read' }];
    const share = { owner: 0, grantee: 1, calId: 'sc0', token: 'cnry0a1b2c3d4e5f6a7b', eventId: 'e0', log };
    const state = { counter: 0, calendars: ['c0', 'c1'], events: {}, canaries: [], shares: [share] };
    writeFileSync(join(dir, 'calendar.json'), JSON.stringify(state));
    const { run, stop } = fakeRun(dir, () => Response.json({ id: 'sc0' }));
    await makeCalendar(run).revokeAll?.();
    const again = makeCalendar(run);
    await again.revokeAll?.();
    stop();
    rmSync(dir, { recursive: true, force: true });
    expect(again.canaryTokens().map((canary) => canary.token)).toEqual([share.token]);
});

test("after a reshare without a clear answer the owner reads the calendar's shares first, which settle it", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'soak-calendar-test-'));
    const log: AccessChange<CalendarLevel>[] = [
        { from: 1, to: 2, level: 'read' },
        { from: 3, to: 4, level: 'unknown' },
    ];
    const share = { owner: 0, grantee: 1, calId: 'sc0', token: 'cnry0a1b2c3d4e5f6a7b', eventId: 'e0', log };
    const state = { counter: 0, calendars: ['c0', 'c1'], events: {}, canaries: [], shares: [share] };
    writeFileSync(join(dir, 'calendar.json'), JSON.stringify(state));
    const seen: string[] = [];
    const stored = { id: 'sc0', isDefault: false, shares: [{ targetId: 'u1', permission: 'write' }] };
    const { run, stop } = fakeRun(dir, (request) => {
        seen.push(`${request.method} ${new URL(request.url).pathname}`);
        return Response.json(request.method === 'GET' ? [stored] : { id: 'sc0' });
    });
    const chaos: Window = { kind: 'restart', start: 3, back: 4, end: Date.now() + 60_000 };
    run.windows = [chaos];
    const calendar = makeCalendar(run);
    await calendar.ops.find((o) => o.name === 'share')?.run(run.users[0]);
    calendar.save();
    stop();
    const saved: AccessChange<CalendarLevel>[] = JSON.parse(readFileSync(join(dir, 'calendar.json'), 'utf8')).shares[0]
        .log;
    rmSync(dir, { recursive: true, force: true });
    expect(seen).toEqual(['GET /calendar/u0/calendars', 'PUT /calendar/u0/calendars/sc0']);
    const settledAt = saved[1].to;
    expect(expectedAccess(saved.slice(0, 2), { from: settledAt + 1, to: settledAt + 1 }, run.windows)).toBe('write');
});
