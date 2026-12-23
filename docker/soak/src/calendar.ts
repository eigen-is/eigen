// The soak's Calendar domain. Each user creates single and daily events in their default calendar, renames them with
// the etag they last got, deletes them and invites one or two other users, who get a linked copy pushed into their own
// default calendar. Each user also shares a calendar with a ring neighbour, moves that share between levels, such as
// free-busy or write, and the neighbour reads it and adds events to it. The beliefs keep each event's title, etag and
// guests, and each share's access log. The final check lists each user's events and copies against the beliefs.

import { occurrencesOf } from '@workspace/lib/calendar/calendar-utils';
import type { EventInRange, FreeBusyBlock } from '@workspace/lib/types/calendar';
import type { AccessChange, CalendarLevel } from './access';
import { accessFor, endChange, mustChange, settleChanges, startChange } from './access';
import type { Belief, ListedEvent } from './calendar-beliefs';
import {
    compareCalendar,
    newEvent,
    OCCURRENCES,
    rangeProblem,
    settleSharedCreate,
    sharedWithMeProblem,
    wrote,
} from './calendar-beliefs';
import { must, said } from './client';
import type { CanaryToken, Domain, OpSpec, Problem, Run, User } from './harness';
import { canaryToken, isTolerated, judge, neighbours, persisted, poll, record, say } from './harness';

const RANGE = { from: Date.UTC(2030, 0, 1) / 1000, to: Date.UTC(2030, 2, 1) / 1000 };
const DAY_MS = 86_400_000;
const COPY_SETTLE_MS = 60_000;

// One user's calendar shared with its ring neighbour, the grantee, and the event holding its canary token.
type Share = {
    owner: number;
    grantee: number;
    calId: string;
    token: string;
    eventId: string;
    log: AccessChange<CalendarLevel>[];
};

type CalendarState = {
    counter: number;
    calendars: string[];
    events: Record<string, Belief>;
    canaries: CanaryToken[];
    shares: Share[];
};

const LEVELS = ['write', 'read', 'free-busy', 'none'] as const;
const SHARED_TITLE = '[shared]';

export function makeCalendar(run: Run): Domain {
    const { state, save } = persisted<CalendarState>(run, 'calendar', () => ({
        counter: 0,
        calendars: [],
        events: {},
        canaries: [],
        shares: [],
    }));
    const calendar = (user: User) => user.api.calendar({ ownerId: user.id });
    const spec = (op: string, n = 1): OpSpec => ({ domain: 'calendar', op, from: Date.now(), n });
    const attendees = (guests: readonly number[]) =>
        guests.map((i) => ({ email: run.users[i].email, status: 'pending' as const, role: 'required' as const }));
    const others = (user: User) => run.users.filter((u) => u.i !== user.i).map((u) => u.i);
    // Only the default calendar's events: those in a shared one keep the title their grantee read back.
    const mine = (user: User) =>
        Object.values(state.events).filter(
            (b): b is Belief & { id: string } =>
                b.owner === user.i &&
                b.calendarId === state.calendars[user.i] &&
                b.live &&
                !b.uncertain &&
                b.id !== null,
        );
    const sharedWith = (user: User) => state.shares.find((s) => s.grantee === user.i);
    const ownerOf = (share: Share) => run.users[share.owner];
    const shareTitle = (share: Share) => `${SHARED_TITLE} ${share.token}`;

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

    // The owner moves its grantee to another level, or to none, by sending the calendar's whole share list. A change
    // without a clear answer is settled first by the shares the calendar holds.
    async function reshare(user: User): Promise<void> {
        const share = state.shares.find((s) => s.owner === user.i);
        if (!share) return;
        if (!(await settleChanges(share.log, () => storedLevel(user, share)))) return;
        const level = user.tools.pick(LEVELS);
        const op = spec(`share ${level}`);
        const change = startChange(share.log, level);
        const shares = level === 'none' ? [] : [{ targetId: run.users[share.grantee].id, permission: level }];
        const answer = await calendar(user).calendars({ calId: share.calId }).put({ shares });
        endChange(change, await judge(run, user, op, answer));
    }

    async function storedLevel(user: User, share: Share): Promise<CalendarLevel | 'none' | null> {
        const op = spec('read shares');
        const answer = await calendar(user).calendars.get();
        if ((await judge(run, user, op, answer)) !== 'ok' || answer.data === null) return null;
        const shares = answer.data.find((c) => c.id === share.calId)?.shares ?? [];
        const grantee = run.users[share.grantee].id;
        return shares.find((s) => s.targetId === grantee)?.permission ?? 'none';
    }

    // The grantee reads the shared calendar's events and the owner's list of calendars shared with it.
    async function readShared(user: User): Promise<void> {
        const share = sharedWith(user);
        if (!share) return;
        const owner = user.api.calendar({ ownerId: ownerOf(share).id });
        const op = spec('read shared');
        const range = await owner
            .calendars({ calId: share.calId })
            ['event-range']({ from: String(RANGE.from) })({ to: String(RANGE.to) })
            .get();
        const level = accessFor(share.log, op, run.windows);
        const cls = await judge(run, user, op, range, level);
        if (cls === 'ok' && range.data !== null && level !== 'race' && level !== 'none') {
            const titles = Object.values(state.events)
                .filter((b) => b.calendarId === share.calId && b.live && !b.uncertain)
                .map((b) => b.title);
            const events: readonly (EventInRange | FreeBusyBlock)[] = range.data;
            const wrong = rangeProblem(level, events, [shareTitle(share), ...titles]);
            if (wrong) record(run, user, op, { status: range.status, ...wrong });
        }
        const listOp = spec('shared with me');
        const list = await owner['shared-with-me'].get();
        const now = accessFor(share.log, listOp, run.windows);
        if ((await judge(run, user, listOp, list)) === 'ok' && list.data !== null && now !== 'race') {
            const wrong = sharedWithMeProblem(now, list.data, share.calId);
            if (wrong) record(run, user, listOp, { status: list.status, ...wrong });
        }
    }

    // The grantee adds an event to the shared calendar, which only write allows; it is the owner's to check.
    async function createShared(user: User): Promise<void> {
        const share = sharedWith(user);
        if (!share) return;
        const n = ++state.counter;
        const belief = newEvent(share.owner, `evt-u${share.owner}-${n}`, share.calId, false);
        state.events[belief.marker] = belief;
        const start = RANGE.from * 1000 + (n % 40) * DAY_MS + 14 * 3_600_000;
        const op = spec('create shared');
        const answer = await user.api
            .calendar({ ownerId: ownerOf(share).id })
            .calendars({ calId: share.calId })
            .events.post({
                title: belief.title,
                startTime: new Date(start),
                endTime: new Date(start + 3_600_000),
                allDay: false,
            });
        const cls = await judge(run, user, op, answer, accessFor(share.log, op, run.windows, 'write'));
        settleSharedCreate(belief, cls, answer.data);
    }

    async function listEvents(user: User): Promise<ListedEvent[] | Problem> {
        const answer = await calendar(user)
            ['event-range']({ from: String(RANGE.from) })({ to: String(RANGE.to) })
            .get();
        if (answer.data === null)
            return { what: 'calendar list', detail: `u${user.i} → ${answer.status} ${await said(answer)}` };
        return occurrencesOf(answer.data).map((e) => ({
            id: e.id,
            title: e.title,
            etag: e.etag,
            organizerEventId: e.data?.organizerEventId ?? null,
        }));
    }

    // Copies arrive over the home relay after the organizer's answer, so a check waits for them with a bound.
    async function settled(user: User): Promise<Problem[]> {
        const compared = async () => {
            const found = await listEvents(user);
            return Array.isArray(found)
                ? compareCalendar(user.i, Object.values(state.events), found, run.windows)
                : [found];
        };
        return poll(Date.now() + COPY_SETTLE_MS, 5000, compared, (all) => all.every(isTolerated));
    }

    async function seed(): Promise<void> {
        for (const user of run.users) {
            const calendars = await must(`u${user.i}'s calendars`, calendar(user).calendars.get());
            const own = calendars.find((c) => c.isDefault);
            if (!own) throw new Error(`u${user.i} has no default calendar`);
            state.calendars[user.i] = own.id;
            const canary = await tokenCalendar(user, 'Canary', '[canary]');
            state.canaries.push(canaryOf(user.i, canary.calId, canary.eventId, canary.token));
            const [grantee] = neighbours(user.i, run.users.length);
            const shared = await tokenCalendar(user, 'Shared', SHARED_TITLE);
            const level = user.tools.pick(LEVELS.filter((l) => l !== 'none'));
            const shares = [{ targetId: run.users[grantee].id, permission: level }];
            const log: AccessChange<CalendarLevel>[] = [];
            await mustChange(log, level, `u${user.i} shares a calendar`, () =>
                calendar(user).calendars({ calId: shared.calId }).put({ shares }),
            );
            state.shares.push({ owner: user.i, grantee, ...shared, log });
        }
        save();
        say(`calendar seeded: ${state.canaries.length} canary calendars, ${state.shares.length} shared`);
    }

    // A new calendar of the user's holding one all-day event whose title carries a fresh canary token.
    async function tokenCalendar(user: User, name: string, prefix: string) {
        const token = canaryToken(user);
        const calId = (await must(`u${user.i}'s ${name} calendar`, calendar(user).calendars.post({ name }))).id;
        const start = RANGE.from * 1000;
        const event = await must(
            `u${user.i}'s ${name} event`,
            calendar(user)
                .calendars({ calId })
                .events.post({
                    title: `${prefix} ${token}`,
                    startTime: new Date(start),
                    endTime: new Date(start + DAY_MS),
                    allDay: true,
                }),
        );
        return { calId, eventId: event.id, token };
    }

    function canaryOf(owner: number, calId: string, eventId: string, token: string): CanaryToken {
        const { id } = run.users[owner];
        const range = `event-range/${RANGE.from}/${RANGE.to}`;
        const paths = [
            `/calendar/${id}/calendars/${calId}/events/${eventId}`,
            `/calendar/${id}/calendars/${calId}/${range}`,
            `/calendar/${id}/${range}`,
        ];
        return { token, owner, searchable: false, team: false, paths };
    }

    // Outside chaos, so each revoke holds, and the sweep then probes every shared calendar as a canary, once however
    // often the final check runs on a kept stack.
    async function revokeAll(): Promise<void> {
        await Promise.all(
            state.shares.map(async (share) => {
                const put = () => calendar(ownerOf(share)).calendars({ calId: share.calId }).put({ shares: [] });
                await mustChange(share.log, 'none', `u${share.owner} revokes ${share.calId}`, put);
                if (!state.canaries.some((c) => c.token === share.token))
                    state.canaries.push(canaryOf(share.owner, share.calId, share.eventId, share.token));
            }),
        );
        save();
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
            { name: 'share', weight: 5, run: reshare },
            { name: 'read shared', weight: 10, run: readShared },
            { name: 'create shared', weight: 5, run: createShared },
        ],
        canaryTokens: () => state.canaries,
        final,
        revokeAll,
        save,
    };
}
