import { afterEach, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test';
import { teamOwnerId } from '@workspace/lib/types';
import type { CalendarEvent, CalendarItem } from '@workspace/lib/types/calendar';
import * as propagation from '../../lib/calendar/invite-propagation';
import { EVENT_MAX_BYTES } from '../../lib/calendar/resource-store';
import { getPublicConfig } from '../../lib/config/server-config';
import { getServerSettings, updateServerSettings } from '../../lib/config/server-settings';
import { getHome } from '../../lib/home/get-home';
import { sizeHome } from '../../lib/home/home-jobs';
import * as relay from '../../lib/home/home-relay';
import * as mailer from '../../lib/mailer/mailer';
import { storedEvents } from '../calendar-test-helpers';
import type { TestContext, TestUser } from '../setup';
import { addMember, assertJson, call, createTeam, eventually, findOrFail, freshUser, getTestContext } from '../setup';

const MB = 1024 * 1024;
const MAILED = 'mailed@else.test';
const DATE_GUEST = 'onedate@else.test';

// A calendar by its owner, as the route names it.
type Cal = { owner: string; id: string };

let ctx: TestContext;
let mover: TestUser;
let own: Cal;
let olivia: TestUser;
let oliviaCal: Cal;
let team: Cal;

beforeAll(async () => {
    ctx = await getTestContext();
    mover = await freshUser('Mover');
    own = { owner: mover.id, id: await defaultCalendarOf(mover) };
    ({ user: olivia, cal: oliviaCal } = await sharer('Olivia', 'write'));
    const teamId = await createTeam(ctx, getPublicConfig().orgId, `Move team ${crypto.randomUUID()}`);
    const owner = teamOwnerId(teamId);
    await assertJson(await call(ctx.alice.user, 'PUT', `/team/${owner}/settings`, { calendar: { enabled: true } }));
    await addMember(ctx, teamId, mover.id);
    await addMember(ctx, teamId, olivia.id);
    team = { owner, id: await defaultCalendarOf(mover, owner) };
    const shares = [{ targetId: `team_${teamId}`, permission: 'write' }];
    await assertJson(await call(ctx.alice.user, 'PUT', `/calendar/${owner}/calendars/${team.id}`, { shares }));
});

afterEach(() => mock.restore());

async function defaultCalendarOf(user: TestUser, ownerId = user.id): Promise<string> {
    const calendars = await assertJson<CalendarItem[]>(await call(user, 'GET', `/calendar/${ownerId}/calendars`));
    return findOrFail(calendars, (c) => c.isDefault).id;
}

// A person who shares their default calendar with the mover.
async function sharer(name: string, permission: 'read' | 'write'): Promise<{ user: TestUser; cal: Cal }> {
    const user = await freshUser(name);
    const cal = { owner: user.id, id: await defaultCalendarOf(user) };
    const shares = [{ targetId: mover.email, permission }];
    await assertJson(await call(user, 'PUT', `/calendar/${cal.owner}/calendars/${cal.id}`, { shares }));
    return { user, cal };
}

const eventsUrl = (cal: Cal) => `/calendar/${cal.owner}/calendars/${cal.id}/events`;

const guest = (email: string, ref?: string) => ({ email, ref, status: 'pending', role: 'required' });

// Four Mondays from 4 January 2027 at 09:00 UTC, written by `user`.
async function weekly(user: TestUser, cal: Cal, extra: object = {}): Promise<CalendarEvent> {
    return assertJson<CalendarEvent>(
        await call(user, 'POST', eventsUrl(cal), {
            title: 'Weekly',
            startTime: new Date('2027-01-04T09:00:00Z'),
            endTime: new Date('2027-01-04T10:00:00Z'),
            allDay: false,
            rrule: 'FREQ=WEEKLY;COUNT=4',
            timezone: 'UTC',
            ...extra,
        }),
    );
}

// The series with an edited, a moved and a cancelled date, and the etag it answers to after them.
async function editedSeries(user: TestUser, cal: Cal, extra: object = {}): Promise<CalendarEvent> {
    const series = await weekly(user, cal, extra);
    const url = `${eventsUrl(cal)}/${series.id}`;
    await assertJson(await call(user, 'PUT', url, { scope: 'this', occurrence: '2027-01-11', title: 'Edited' }));
    await assertJson(
        await call(user, 'PUT', url, {
            scope: 'this',
            occurrence: '2027-01-18',
            startTime: new Date('2027-01-18T11:00:00Z'),
            endTime: new Date('2027-01-18T12:00:00Z'),
        }),
    );
    expect((await call(user, 'DELETE', `${url}?scope=this&occurrence=2027-01-25`)).status).toBe(200);
    return assertJson<CalendarEvent>(await call(user, 'GET', url));
}

const move = (user: TestUser, from: Cal, id: string, body: object) =>
    call(user, 'PUT', `${eventsUrl(from)}/${id}/move`, body);

async function rowsOf(cal: Cal): Promise<CalendarEvent[]> {
    return storedEvents((await getHome(cal.owner)).calendar, cal.id);
}

// The rows of one series, each as its date, status, title and start, in the order of its dates.
async function seriesIn(cal: Cal, uid: string): Promise<string[]> {
    return (await rowsOf(cal))
        .filter((row) => row.uid === uid)
        .map((row) => {
            const at = row.startTime.toISOString().slice(11, 16);
            return `${row.recurrenceDate ?? 'series'} ${row.status} ${row.title} ${at}`;
        })
        .toSorted();
}

// The one series in `cal` that `uid` doesn't name, which a move to it made.
async function movedInto(cal: Cal, before: readonly CalendarEvent[]): Promise<CalendarEvent> {
    const known = new Set(before.map((row) => row.uid));
    return findOrFail(await rowsOf(cal), (row) => !known.has(row.uid) && !row.parentEventId);
}

// Spies on every message the writes send from here on. What it returns answers those since its last call, sorted, once
// every delivery the writes started is done: who, what, which date and which series, the one moved away (old) or the
// copy (new).
function listen(): (old: CalendarEvent) => Promise<string[]> {
    const mailed = spyOn(mailer, 'sendMail').mockResolvedValue(true);
    const relayed = spyOn(relay, 'pushToHomes').mockResolvedValue(undefined);
    const told = spyOn(propagation, 'tellGuests');
    return async (old) => {
        await Promise.all(told.mock.results.map((result) => result.value));
        const which = (id: string) => (id === old.uid || id === old.id ? 'old' : 'new');
        const mails = mailed.mock.calls.flatMap(([mail]) => {
            const text = String(mail.icalEvent?.content ?? '').replace(/\r\n[ \t]/g, '');
            const method = /^METHOD:(.*)$/m.exec(text)?.[1];
            const uid = /^UID:(.*)$/m.exec(text)?.[1] ?? '';
            const date = /^RRULE:/m.test(text) ? null : /^RECURRENCE-ID[^:]*:\d{4}(\d\d)(\d\d)/m.exec(text);
            return method
                ? [`${mail.to[0].address} ${method} ${date ? `${date[1]}-${date[2]}` : 'series'} ${which(uid)}`]
                : [];
        });
        const pushes = relayed.mock.calls.map(([to, message]) => {
            if (message.type === 'calendar:request') {
                const [first] = message.events;
                return `member REQUEST ${first.recurrenceDate?.slice(5) ?? 'series'} ${which(first.uid)}`;
            }
            if (message.type === 'calendar:rsvp')
                return `${[...to].join()} ${message.status} ${which(message.eventId)}`;
            if (message.type !== 'calendar:invitation-removal') return message.type;
            return `member CANCEL ${message.occurrence?.recurrenceDate.slice(5) ?? 'series'} ${which(message.orgEventId)}`;
        });
        mailed.mockClear();
        relayed.mockClear();
        told.mockClear();
        return [...mails, ...pushes].toSorted();
    };
}

describe('A move to a calendar of another owner', () => {
    test("a single event moves from a person's shared calendar to the mover's own", async () => {
        const event = await assertJson<CalendarEvent>(
            await call(mover, 'POST', eventsUrl(oliviaCal), {
                title: 'Lunch',
                startTime: new Date('2027-03-01T12:00:00Z'),
                endTime: new Date('2027-03-01T13:00:00Z'),
                allDay: false,
            }),
        );
        const before = await rowsOf(own);
        const moved = await assertJson<CalendarEvent>(
            await move(mover, oliviaCal, event.id, { targetCalendarId: own.id, targetOwnerId: own.owner }),
        );
        expect(moved).toMatchObject({ calendarId: own.id, title: 'Lunch' });
        expect(moved.uid).not.toBe(event.uid);
        expect(moved.id).not.toBe(event.id);
        expect((await movedInto(own, before)).id).toBe(moved.id);
        expect((await rowsOf(oliviaCal)).filter((row) => row.uid === event.uid)).toEqual([]);
    });

    test.each([
        ['the mover', () => own, () => team],
        ['a team', () => team, () => own],
        ['a person', () => oliviaCal, () => team],
    ])("a series with edited, moved and cancelled dates moves whole from %s's calendar", async (_, from, to) => {
        const series = await editedSeries(mover, from());
        const was = await seriesIn(from(), series.uid);
        const oldIds = (await rowsOf(from())).filter((row) => row.uid === series.uid).map((row) => row.id);
        const before = await rowsOf(to());
        const moved = await move(mover, from(), series.id, {
            targetCalendarId: to().id,
            targetOwnerId: to().owner,
            etag: series.etag,
        });
        expect(moved.status).toBe(200);
        const copy = await movedInto(to(), before);
        expect(await seriesIn(to(), copy.uid)).toEqual(was);
        expect(was).toEqual([
            '2027-01-11 confirmed Edited 09:00',
            '2027-01-18 confirmed Weekly 11:00',
            '2027-01-25 cancelled Weekly 09:00',
            'series confirmed Weekly 09:00',
        ]);
        expect(await seriesIn(from(), series.uid)).toEqual([]);
        const copied = (await rowsOf(to())).filter((row) => row.uid === copy.uid).map((row) => row.id);
        expect(copied.filter((id) => oldIds.includes(id))).toEqual([]);
    });

    test('the typed fields apply to the whole series as "all" does, and the edited dates keep their own', async () => {
        const series = await editedSeries(mover, own);
        const before = await rowsOf(oliviaCal);
        const moved = await move(mover, own, series.id, {
            targetCalendarId: oliviaCal.id,
            targetOwnerId: oliviaCal.owner,
            occurrence: '2027-01-04',
            title: 'Renamed',
            startTime: new Date('2027-01-04T10:00:00Z'),
            endTime: new Date('2027-01-04T11:00:00Z'),
            etag: series.etag,
        });
        expect(moved.status).toBe(200);
        const copy = await movedInto(oliviaCal, before);
        expect(await seriesIn(oliviaCal, copy.uid)).toEqual([
            '2027-01-11 confirmed Edited 10:00',
            '2027-01-18 confirmed Renamed 11:00',
            '2027-01-25 cancelled Renamed 10:00',
            'series confirmed Renamed 10:00',
        ]);
    });
});

describe('Who may move an event to another owner', () => {
    test('no write on the source, or none on the target, is a 403 and moves nothing', async () => {
        const reader = await sharer('Reader', 'read');
        const theirs = await weekly(reader.user, reader.cal);
        const mine = await weekly(mover, own);
        const ownBefore = await rowsOf(own);
        const readerBefore = await rowsOf(reader.cal);

        const fromRead = await move(mover, reader.cal, theirs.id, {
            targetCalendarId: own.id,
            targetOwnerId: own.owner,
        });
        expect(fromRead.status).toBe(403);
        const toRead = await move(mover, own, mine.id, {
            targetCalendarId: reader.cal.id,
            targetOwnerId: reader.cal.owner,
        });
        expect(toRead.status).toBe(403);
        expect(await rowsOf(own)).toEqual(ownBefore);
        expect(await rowsOf(reader.cal)).toEqual(readerBefore);
    });

    test('a target calendar of a third owner, or of an owner who shares nothing, is a 403', async () => {
        const stranger = await freshUser('Stranger');
        const strangers = await defaultCalendarOf(stranger);
        const mine = await weekly(mover, own);
        const before = await rowsOf(own);
        const named = await move(mover, own, mine.id, { targetCalendarId: strangers, targetOwnerId: oliviaCal.owner });
        expect(named.status).toBe(403);
        const unshared = await move(mover, own, mine.id, { targetCalendarId: strangers, targetOwnerId: stranger.id });
        expect(unshared.status).toBe(403);
        expect(await rowsOf(own)).toEqual(before);
        expect(await rowsOf({ owner: stranger.id, id: strangers })).toEqual([]);
    });
});

describe('A move another owner refuses', () => {
    test('a stale etag is a 412 and writes nothing anywhere, and tells nobody', async () => {
        const heard = listen();
        const series = await weekly(mover, own, { data: { attendees: [guest(MAILED)] } });
        await assertJson(await call(mover, 'PUT', `${eventsUrl(own)}/${series.id}`, { title: 'Since' }));
        await heard(series);
        const ownBefore = await rowsOf(own);
        const targetBefore = await rowsOf(oliviaCal);
        const res = await move(mover, own, series.id, {
            targetCalendarId: oliviaCal.id,
            targetOwnerId: oliviaCal.owner,
            etag: series.etag,
        });
        expect(res.status).toBe(412);
        expect(await rowsOf(own)).toEqual(ownBefore);
        expect(await rowsOf(oliviaCal)).toEqual(targetBefore);
        expect(await heard(series)).toEqual([]);
    });

    test('a target over its storage budget is a 507, leaves the source whole and tells nobody', async () => {
        const full = await sharer('Full', 'write');
        await weekly(full.user, full.cal, { description: 'x'.repeat(1.5 * MB) });
        const heard = listen();
        const series = await editedSeries(mover, own, { data: { attendees: [guest(MAILED)] } });
        await heard(series);
        const was = await seriesIn(own, series.uid);
        const targetBefore = await rowsOf(full.cal);
        const original = getServerSettings().quotas.homeDataMaxMB;
        try {
            const used = (await sizeHome(await getHome(full.user.id), [])).homeData.used;
            await updateServerSettings({ quotas: { homeDataMaxMB: used / MB } });
            const res = await move(mover, own, series.id, {
                targetCalendarId: full.cal.id,
                targetOwnerId: full.user.id,
            });
            expect(res.status).toBe(507);
        } finally {
            await updateServerSettings({ quotas: { homeDataMaxMB: original } });
        }
        expect(await seriesIn(own, series.uid)).toEqual(was);
        expect(await rowsOf(full.cal)).toEqual(targetBefore);
        expect(await heard(series)).toEqual([]);
    });

    test('a copy too large for one file is a 413, leaves the source whole and tells nobody', async () => {
        const heard = listen();
        const series = await weekly(mover, own, { data: { attendees: [guest(MAILED)] } });
        await heard(series);
        const targetBefore = await rowsOf(oliviaCal);
        const res = await move(mover, own, series.id, {
            targetCalendarId: oliviaCal.id,
            targetOwnerId: oliviaCal.owner,
            description: 'x'.repeat(EVENT_MAX_BYTES),
        });
        expect(res.status).toBe(413);
        expect(await seriesIn(own, series.uid)).toEqual(['series confirmed Weekly 09:00']);
        expect(await rowsOf(oliviaCal)).toEqual(targetBefore);
        expect(await heard(series)).toEqual([]);
    });

    test('a target calendar deleted since the access check is a 404 and leaves the source whole', async () => {
        const gone = await assertJson<CalendarItem>(
            await call(mover, 'POST', `/calendar/${mover.id}/calendars`, { name: 'Gone' }),
        );
        expect((await call(mover, 'DELETE', `/calendar/${mover.id}/calendars/${gone.id}`)).status).toBe(200);
        const series = await weekly(mover, oliviaCal);
        const res = await move(mover, oliviaCal, series.id, { targetCalendarId: gone.id, targetOwnerId: mover.id });
        expect(res.status).toBe(404);
        expect(await seriesIn(oliviaCal, series.uid)).toEqual(['series confirmed Weekly 09:00']);
    });

    test('a change between the copy and the delete leaves both and is a 412', async () => {
        const series = await weekly(mover, oliviaCal);
        const before = await rowsOf(own);
        const ask = relay.askHome;
        // Every question to a Home passes here, so only the move's own is followed by the change.
        spyOn(relay, 'askHome').mockImplementation(async (ownerId, kind, question) => {
            const answer = await ask(ownerId, kind, question);
            if (kind === 'calendar:moved-in') {
                await (await getHome(olivia.id)).calendar.updateEvent(oliviaCal.id, series.id, { title: 'Meanwhile' });
            }
            return answer;
        });
        const res = await move(mover, oliviaCal, series.id, {
            targetCalendarId: own.id,
            targetOwnerId: own.owner,
            etag: series.etag,
        });
        expect(res.status).toBe(412);
        expect(await seriesIn(oliviaCal, series.uid)).toEqual(['series confirmed Meanwhile 09:00']);
        expect((await movedInto(own, before)).title).toBe('Weekly');
    });

    test('two opposite moves at once both finish', async () => {
        const mine = await weekly(mover, own, { title: 'Mine' });
        const hers = await weekly(olivia, oliviaCal, { title: 'Hers' });
        const [there, back] = await Promise.all([
            move(mover, own, mine.id, { targetCalendarId: oliviaCal.id, targetOwnerId: oliviaCal.owner }),
            move(mover, oliviaCal, hers.id, { targetCalendarId: own.id, targetOwnerId: own.owner }),
        ]);
        expect([there.status, back.status]).toEqual([200, 200]);
        expect((await rowsOf(oliviaCal)).some((row) => row.title === 'Mine')).toBe(true);
        expect((await rowsOf(own)).some((row) => row.title === 'Hers')).toBe(true);
        expect((await rowsOf(own)).some((row) => row.uid === mine.uid)).toBe(false);
    });
});

describe('Who hears a move', () => {
    test('a mailed and a relayed guest each get one CANCEL and one new invitation, a date-only guest too', async () => {
        const member = await freshUser('Member guest');
        const heard = listen();
        const series = await weekly(mover, own, {
            data: { attendees: [guest(MAILED), guest(member.email, member.id)] },
        });
        const url = `${eventsUrl(own)}/${series.id}`;
        const attendees = [guest(MAILED), guest(member.email, member.id), guest(DATE_GUEST)];
        await assertJson(
            await call(mover, 'PUT', url, { scope: 'this', occurrence: '2027-01-11', data: { attendees } }),
        );
        await heard(series);
        expect(
            (await move(mover, own, series.id, { targetCalendarId: oliviaCal.id, targetOwnerId: oliviaCal.owner }))
                .status,
        ).toBe(200);
        expect(await heard(series)).toEqual(
            [
                `${DATE_GUEST} CANCEL series old`,
                `${DATE_GUEST} REQUEST 01-11 new`,
                `${MAILED} CANCEL series old`,
                `${MAILED} REQUEST series new`,
                'member CANCEL series old',
                'member REQUEST series new',
            ].toSorted(),
        );
    });

    test("the mover as a guest of a team's event hears its CANCEL and no invitation", async () => {
        const heard = listen();
        const series = await weekly(olivia, team, {
            data: { attendees: [guest(MAILED), guest(mover.email, mover.id)] },
        });
        await heard(series);
        expect(
            (await move(mover, team, series.id, { targetCalendarId: own.id, targetOwnerId: own.owner })).status,
        ).toBe(200);
        expect(await heard(series)).toEqual(
            [`${MAILED} CANCEL series old`, `${MAILED} REQUEST series new`, 'member CANCEL series old'].toSorted(),
        );
    });

    test("the mover's own invitation moves without its guests and its link, and its organizer gets one decline", async () => {
        const organizer = await freshUser('Organizer');
        const organizerCal = { owner: organizer.id, id: await defaultCalendarOf(organizer) };
        const original = await weekly(organizer, organizerCal, {
            title: 'Invited',
            data: { attendees: [guest(mover.email, mover.id)] },
        });
        const copy = await eventually(async () =>
            (await rowsOf(own)).find((row) => row.title === 'Invited' && row.invitation),
        );
        const before = await rowsOf(team);
        const heard = listen();
        const res = await move(mover, own, copy.id, { targetCalendarId: team.id, targetOwnerId: team.owner });
        expect(res.status).toBe(200);
        expect(await heard(original)).toEqual([`${organizer.id} declined old`]);
        const moved = await movedInto(team, before);
        expect(moved.invitation).toBe(false);
        expect(moved.data?.attendees ?? []).toEqual([]);
        expect(moved.data?.organizerEventId).toBeUndefined();
        expect((await rowsOf(own)).some((row) => row.uid === copy.uid)).toBe(false);
    });

    test('a move between two calendars of one owner tells nobody, and its typed fields only as an update', async () => {
        const second = await assertJson<CalendarItem>(
            await call(mover, 'POST', `/calendar/${mover.id}/calendars`, { name: 'Second' }),
        );
        const heard = listen();
        const series = await weekly(mover, own, { data: { attendees: [guest(MAILED)] } });
        await heard(series);
        const plain = await move(mover, own, series.id, { targetCalendarId: second.id });
        expect((await assertJson<CalendarEvent>(plain)).id).toBe(series.id);
        expect(await heard(series)).toEqual([]);

        const back = await move(mover, { owner: mover.id, id: second.id }, series.id, {
            targetCalendarId: own.id,
            targetOwnerId: mover.id,
            title: 'Renamed',
        });
        expect(await assertJson<CalendarEvent>(back)).toMatchObject({
            id: series.id,
            title: 'Renamed',
            calendarId: own.id,
        });
        expect(await heard(series)).toEqual([`${MAILED} REQUEST series old`]);
    });
});
