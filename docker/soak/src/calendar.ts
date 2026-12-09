// The soak's Calendar domain. Each user creates single and daily events in their default calendar, renames them with
// the etag they last got, deletes them and invites one or two other users, who get a linked copy pushed into their own
// default calendar. The beliefs keep each event's title, etag and guests, and when its last message to each guest left.
// The final check lists each user's events and copies and compares them with the beliefs.

import type { CanaryToken, Domain, OpSpec, Problem, Run, User, Window } from './lib';
import { canaryToken, isTolerated, judge, persisted, RELAY_LOST, said, say, UNCERTAIN } from './lib';

// What the last write to one guest should have left, a copy or none after a removal or a delete, and when its answer
// came, after which the home relay pushes it.
type Copy = { at: number; live: boolean };

export type Belief = {
    owner: number;
    marker: string;
    calendarId: string;
    recurring: boolean;
    id: string | null;
    title: string;
    etag: string;
    live: boolean;
    guests: number[];
    copies: Record<number, Copy>;
    // An op on it got no clear answer, so the final check accepts any title and its copies either way.
    uncertain?: boolean;
    // That op was a create or a delete, so the event may be missing too.
    mayBeGone?: boolean;
};

// One occurrence as a range read lists it; a copy names its organizer's event.
export type Listed = { id: string; title: string; etag: string; organizerEventId: string | null };

const OCCURRENCES = 3;
const RANGE = { from: Date.UTC(2030, 0, 1) / 1000, to: Date.UTC(2030, 2, 1) / 1000 };
const DAY_MS = 86_400_000;
const COPY_SETTLE_MS = 60_000;
// How long after its answer a write's push to its guests may still be on its way.
const RELAY_SLACK_MS = 10_000;

export function calendarMarkerOf(title: string): string | undefined {
    return title.match(/\bevt-u\d+-\d+\b/)?.[0];
}

export function newEvent(owner: number, marker: string, calendarId: string, recurring: boolean): Belief {
    const title = `${marker} r0`;
    return { owner, marker, calendarId, recurring, id: null, title, etag: '', live: true, guests: [], copies: {} };
}

// Every guest the write reached, before or after it, now expects what this write sent them.
export function wrote(
    belief: Belief,
    at: number,
    change: Partial<Pick<Belief, 'id' | 'title' | 'etag' | 'live' | 'guests'>>,
): void {
    const before = belief.guests;
    Object.assign(belief, change);
    for (const guest of new Set([...before, ...belief.guests])) {
        belief.copies[guest] = { at, live: belief.live && belief.guests.includes(guest) };
    }
}

// The relay keeps no queue and a graceful restart drains its pushes, so only a kill can lose one.
function pushKilled(copy: Copy, windows: readonly Window[]): boolean {
    return windows.some((w) => w.kind === 'kill' && copy.at <= w.back && copy.at + RELAY_SLACK_MS >= w.start);
}

export function compareCalendar(
    user: number,
    beliefs: readonly Belief[],
    listed: readonly Listed[],
    windows: readonly Window[],
): Problem[] {
    const problems: Problem[] = [];
    const add = (what: string, detail: string) => problems.push({ what, detail: `u${user} ${detail}` });
    const byMarker = Map.groupBy(listed, (l) => calendarMarkerOf(l.title));
    const found = (marker: string, copies: boolean) =>
        (byMarker.get(marker) ?? []).filter((l) => (l.organizerEventId !== null) === copies);
    for (const b of beliefs) {
        if (b.owner === user) {
            const here = found(b.marker, false);
            const ids = new Set(here.map((l) => l.id)).size;
            const want = b.recurring ? OCCURRENCES : 1;
            const [at] = here;
            let wrong: string | null = null;
            if (b.uncertain) {
                add(UNCERTAIN, `event ${b.marker}`);
                if (ids > 1 || (ids === 0 && !b.mayBeGone)) wrong = `listed as ${ids} events`;
            } else if (!b.live) wrong = here.length > 0 ? 'listed, believed deleted' : null;
            else if (ids !== 1) wrong = `listed as ${ids} events`;
            else if (here.length !== want) wrong = `has ${here.length} occurrences, believed ${want}`;
            else if (at.id !== b.id || at.title !== b.title || at.etag !== b.etag)
                wrong = `listed as "${at.title}" ${at.etag}, believed "${b.title}" ${b.etag}`;
            if (wrong) add('calendar events', `${b.marker} ${wrong}`);
        }
        const copy = b.copies[user];
        if (!copy) continue;
        const here = found(b.marker, true);
        const ids = new Set(here.map((l) => l.id)).size;
        let off: string | null = null;
        if (!copy.live) off = ids > 0 ? `copy of ${b.marker} listed, believed gone` : null;
        else if (ids !== 1) off = `${ids} copies of ${b.marker}`;
        else if (here[0].title !== b.title || here[0].organizerEventId !== b.id)
            off = `copy of ${b.marker} is "${here[0].title}", believed "${b.title}"`;
        if (ids <= 1 && off && pushKilled(copy, windows)) add(RELAY_LOST, off);
        else if (ids <= 1 && b.uncertain) add(UNCERTAIN, `copy of ${b.marker}`);
        else if (off) add('calendar copies', off);
    }
    const believed = new Map(beliefs.map((b) => [b.marker, b]));
    const strays = new Set<string>();
    for (const [marker, here] of byMarker) {
        if (marker === undefined) continue;
        const b = believed.get(marker);
        for (const l of here) {
            const known = b && (l.organizerEventId === null ? b.owner === user : user in b.copies);
            if (!known && !strays.has(l.id)) {
                strays.add(l.id);
                add('calendar events', `"${l.title}" listed, never believed`);
            }
        }
    }
    return problems;
}

type CalendarState = { counter: number; calendars: string[]; events: Record<string, Belief>; canaries: CanaryToken[] };

export function makeCalendar(run: Run): Domain {
    const { state, save } = persisted<CalendarState>(run, 'calendar', () => ({
        counter: 0,
        calendars: [],
        events: {},
        canaries: [],
    }));
    const calendar = (user: User) => user.api.calendar({ ownerId: user.id });
    const spec = (op: string, n = 1): OpSpec => ({ domain: 'calendar', op, from: Date.now(), n });
    const attendees = (guests: readonly number[]) =>
        guests.map((i) => ({ email: run.users[i].email, status: 'pending' as const, role: 'required' as const }));
    const others = (user: User) => run.users.filter((u) => u.i !== user.i).map((u) => u.i);
    const mine = (user: User) =>
        Object.values(state.events).filter(
            (b): b is Belief & { id: string } => b.owner === user.i && b.live && !b.uncertain && b.id !== null,
        );

    async function create(user: User, recurring: boolean): Promise<void> {
        const n = ++state.counter;
        const belief = newEvent(user.i, `evt-u${user.i}-${n}`, state.calendars[user.i], recurring);
        state.events[belief.marker] = belief;
        const guests = user.tools.rand() < 0.3 ? user.tools.sample(others(user), 1) : [];
        const start = RANGE.from * 1000 + (n % 40) * DAY_MS + 9 * 3_600_000;
        const op = spec(recurring ? 'create recurring' : 'create');
        const answer = await calendar(user)
            .calendars({ calId: belief.calendarId })
            .events.post({
                title: belief.title,
                startTime: new Date(start),
                endTime: new Date(start + 3_600_000),
                allDay: false,
                timezone: 'Europe/Amsterdam',
                rrule: recurring ? `FREQ=DAILY;COUNT=${OCCURRENCES}` : null,
                data: guests.length > 0 ? { attendees: attendees(guests) } : null,
            });
        const cls = await judge(run, user, op, answer);
        wrote(belief, Date.now(), { id: answer.data?.id ?? null, etag: answer.data?.etag ?? '', guests });
        belief.uncertain = cls !== 'ok' || answer.data === null;
        belief.mayBeGone = belief.uncertain;
    }

    // A rename or a new guest list, sent with the etag the last answer gave, which nobody else can have moved. A save
    // that changes nothing keeps its etag and tells no guest.
    async function edit(user: User, name: string, change: (b: Belief) => Pick<Belief, 'title' | 'guests'>) {
        const list = mine(user);
        if (list.length === 0) return;
        const b = user.tools.pick(list);
        const next = change(b);
        const op = spec(name, next.guests.length);
        const answer = await calendar(user)
            .calendars({ calId: b.calendarId })
            .events({ id: b.id })
            .put({ title: next.title, data: { attendees: attendees(next.guests) }, etag: b.etag });
        const cls = await judge(run, user, op, answer);
        if (cls !== 'ok' || answer.data === null) {
            wrote(b, Date.now(), next);
            b.uncertain = true;
        } else if (answer.data.etag !== b.etag) wrote(b, Date.now(), { ...next, etag: answer.data.etag });
    }

    async function remove(user: User): Promise<void> {
        const list = mine(user);
        if (list.length === 0) return;
        const b = user.tools.pick(list);
        const op = spec('delete');
        const answer = await calendar(user)
            .calendars({ calId: b.calendarId })
            .events({ id: b.id })
            .delete({}, { query: { etag: b.etag } });
        const cls = await judge(run, user, op, answer);
        wrote(b, Date.now(), { live: false });
        b.uncertain = cls !== 'ok';
        b.mayBeGone = b.uncertain;
    }

    async function listed(user: User): Promise<Listed[] | Problem> {
        const answer = await calendar(user)
            ['event-range']({ from: String(RANGE.from) })({ to: String(RANGE.to) })
            .get();
        if (answer.data === null)
            return { what: 'calendar list', detail: `u${user.i} → ${answer.status} ${await said(answer)}` };
        return answer.data.map((e) => ({
            id: e.id,
            title: e.title,
            etag: e.etag,
            organizerEventId: e.data?.organizerEventId ?? null,
        }));
    }

    // Copies arrive over the home relay after the organizer's answer, so a check waits for them with a bound.
    async function settled(user: User): Promise<Problem[]> {
        const deadline = Date.now() + COPY_SETTLE_MS;
        for (;;) {
            const found = await listed(user);
            const all = Array.isArray(found)
                ? compareCalendar(user.i, Object.values(state.events), found, run.windows)
                : [found];
            if (all.every(isTolerated) || Date.now() > deadline) return all;
            await Bun.sleep(5000);
        }
    }

    async function seed(): Promise<void> {
        for (const user of run.users) {
            const calendars = await calendar(user).calendars.get();
            const own = calendars.data?.find((c) => c.isDefault);
            if (!own)
                throw new Error(`u${user.i} has no default calendar: ${calendars.status} ${await said(calendars)}`);
            state.calendars[user.i] = own.id;
            const token = canaryToken(user);
            const canary = await calendar(user).calendars.post({ name: 'Canary' });
            if (canary.data === null) throw new Error(`u${user.i}'s canary calendar: ${await said(canary)}`);
            const calId = canary.data.id;
            const start = RANGE.from * 1000;
            const event = await calendar(user)
                .calendars({ calId })
                .events.post({
                    title: `[canary] ${token}`,
                    startTime: new Date(start),
                    endTime: new Date(start + DAY_MS),
                    allDay: true,
                });
            if (event.data === null) throw new Error(`u${user.i}'s canary event: ${await said(event)}`);
            const range = `event-range/${RANGE.from}/${RANGE.to}`;
            const paths = [
                `/calendar/${user.id}/calendars/${calId}/events/${event.data.id}`,
                `/calendar/${user.id}/calendars/${calId}/${range}`,
                `/calendar/${user.id}/${range}`,
            ];
            state.canaries.push({ token, owner: user.i, searchable: false, team: false, paths });
        }
        save();
        say(`calendar seeded: ${state.canaries.length} canary calendars`);
    }

    async function final(): Promise<Problem[]> {
        return (await Promise.all(run.users.map(settled))).flat();
    }

    return {
        name: 'calendar',
        weight: 15,
        seed,
        ops: [
            { name: 'create', weight: 25, run: (user) => create(user, false) },
            { name: 'create recurring', weight: 15, run: (user) => create(user, true) },
            {
                name: 'edit',
                weight: 25,
                run: (user) =>
                    edit(user, 'edit', (b) => ({ title: `${b.marker} r${user.tools.int(1, 1e6)}`, guests: b.guests })),
            },
            {
                name: 'invite',
                weight: 20,
                run: (user) =>
                    edit(user, 'invite', (b) => ({
                        title: b.title,
                        guests: user.tools.sample(others(user), user.tools.int(1, 2)),
                    })),
            },
            { name: 'delete', weight: 15, run: remove },
        ],
        canaryTokens: () => state.canaries,
        final,
        save,
    };
}
