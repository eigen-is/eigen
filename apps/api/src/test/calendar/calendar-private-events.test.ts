import type { Mock } from 'bun:test';
import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { teamOwnerId } from '@workspace/lib/types';
import type {
    CalendarEvent,
    CalendarItem,
    CalendarShare,
    EventInRange,
    FreeBusyBlock,
} from '@workspace/lib/types/calendar';
import { processInboundImip } from '../../lib/calendar/imip';
import { getPublicConfig } from '../../lib/config/server-config';
import { getHome } from '../../lib/home';
import * as relay from '../../lib/home/home-relay';
import * as mailer from '../../lib/mailer/mailer';
import { putResource, resourceTextOf, storedEvents } from '../calendar-test-helpers';
import { vcal, veventOf } from '../ics-test-helpers';
import { testRef } from '../reference-test-helpers';
import type { TestContext, TestUser } from '../setup';
import { addMember, assertJson, call, createTeam, freshUser, getTestContext } from '../setup';
import { eventually, findOrFail } from '../wait-test-helpers';

// A message to other Homes, as the relay was asked to deliver it.
type Sent = { homes: string[]; message: Parameters<typeof relay.pushToHomes>[1] };

let ctx: TestContext;
let owner: TestUser;
// Who the owner's calendars are shared with, by the permission each holds.
let writer: TestUser;
let reader: TestUser;
let busy: TestUser;
let sent: Mock<typeof mailer.sendMail>;

beforeAll(async () => {
    ctx = await getTestContext();
    [owner, writer, reader, busy] = await Promise.all(['Olive', 'Wim', 'Rita', 'Fred'].map(freshUser));
});

beforeEach(() => {
    sent = spyOn(mailer, 'sendMail').mockResolvedValue(true);
});

afterEach(() => sent.mockRestore());

// A calendar by its owner, as the routes name it.
type Cal = { owner: string; id: string };

const calendarUrl = (cal: Cal) => `/calendar/${cal.owner}/calendars/${cal.id}`;
const eventUrl = (cal: Cal, id: string) => `${calendarUrl(cal)}/events/${id}`;

// March 2027, which every event below falls in. The 1st is a Monday.
const MARCH = `event-range/${Date.UTC(2027, 2, 1) / 1000}/${Date.UTC(2027, 3, 1) / 1000}`;

const share = async (as: TestUser, cal: Cal, shares: object[]) =>
    assertJson<CalendarItem>(await call(as, 'PUT', calendarUrl(cal), { shares }));

// A new calendar of `user` that the writer may edit, the reader read and the third see as Free/busy.
async function sharedCalendar(user = owner): Promise<Cal> {
    const made = await assertJson<CalendarItem>(
        await call(user, 'POST', `/calendar/${user.id}/calendars`, { name: 'Shared' }),
    );
    const cal = { owner: user.id, id: made.id };
    const granted: [TestUser, CalendarShare['permission']][] = [
        [writer, 'write'],
        [reader, 'read'],
        [busy, 'free-busy'],
    ];
    const shares = granted.filter(([who]) => who.id !== user.id);
    await share(
        user,
        cal,
        shares.map(([who, permission]) => ({ targetId: who.id, permission })),
    );
    return cal;
}

// Every text of a private event holds this word, its guest and its UID included, so one search finds a leak.
const SECRET = 'hush';
const SECRET_LINES = [
    `SUMMARY:${SECRET} title`,
    `LOCATION:${SECRET} place`,
    `DESCRIPTION:${SECRET} notes`,
    `ATTENDEE:mailto:${SECRET}-guest@else.test`,
];
const at = (day: string, ...extra: string[]) => [
    `DTSTART:202703${day}T090000Z`,
    `DTEND:202703${day}T100000Z`,
    ...extra,
];
const DAILY = at('01', 'RRULE:FREQ=DAILY;COUNT=5');

const newUid = () => `${SECRET}-${crypto.randomUUID()}`;

// Stores one file as a device's PUT does and answers its rows.
async function stored(cal: Cal, uid: string, ...blocks: string[][]): Promise<CalendarEvent[]> {
    const { calendar } = await getHome(cal.owner);
    const put = await putResource(calendar, cal.id, `${uid}.ics`, vcal(...blocks));
    expect(put.ok).toBe(true);
    return storedEvents(calendar, cal.id).filter((row) => row.uid === uid);
}

const masterOf = (rows: CalendarEvent[]) => findOrFail(rows, (row) => !row.parentEventId);
const dateOf = (rows: CalendarEvent[], key: string) => findOrFail(rows, (row) => row.recurrenceDate === key);

// A public daily series of five days whose third, Wednesday 3 March, is an edited date marked private.
async function seriesWithPrivateDate(cal: Cal): Promise<{ series: CalendarEvent; secret: CalendarEvent }> {
    const uid = crypto.randomUUID();
    const edited = [...SECRET_LINES, ...at('03'), 'RECURRENCE-ID:20270303T090000Z', 'CLASS:PRIVATE'];
    const rows = await stored(cal, uid, veventOf(uid, ['SUMMARY:Open', ...DAILY]), veventOf(uid, edited));
    return { series: masterOf(rows), secret: dateOf(rows, '2027-03-03') };
}

type Read = { text: string; open: EventInRange[]; blocks: FreeBusyBlock[] };

// What a range answers this person: the raw body, the whole events in it and the blocks of time.
async function readMarch(who: TestUser, cal: Cal): Promise<Read> {
    const res = await call(who, 'GET', `${calendarUrl(cal)}/${MARCH}`);
    const text = await res.clone().text();
    const items = await assertJson<(EventInRange | FreeBusyBlock)[]>(res);
    const open: EventInRange[] = [];
    const blocks: FreeBusyBlock[] = [];
    for (const item of items) {
        if ('etag' in item) open.push(item);
        else blocks.push(item);
    }
    return { text, open, blocks };
}

const days = (items: readonly { startTime: Date }[]) => items.map((item) => item.startTime.getUTCDate());
const openDays = ({ open }: Read) => days(open.flatMap((event) => event.dates)).sort((a, b) => a - b);

// The body of a reader's range, with nothing private in it.
async function readerSees(cal: Cal): Promise<{ open: number[]; blocks: number[] }> {
    const read = await readMarch(reader, cal);
    expect(read.text).not.toContain(SECRET);
    return { open: openDays(read), blocks: days(read.blocks) };
}

const save = async (who: TestUser, cal: Cal, id: string, body: object) =>
    assertJson<CalendarEvent>(await call(who, 'PUT', eventUrl(cal, id), body));

async function textOf(cal: Cal, uid: string): Promise<string> {
    const { calendar } = await getHome(cal.owner);
    const { uri } = findOrFail(await calendar.listResources(cal.id), (row) => row.uid === uid);
    return resourceTextOf(calendar, cal.id, uri);
}

describe('a private event on a shared calendar', () => {
    const marks: [string, string[]][] = [
        ['CLASS:PRIVATE', ['CLASS:PRIVATE']],
        ['a value no standard knows', ['CLASS:X-SECRET']],
        ['a group and a parameter that quotes a public value', ['A.CLASS;X-A="b:PUBLIC":PRIVATE']],
    ];

    test.each(marks)('with %s is a block of time to a reader', async (_, lines) => {
        const cal = await sharedCalendar();
        const uid = newUid();
        const [event] = await stored(cal, uid, veventOf(uid, [...SECRET_LINES, ...at('03'), ...lines]));

        for (const who of [owner, writer]) {
            const read = await readMarch(who, cal);
            expect(read.blocks).toEqual([]);
            expect(read.open).toMatchObject([{ id: event.id, title: `${SECRET} title`, visibility: 'private' }]);
            const opened = await assertJson<CalendarEvent>(await call(who, 'GET', eventUrl(cal, event.id)));
            expect(opened).toMatchObject({ title: `${SECRET} title`, visibility: 'private' });
        }
        for (const who of [reader, busy]) {
            const read = await readMarch(who, cal);
            expect(read.text).not.toContain(SECRET);
            expect(read.text).not.toContain(event.id);
            expect(read.open).toEqual([]);
            expect(read.blocks).toEqual([
                {
                    startTime: new Date('2027-03-03T09:00:00Z'),
                    endTime: new Date('2027-03-03T10:00:00Z'),
                    allDay: false,
                    status: 'confirmed',
                },
            ]);
        }
        const missing = await call(reader, 'GET', eventUrl(cal, crypto.randomUUID()));
        const hidden = await call(reader, 'GET', eventUrl(cal, event.id));
        expect(hidden.status).toBe(404);
        expect(await hidden.text()).toBe(await missing.text());
        expect((await call(busy, 'GET', eventUrl(cal, event.id))).status).toBe(403);
    });

    const lineSeparator = String.fromCharCode(0x2028);
    test.each<[string, string[]]>([
        ['no CLASS', ['DESCRIPTION:Notes']],
        [
            'an alarm that has a CLASS',
            ['BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT5M', 'CLASS:PRIVATE', 'END:VALARM'],
        ],
        ['CLASS:PUBLIC', ['CLASS:PUBLIC']],
        ['public in lower case, with a parameter', ['CLASS;X-A="b:PRIVATE":public']],
        ['a description that spells a CLASS line', [`DESCRIPTION:Notes${lineSeparator}CLASS:PRIVATE\rCLASS:PRIVATE`]],
    ])('but one with %s is whole', async (_, lines) => {
        const cal = await sharedCalendar();
        const uid = crypto.randomUUID();
        const [event] = await stored(cal, uid, veventOf(uid, ['SUMMARY:Open', ...at('03'), ...lines]));

        const read = await readMarch(reader, cal);
        expect(read.blocks).toEqual([]);
        expect(read.open).toMatchObject([{ id: event.id, title: 'Open', visibility: 'public' }]);
        expect((await call(reader, 'GET', eventUrl(cal, event.id))).status).toBe(200);
    });

    test('is private from an imported file too, and free when it says so', async () => {
        const cal = await sharedCalendar();
        const uid = newUid();
        const { calendar } = await getHome(cal.owner);
        const file = vcal(veventOf(uid, [...SECRET_LINES, ...at('03'), 'CLASS:CONFIDENTIAL', 'TRANSP:TRANSPARENT']));
        await calendar.importEvents(cal.id, new TextEncoder().encode(file));

        expect(storedEvents(calendar, cal.id)).toMatchObject([{ visibility: 'private', availability: 'free' }]);
        expect(await readerSees(cal)).toEqual({ open: [], blocks: [] });
    });

    test.each(['END', 'BEGIN'])('survives a %s line that is a property', async (name) => {
        const cal = await sharedCalendar();
        const uid = newUid();
        const { calendar } = await getHome(cal.owner);
        const lines = [...SECRET_LINES, ...at('03'), `${name};VALUE=UNKNOWN:VEVENT`, 'CLASS:PRIVATE'];
        const file = new TextEncoder().encode(vcal(veventOf(uid, lines)));

        expect(await calendar.importEvents(cal.id, file)).toEqual({ imported: 1, skipped: 0, failed: 0 });
        const [event] = storedEvents(calendar, cal.id);
        await save(owner, cal, event.id, { location: `${SECRET} elsewhere` });
        expect(await readerSees(cal)).toEqual({ open: [], blocks: [3] });
    });

    test('costs an import nothing when its CLASS holds a rule', async () => {
        const cal = await sharedCalendar();
        const uid = newUid();
        const { calendar } = await getHome(cal.owner);
        const odd = veventOf(uid, [...SECRET_LINES, ...at('03'), 'CLASS;VALUE=RECUR:FREQ=DAILY']);
        const other = veventOf(crypto.randomUUID(), ['SUMMARY:Open', ...at('04'), 'TRANSP;VALUE=RECUR:FREQ=DAILY']);
        const file = new TextEncoder().encode(vcal(odd, other));

        expect(await calendar.importEvents(cal.id, file)).toEqual({ imported: 2, skipped: 0, failed: 0 });
        expect(await readerSees(cal)).toEqual({ open: [4], blocks: [3] });
    });

    test('that was cancelled is no block', async () => {
        const cal = await sharedCalendar();
        const uid = newUid();
        await stored(cal, uid, veventOf(uid, [...SECRET_LINES, ...at('03'), 'CLASS:PRIVATE', 'STATUS:CANCELLED']));

        expect(await readerSees(cal)).toEqual({ open: [], blocks: [] });
    });
});

const TIMES = { startTime: '2027-03-03T09:00:00Z', endTime: '2027-03-03T10:00:00Z', allDay: false };

const create = async (cal: Cal, body: object) =>
    assertJson<CalendarEvent>(await call(owner, 'POST', `${calendarUrl(cal)}/events`, { ...TIMES, ...body }));

const markLines = async (cal: Cal, uid: string): Promise<string[]> =>
    (await textOf(cal, uid)).match(/^(?:A\.)?(?:CLASS|TRANSP).*(?=\r)/gm) ?? [];

describe('a save of the web app', () => {
    test('writes neither mark unless it says so', async () => {
        const cal = await sharedCalendar();
        const made = await create(cal, { title: 'Open' });
        expect(made).toMatchObject({ visibility: 'public', availability: 'busy' });
        expect(await markLines(cal, made.uid)).toEqual([]);

        await save(owner, cal, made.id, { title: 'Still open' });
        expect(await markLines(cal, made.uid)).toEqual([]);
    });

    test('makes an event private and free, and turns each off again', async () => {
        const cal = await sharedCalendar();
        const made = await create(cal, { title: SECRET, visibility: 'private', availability: 'free' });
        expect(made).toMatchObject({ visibility: 'private', availability: 'free' });
        expect(await markLines(cal, made.uid)).toEqual(['CLASS:PRIVATE', 'TRANSP:TRANSPARENT']);

        expect(await save(owner, cal, made.id, { availability: 'busy' })).toMatchObject({
            visibility: 'private',
            availability: 'busy',
        });
        expect(await readerSees(cal)).toEqual({ open: [], blocks: [3] });
        expect(await save(owner, cal, made.id, { visibility: 'public' })).toMatchObject({ visibility: 'public' });
        expect((await markLines(cal, made.uid)).toSorted()).toEqual(['CLASS:PUBLIC', 'TRANSP:OPAQUE']);
        expect(openDays(await readMarch(reader, cal))).toEqual([3]);
    });

    test('takes no other value', async () => {
        const cal = await sharedCalendar();
        const made = await create(cal, { title: 'Open' });
        for (const body of [{ visibility: 'confidential' }, { availability: 'tentative' }]) {
            expect((await call(owner, 'PUT', eventUrl(cal, made.id), body)).status).toBe(422);
        }
        expect(await markLines(cal, made.uid)).toEqual([]);
    });

    test.each([['CLASS:CONFIDENTIAL'], ['A.CLASS:X-SECRET']])(
        "leaves another client's %s and TRANSP as spelled",
        async (line) => {
            const cal = await sharedCalendar();
            const uid = newUid();
            const lines = [line, 'TRANSP:Transparent'];
            const [event] = await stored(cal, uid, veventOf(uid, [...SECRET_LINES, ...at('03'), ...lines]));

            await save(owner, cal, event.id, { title: `${SECRET} again` });
            await save(owner, cal, event.id, { startTime: '2027-03-04T09:00:00Z', endTime: '2027-03-04T10:00:00Z' });
            await save(owner, cal, event.id, { data: { color: '#ff0000' } });
            await save(owner, cal, event.id, { visibility: 'private', availability: 'free' });
            expect(await markLines(cal, uid)).toEqual(lines);
        },
    );

    test('carries both along in a move, within the Home and to another owner', async () => {
        const cal = await sharedCalendar();
        const second = await sharedCalendar();
        const theirs = await sharedCalendar(await freshUser('Tess'));
        const marks = { visibility: 'private', availability: 'free' };
        const made = await create(cal, { title: SECRET });
        const within = await assertJson<CalendarEvent>(
            await call(owner, 'PUT', `${eventUrl(cal, made.id)}/move`, { ...marks, targetCalendarId: second.id }),
        );
        expect(within).toMatchObject({ calendarId: second.id, ...marks });

        const other = await create(cal, { title: SECRET });
        const target = { targetOwnerId: theirs.owner, targetCalendarId: theirs.id };
        const moved = await assertJson<CalendarEvent>(
            await call(writer, 'PUT', `${eventUrl(cal, other.id)}/move`, { ...marks, ...target }),
        );
        expect(moved).toMatchObject({ calendarId: theirs.id, ...marks });
    });
});

describe('an event marked free', () => {
    test.each<[string, string[], number[]]>([
        ['open to a reader', [], [3]],
        ['gone from a reader when it is private too', ['CLASS:PRIVATE'], []],
    ])('is %s, and no block of time to anybody', async (_, lines, open) => {
        const cal = await sharedCalendar();
        const uid = newUid();
        await stored(cal, uid, veventOf(uid, ['SUMMARY:Free', ...at('03'), 'TRANSP:TRANSPARENT', ...lines]));

        for (const who of [owner, writer]) expect(openDays(await readMarch(who, cal))).toEqual([3]);
        const read = await readMarch(reader, cal);
        expect({ open: openDays(read), blocks: read.blocks }).toEqual({ open, blocks: [] });
        expect((await readMarch(busy, cal)).text).toBe('[]');
    });

    test('leaves the busy dates of its series as blocks', async () => {
        const cal = await sharedCalendar();
        const series = await create(cal, { title: 'Daily', rrule: 'FREQ=DAILY;COUNT=3' });
        const saved = await save(owner, cal, series.id, {
            availability: 'free',
            scope: 'this',
            occurrence: '2027-03-04',
        });

        expect(saved).toMatchObject({ recurrenceDate: '2027-03-04', availability: 'free' });
        expect(days((await readMarch(busy, cal)).blocks)).toEqual([3, 5]);
    });

    test('stays free on a date somebody edits', async () => {
        const cal = await sharedCalendar();
        const series = await create(cal, { title: 'Daily', rrule: 'FREQ=DAILY;COUNT=3', availability: 'free' });
        const at4 = { scope: 'this', occurrence: '2027-03-04' };

        expect(await save(owner, cal, series.id, { title: 'Once', ...at4 })).toMatchObject({ availability: 'free' });
        expect((await readMarch(busy, cal)).blocks).toEqual([]);
    });
});

describe('a mark changed on a series', () => {
    // Five daily dates from 1 March. The 2nd holds the mark apart, and the 4th was edited and holds none.
    async function seriesWithDates(lines: string[], ...master: string[]): Promise<{ cal: Cal; series: CalendarEvent }> {
        const cal = await sharedCalendar();
        const uid = crypto.randomUUID();
        const edited = (day: string, ...extra: string[]) =>
            veventOf(uid, ['SUMMARY:Edited', ...at(day), `RECURRENCE-ID:202703${day}T090000Z`, ...extra]);
        const rows = await stored(
            cal,
            uid,
            veventOf(uid, ['SUMMARY:Daily', ...DAILY, ...master]),
            edited('02', ...lines),
            edited('04'),
        );
        return { cal, series: masterOf(rows) };
    }
    const third = { occurrence: '2027-03-03' };

    test.each<[object, number[]]>([
        [{ scope: 'all', occurrence: '2027-03-04' }, []],
        [{ scope: 'this-and-following', ...third }, [1]],
        [{ scope: 'this', ...third }, [1, 4, 5]],
    ])('private at %o hides those dates and the one hidden before', async (at, open) => {
        const { cal, series } = await seriesWithDates(['CLASS:PRIVATE']);
        await save(owner, cal, series.id, { visibility: 'private', ...at });

        const hidden = [1, 2, 3, 4, 5].filter((day) => !open.includes(day));
        expect(openDays(await readMarch(reader, cal))).toEqual(open);
        expect(days((await readMarch(reader, cal)).blocks)).toEqual(hidden);
    });

    test('private and off again opens the dates that followed', async () => {
        const { cal, series } = await seriesWithDates([]);
        await save(owner, cal, series.id, { visibility: 'private', scope: 'all', ...third });
        await save(owner, cal, series.id, { title: 'Third', scope: 'this', ...third });
        expect((await readMarch(reader, cal)).open).toEqual([]);

        await save(owner, cal, series.id, { visibility: 'public', scope: 'all', ...third });
        expect(openDays(await readMarch(reader, cal))).toEqual([1, 2, 3, 4, 5]);
    });

    test('public on a public series leaves the date hidden apart alone', async () => {
        const { cal, series } = await seriesWithDates(['CLASS:PRIVATE']);
        await save(owner, cal, series.id, { visibility: 'public', scope: 'all', occurrence: '2027-03-01' });
        expect(days((await readMarch(reader, cal)).blocks)).toEqual([2]);

        await save(owner, cal, series.id, { visibility: 'public', scope: 'all', occurrence: '2027-03-02' });
        expect((await readMarch(reader, cal)).blocks).toEqual([]);
    });

    test.each<[object, number[]]>([
        [{ scope: 'all', occurrence: '2027-03-04' }, []],
        [{ scope: 'this-and-following', ...third }, [1]],
        [{ scope: 'this', ...third }, [1, 4, 5]],
    ])('free at %o frees those dates beside the one free before', async (at, blocks) => {
        const { cal, series } = await seriesWithDates(['TRANSP:TRANSPARENT']);
        await save(owner, cal, series.id, { availability: 'free', ...at });
        expect(days((await readMarch(busy, cal)).blocks)).toEqual(blocks);
    });

    test('busy again leaves a date free apart from its series alone', async () => {
        const { cal, series } = await seriesWithDates(['TRANSP:TRANSPARENT']);
        await save(owner, cal, series.id, { availability: 'busy', scope: 'all', occurrence: '2027-03-01' });
        expect(days((await readMarch(busy, cal)).blocks)).toEqual([1, 3, 4, 5]);
    });

    test.each([
        ['the date that holds them', '2027-03-02', ['CLASS:PRIVATE', 'TRANSP:TRANSPARENT'], []],
        ['a date of a series that holds them', '2027-03-03', [], ['CLASS:PRIVATE', 'TRANSP:TRANSPARENT']],
    ])('stays on %s when it stops repeating', async (_, occurrence, lines, master) => {
        const { cal, series } = await seriesWithDates(lines, ...master);
        const alone = await save(owner, cal, series.id, { rrule: null, scope: 'all', occurrence });
        expect(alone).toMatchObject({ rrule: null, visibility: 'private', availability: 'free' });
    });
});

describe('the guests of an event', () => {
    const guests = [{ email: 'outside@else.test', status: 'pending', role: 'required' }];
    const subjects = () => sent.mock.calls.map(([mail]) => mail.subject);
    // Every mail so far, once the one about this title is among them.
    const mailedUntil = (title: string) =>
        eventually(async () => {
            const all = subjects();
            return all.some((subject) => subject?.includes(title)) && all;
        }, `the mail about ${title}`);

    test('hear nothing of free alone, on one date or all, and do hear of private', async () => {
        const cal = await sharedCalendar();
        const series = await create(cal, { title: 'First', rrule: 'FREQ=DAILY;COUNT=3', data: { attendees: guests } });
        await mailedUntil('First');
        sent.mockClear();

        await save(owner, cal, series.id, { availability: 'free', scope: 'this', occurrence: '2027-03-04' });
        await save(owner, cal, series.id, { availability: 'free' });
        await save(owner, cal, series.id, { title: 'Second' });
        expect(await mailedUntil('Second')).toHaveLength(1);
        expect(String(sent.mock.calls[0][0].icalEvent?.content)).toContain('\r\nTRANSP:TRANSPARENT\r\n');

        sent.mockClear();
        await save(owner, cal, series.id, { visibility: 'private' });
        await mailedUntil('Second');
        expect(String(sent.mock.calls[0][0].icalEvent?.content)).toContain('\r\nCLASS:PRIVATE\r\n');
    });

    test('do hear of free from one date on, which starts a new series', async () => {
        const cal = await sharedCalendar();
        const series = await create(cal, { title: 'First', rrule: 'FREQ=DAILY;COUNT=3', data: { attendees: guests } });
        await mailedUntil('First');
        sent.mockClear();

        const from = { scope: 'this-and-following', occurrence: '2027-03-04' };
        await save(owner, cal, series.id, { availability: 'free', ...from });
        await eventually(
            async () => sent.mock.calls.length === 2,
            'the update of the old series and the new invitation',
        );
    });
});

describe('a private series', () => {
    async function privateSeries(cal: Cal, ...lines: string[]) {
        const uid = newUid();
        const edited = [...SECRET_LINES, ...at('03'), 'RECURRENCE-ID:20270303T090000Z', ...lines];
        // The edited date states no CLASS of its own, as one the web app wrote before it kept the line.
        const master = veventOf(uid, [...SECRET_LINES, ...DAILY, 'CLASS:CONFIDENTIAL']);
        return stored(cal, uid, master, veventOf(uid, edited));
    }

    test('is a block on each of its dates, an edited one with no line of its own included', async () => {
        const cal = await sharedCalendar();
        const rows = await privateSeries(cal);

        expect(await readerSees(cal)).toEqual({ open: [], blocks: [1, 2, 3, 4, 5] });
        for (const row of rows) {
            expect(row.visibility).toBe('private');
            expect((await call(reader, 'GET', eventUrl(cal, row.id))).status).toBe(404);
        }
    });

    test('hides a date its own line calls public', async () => {
        const cal = await sharedCalendar();
        await privateSeries(cal, 'CLASS:PUBLIC');

        expect(await readerSees(cal)).toEqual({ open: [], blocks: [1, 2, 3, 4, 5] });
    });

    test('keeps the line on a date the web app edits, and the series keeps its own spelling', async () => {
        const cal = await sharedCalendar();
        const series = masterOf(await privateSeries(cal));
        const saved = await save(writer, cal, series.id, {
            title: `${SECRET} edited`,
            scope: 'this',
            occurrence: '2027-03-04',
        });

        expect(saved).toMatchObject({ recurrenceDate: '2027-03-04', visibility: 'private' });
        const text = await textOf(cal, series.uid);
        expect(text.match(/^CLASS.*(?=\r)/gm)).toEqual(['CLASS:CONFIDENTIAL', 'CLASS:PRIVATE']);
        expect(await readerSees(cal)).toEqual({ open: [], blocks: [1, 2, 3, 4, 5] });
    });

    test('stays private through a color, a split and a move to another calendar', async () => {
        const cal = await sharedCalendar();
        const second = await sharedCalendar();
        const series = masterOf(await privateSeries(cal));
        await save(owner, cal, series.id, { data: { color: '#ff0000' } });
        const later = await save(owner, cal, series.id, {
            title: `${SECRET} later`,
            scope: 'this-and-following',
            occurrence: '2027-03-04',
        });
        expect(later.uid).not.toBe(series.uid);
        expect(await readerSees(cal)).toEqual({ open: [], blocks: [1, 2, 3, 4, 5] });

        await assertJson(await call(owner, 'PUT', `${eventUrl(cal, series.id)}/move`, { targetCalendarId: second.id }));
        expect(await readerSees(cal)).toEqual({ open: [], blocks: [4, 5] });
        expect(await readerSees(second)).toEqual({ open: [], blocks: [1, 2, 3] });
    });

    test('stays private in the calendar of another owner it moves to', async () => {
        const cal = await sharedCalendar();
        const theirs = await sharedCalendar(await freshUser('Tess'));
        const series = masterOf(await privateSeries(cal));

        await assertJson(
            await call(writer, 'PUT', `${eventUrl(cal, series.id)}/move`, {
                targetOwnerId: theirs.owner,
                targetCalendarId: theirs.id,
            }),
        );
        expect(await readerSees(cal)).toEqual({ open: [], blocks: [] });
        expect(await readerSees(theirs)).toEqual({ open: [], blocks: [1, 2, 3, 4, 5] });
    });
});

describe('one private date of a public series', () => {
    test('hides itself alone', async () => {
        const cal = await sharedCalendar();
        const { series, secret } = await seriesWithPrivateDate(cal);

        expect(await readerSees(cal)).toEqual({ open: [1, 2, 4, 5], blocks: [3] });
        expect((await call(reader, 'GET', eventUrl(cal, secret.id))).status).toBe(404);
        expect((await call(reader, 'GET', eventUrl(cal, series.id))).status).toBe(200);
        const own = await readMarch(owner, cal);
        expect(own.open.map((event) => event.visibility).sort()).toEqual(['private', 'public']);
    });

    test('opens nothing once it is deleted', async () => {
        const cal = await sharedCalendar();
        const { series } = await seriesWithPrivateDate(cal);
        const res = await call(owner, 'DELETE', `${eventUrl(cal, series.id)}?scope=this&occurrence=2027-03-03`);
        expect(res.status).toBe(200);

        expect(await readerSees(cal)).toEqual({ open: [1, 2, 4, 5], blocks: [] });
    });

    test('stays hidden in the new series that starts on it', async () => {
        const cal = await sharedCalendar();
        const { series } = await seriesWithPrivateDate(cal);
        await save(owner, cal, series.id, {
            data: { color: '#ff0000' },
            scope: 'this-and-following',
            occurrence: '2027-03-03',
        });

        expect(await readerSees(cal)).toEqual({ open: [1, 2, 4, 5], blocks: [3] });
    });

    test('stays hidden when the series stops repeating and it is the date that stays', async () => {
        const cal = await sharedCalendar();
        const { series } = await seriesWithPrivateDate(cal);
        const alone = await save(owner, cal, series.id, { rrule: null, scope: 'all', occurrence: '2027-03-03' });

        expect(alone).toMatchObject({ id: series.id, title: `${SECRET} title`, visibility: 'private' });
        expect(await readerSees(cal)).toEqual({ open: [], blocks: [3] });
        expect((await call(reader, 'GET', eventUrl(cal, series.id))).status).toBe(404);
    });

    test('goes with the others when a public date is the one that stays', async () => {
        const cal = await sharedCalendar();
        const { series } = await seriesWithPrivateDate(cal);
        await save(owner, cal, series.id, { rrule: null, scope: 'all', occurrence: '2027-03-02' });

        expect(await readerSees(cal)).toEqual({ open: [2], blocks: [] });
    });

    test('opens nothing when a new rule drops it', async () => {
        const cal = await sharedCalendar();
        const { series } = await seriesWithPrivateDate(cal);
        await save(owner, cal, series.id, { rrule: 'FREQ=WEEKLY;COUNT=3', scope: 'all', occurrence: '2027-03-01' });

        expect(await readerSees(cal)).toEqual({ open: [1, 8, 15], blocks: [] });
    });
});

describe('a private event of a team', () => {
    // The team's default calendar, its members the reader, by membership alone, and the writer, by a share.
    let team: Cal;
    let secret: CalendarEvent;
    let open: CalendarEvent;

    beforeAll(async () => {
        const teamId = await createTeam(ctx, getPublicConfig().orgId, `Private Team ${crypto.randomUUID()}`);
        const ref = teamOwnerId(teamId);
        const admin = ctx.alice.user;
        await assertJson(await call(admin, 'PUT', `/team/${ref}/settings`, { calendar: { enabled: true } }));
        for (const member of [reader, writer]) await addMember(ctx, teamId, member.id);
        const [calendar] = await assertJson<CalendarItem[]>(await call(reader, 'GET', `/calendar/${ref}/calendars`));
        team = { owner: ref, id: calendar.id };
        await share(admin, team, [{ targetId: writer.id, permission: 'write' }]);

        const [uid, openUid] = [newUid(), crypto.randomUUID()];
        [secret] = await stored(team, uid, veventOf(uid, [...SECRET_LINES, ...at('03'), 'CLASS:PRIVATE']));
        [open] = await stored(team, openUid, veventOf(openUid, ['SUMMARY:Open', ...at('04')]));
    });

    const exported = (who: TestUser, ids?: string[], cal = team) =>
        call(who, 'POST', `/calendar/${cal.owner}/export`, { calendarId: cal.id, ids });

    test('is a block to a member, and whole to one who may edit', async () => {
        expect(await readerSees(team)).toEqual({ open: [4], blocks: [3] });
        expect((await call(reader, 'GET', eventUrl(team, secret.id))).status).toBe(404);
        expect(openDays(await readMarch(writer, team))).toEqual([3, 4]);
    });

    test('is not in the file a member exports', async () => {
        const read = await exported(reader);
        expect(read.status).toBe(200);
        const text = await read.text();
        expect(text).toContain('SUMMARY:Open');
        expect(text).not.toContain(SECRET);

        expect(await (await exported(writer)).text()).toContain(`${SECRET} title`);
    });

    test('is a missing event to a member who exports it by its id, and names no file', async () => {
        const refused = await exported(reader, [secret.id]);
        const missing = await exported(reader, [crypto.randomUUID()]);
        expect(refused.status).toBe(404);
        expect(refused.headers.get('content-disposition')).toBeNull();
        expect(await refused.text()).toBe(await missing.text());
        expect((await exported(reader, [open.id, secret.id])).status).toBe(404);

        expect((await exported(reader, [open.id])).status).toBe(200);
        expect((await exported(writer, [secret.id])).status).toBe(200);
    });

    test('takes its whole public series out of the file a member exports', async () => {
        const made = await assertJson<CalendarItem>(
            await call(ctx.alice.user, 'POST', `/calendar/${team.owner}/calendars`, { name: 'Second' }),
        );
        const cal = { owner: team.owner, id: made.id };
        const { series } = await seriesWithPrivateDate(cal);
        const uid = crypto.randomUUID();
        await stored(cal, uid, veventOf(uid, ['SUMMARY:Open', ...at('04')]));

        const text = await (await exported(reader, undefined, cal)).text();
        expect(text).toContain(uid);
        expect(text).not.toContain(series.uid);
        expect((await exported(reader, [series.id], cal)).status).toBe(404);
    });

    test('is not in a range over the whole team, which answers nobody', async () => {
        for (const who of [reader, writer]) {
            expect((await call(who, 'GET', `/calendar/${team.owner}/${MARCH}`)).status).toBe(403);
        }
    });
});

describe('an invitation that is private', () => {
    // A guest whose default calendar, where an invitation lands, the reader may read.
    async function guestWithColleague(): Promise<{ guest: TestUser; cal: Cal }> {
        const guest = await freshUser('Gus');
        const calendars = await assertJson<CalendarItem[]>(await call(guest, 'GET', `/calendar/${guest.id}/calendars`));
        const cal = { owner: guest.id, id: findOrFail(calendars, (c) => c.isDefault).id };
        await share(guest, cal, [{ targetId: reader.id, permission: 'read' }]);
        return { guest, cal };
    }

    const SENDER = 'boss@else.test';

    async function mailTo(guest: TestUser, uid: string, ...events: string[][]) {
        const blocks = events.map((lines) =>
            veventOf(uid, [
                `SUMMARY:${SECRET} title`,
                `ORGANIZER:mailto:${SENDER}`,
                `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${guest.email}`,
                ...lines,
            ]),
        );
        const content = new TextEncoder().encode(vcal(['METHOD:REQUEST'], ...blocks));
        await processInboundImip(
            await getHome(guest.id),
            {
                attachments: [
                    { contentType: 'text/calendar; method=REQUEST', content, index: 0, size: content.byteLength },
                ],
                from: { text: SENDER, value: [{ name: '', address: SENDER }] },
            },
            { verified: true, reason: 'dkim=pass' },
        );
    }

    const heldBy = async (cal: Cal) => storedEvents((await getHome(cal.owner)).calendar, cal.id);

    test("by mail is a block to the guest's colleague, and an update that isn't private keeps it one", async () => {
        const { guest, cal } = await guestWithColleague();
        const uid = newUid();
        await mailTo(guest, uid, [...at('03'), 'SEQUENCE:0', 'CLASS:PRIVATE']);
        expect(await readerSees(cal)).toEqual({ open: [], blocks: [3] });

        await mailTo(guest, uid, [...at('04'), 'SEQUENCE:1']);
        expect(await readerSees(cal)).toEqual({ open: [], blocks: [4] });
        await mailTo(guest, uid, [...at('05'), 'SEQUENCE:2', 'CLASS:PUBLIC']);
        expect(await readerSees(cal)).toEqual({ open: [], blocks: [5] });
    });

    test('hides a copy that was public', async () => {
        const { guest, cal } = await guestWithColleague();
        const uid = newUid();
        await mailTo(guest, uid, [...at('03'), 'SEQUENCE:0']);
        expect((await readMarch(reader, cal)).open).toHaveLength(1);

        await mailTo(guest, uid, [...at('03'), 'SEQUENCE:1', 'CLASS:CONFIDENTIAL']);
        expect(await readerSees(cal)).toEqual({ open: [], blocks: [3] });
    });

    test('adds a private date to a public copy, and that date alone is hidden', async () => {
        const { guest, cal } = await guestWithColleague();
        const uid = crypto.randomUUID();
        await mailTo(guest, uid, [...DAILY, 'SEQUENCE:0']);
        await mailTo(guest, uid, [...at('03'), 'RECURRENCE-ID:20270303T090000Z', 'SEQUENCE:1', 'CLASS:PRIVATE']);

        const read = await readMarch(reader, cal);
        expect(openDays(read)).toEqual([1, 2, 4, 5]);
        expect(days(read.blocks)).toEqual([3]);
    });

    test('to single dates stays hidden once the whole series replaces them, whatever that message says', async () => {
        const { guest, cal } = await guestWithColleague();
        const uid = newUid();
        await mailTo(guest, uid, [...at('02'), 'RECURRENCE-ID:20270302T090000Z', 'SEQUENCE:0', 'CLASS:PRIVATE']);
        await mailTo(guest, uid, [...at('03'), 'RECURRENCE-ID:20270303T090000Z', 'SEQUENCE:0']);
        // 2 March is no exception of the series, so only the series itself can keep it hidden.
        await mailTo(
            guest,
            uid,
            [...DAILY, 'SEQUENCE:1'],
            [...at('03'), 'RECURRENCE-ID:20270303T090000Z', 'SEQUENCE:1'],
        );

        expect((await heldBy(cal)).map((row) => [row.recurrenceDate, row.visibility]).toSorted()).toEqual([
            [null, 'private'],
            ['2027-03-03', 'private'],
        ]);
        expect(await readerSees(cal)).toEqual({ open: [], blocks: [1, 2, 3, 4, 5] });
    });

    test('to one more single date is hidden when the guest hid one, and is free only when its message says so', async () => {
        const { guest, cal } = await guestWithColleague();
        const uid = newUid();
        const dated = (day: string) => [...at(day), `RECURRENCE-ID:202703${day}T090000Z`, 'SEQUENCE:0'];
        await mailTo(guest, uid, dated('02'));
        await mailTo(guest, uid, dated('03'));
        const hidden = dateOf(await heldBy(cal), '2027-03-03');
        await save(guest, cal, hidden.id, { visibility: 'private', availability: 'free' });
        const first = dateOf(await heldBy(cal), '2027-03-02');
        await save(guest, cal, first.id, { availability: 'free' });

        await mailTo(guest, uid, dated('04'));
        await mailTo(guest, uid, [...dated('05'), 'TRANSP:TRANSPARENT']);
        const marks = (await heldBy(cal)).map((row) => [row.recurrenceDate, row.visibility, row.availability]);
        expect(marks.toSorted()).toEqual([
            ['2027-03-02', 'public', 'free'],
            ['2027-03-03', 'private', 'free'],
            ['2027-03-04', 'private', 'busy'],
            ['2027-03-05', 'private', 'free'],
        ]);
    });

    test('to one date that arrives twice shows a colleague only the newest', async () => {
        const { guest, cal } = await guestWithColleague();
        const uid = crypto.randomUUID();
        const third = [...at('03'), 'RECURRENCE-ID:20270303T090000Z'];
        const secret = [...third, `LOCATION:${SECRET} place`, 'CLASS:PRIVATE', 'SEQUENCE:1'];
        await mailTo(guest, uid, secret, [...third, 'SEQUENCE:1']);

        expect((await heldBy(cal)).map((row) => row.location)).toEqual([null]);
        expect((await readMarch(reader, cal)).text).not.toContain(`${SECRET} place`);
    });

    test('to a date the guest holds leaves nothing of an older version of that date in the series', async () => {
        const { guest, cal } = await guestWithColleague();
        const uid = crypto.randomUUID();
        const third = [...at('03'), 'RECURRENCE-ID:20270303T090000Z'];
        await mailTo(guest, uid, [...third, 'SEQUENCE:0']);
        await mailTo(
            guest,
            uid,
            [...DAILY, 'SEQUENCE:1'],
            [...third, 'SEQUENCE:1', `LOCATION:${SECRET} place`, 'CLASS:PRIVATE'],
            [...third, 'SEQUENCE:2', 'LOCATION:Open place'],
        );

        expect((await heldBy(cal)).map((row) => [row.recurrenceDate, row.location])).toEqual([
            [null, null],
            ['2027-03-03', 'Open place'],
        ]);
        expect(await textOf(cal, uid)).not.toContain(`${SECRET} place`);
        expect((await readMarch(reader, cal)).text).not.toContain(`${SECRET} place`);
    });

    test('keeps its bytes when a device puts back the mark it holds', async () => {
        const { guest, cal } = await guestWithColleague();
        const uid = newUid();
        await mailTo(guest, uid, [...at('03'), 'SEQUENCE:0', 'CLASS:PRIVATE']);
        const { calendar } = await getHome(guest.id);
        const { uri } = findOrFail(await calendar.listResources(cal.id), (row) => row.uid === uid);
        const text = await textOf(cal, uid);
        // Lines follow the CLASS, so one written anew would move.
        expect(text).toMatch(/CLASS:PRIVATE\r\n(?:.+\r\n)*SEQUENCE/);

        expect(await putResource(calendar, cal.id, uri, text)).toMatchObject({ ok: true, unchanged: true });
        expect(await textOf(cal, uid)).toBe(text);
    });

    test("is the guest's own to set from a device, and to open again", async () => {
        const { guest, cal } = await guestWithColleague();
        const uid = newUid();
        await mailTo(guest, uid, [...at('03'), 'SEQUENCE:0']);
        const { calendar } = await getHome(guest.id);
        const { uri } = findOrFail(await calendar.listResources(cal.id), (row) => row.uid === uid);
        const put = async (edit: (text: string) => string) => {
            const body = edit(await resourceTextOf(calendar, cal.id, uri));
            return putResource(calendar, cal.id, uri, body);
        };
        const stating = (line: string) => (text: string) =>
            text.replace(/^CLASS.*\r\n/m, '').replace('END:VEVENT', `${line}SUMMARY:Not yours\r\nEND:VEVENT`);

        await put(stating('CLASS;X-EIGEN-USER=forged:PRIVATE\r\n'));
        expect(await readerSees(cal)).toEqual({ open: [], blocks: [3] });
        const text = await textOf(cal, uid);
        expect(text).toContain('\r\nCLASS:PRIVATE\r\n');
        expect(text).not.toContain('Not yours');

        // A device that states no CLASS says nothing about it.
        await put(stating(''));
        expect(await readerSees(cal)).toEqual({ open: [], blocks: [3] });
        expect(await put((stored) => stored)).toMatchObject({ ok: true, unchanged: true });

        await put(stating('CLASS:PUBLIC\r\n'));
        expect((await readMarch(reader, cal)).open).toMatchObject([{ title: `${SECRET} title`, visibility: 'public' }]);
    });

    test('by relay is filed private, and so is the file an outside guest gets', async () => {
        const { guest, cal: guestCal } = await guestWithColleague();
        const cal = await sharedCalendar();
        const uid = newUid();
        const plain = [`SUMMARY:${SECRET} title`, ...at('03')];
        const [event] = await stored(cal, uid, veventOf(uid, [...plain, 'CLASS:PRIVATE']));
        const attendees = [guest.email, 'outside@else.test'].map((email) => ({
            email,
            status: 'pending',
            role: 'required',
        }));
        await save(owner, cal, event.id, { data: { attendees } });

        expect(await readerSees(guestCal)).toEqual({ open: [], blocks: [3] });
        const mail = await eventually(
            async () => sent.mock.calls.map(([sentMail]) => sentMail).find((sentMail) => sentMail.icalEvent),
            'the invitation by mail',
        );
        expect(String(mail.icalEvent?.content)).toContain('\r\nCLASS:PRIVATE\r\n');
    });

    test('by relay hides the copy when the organizer made the event private, and no later save opens it', async () => {
        const { guest, cal: guestCal } = await guestWithColleague();
        const cal = await sharedCalendar();
        const uid = newUid();
        const [event] = await stored(cal, uid, veventOf(uid, [`SUMMARY:${SECRET} title`, ...at('03')]));
        const attendees = [{ email: guest.email, status: 'pending', role: 'required' }];
        await save(owner, cal, event.id, { data: { attendees } });
        expect((await readMarch(reader, guestCal)).open).toHaveLength(1);

        const { calendar } = await getHome(owner.id);
        const text = await textOf(cal, uid);
        await putResource(calendar, cal.id, `${uid}.ics`, text.replace('END:VEVENT', 'CLASS:PRIVATE\r\nEND:VEVENT'));
        await save(owner, cal, event.id, { title: `${SECRET} renamed` });
        expect(await readerSees(guestCal)).toEqual({ open: [], blocks: [3] });

        await putResource(calendar, cal.id, `${uid}.ics`, text);
        await save(owner, cal, event.id, { title: `${SECRET} open again` });
        expect(await readerSees(guestCal)).toEqual({ open: [], blocks: [3] });
        expect(await heldBy(guestCal)).toMatchObject([{ title: `${SECRET} open again`, visibility: 'private' }]);
    });

    test("starts with the message's free, and later messages leave the guest's own alone", async () => {
        const { guest, cal } = await guestWithColleague();
        const uid = newUid();
        await mailTo(guest, uid, [...DAILY, 'SEQUENCE:0', 'TRANSP:TRANSPARENT']);
        const [copy] = await heldBy(cal);
        expect(copy.availability).toBe('free');

        await mailTo(guest, uid, [...DAILY, 'SEQUENCE:1', 'LOCATION:Elsewhere', 'TRANSP:OPAQUE']);
        // A date the copy lacks takes the copy's.
        await mailTo(guest, uid, [...at('03'), 'RECURRENCE-ID:20270303T090000Z', 'SEQUENCE:2']);
        expect((await heldBy(cal)).map((row) => row.availability)).toEqual(['free', 'free']);

        await save(guest, cal, copy.id, { availability: 'busy' });
        await mailTo(guest, uid, [...DAILY, 'SEQUENCE:3', 'LOCATION:Here', 'TRANSP:TRANSPARENT']);
        const held = await heldBy(cal);
        expect(held.map((row) => row.availability)).toEqual(['busy', 'busy']);
        expect(masterOf(held).location).toBe('Here');
    });

    test('gives a date it brings back the free of its series', async () => {
        const { guest, cal } = await guestWithColleague();
        const uid = newUid();
        const third = [...at('03'), 'RECURRENCE-ID:20270303T090000Z'];
        await mailTo(guest, uid, [...DAILY, 'SEQUENCE:0', 'TRANSP:TRANSPARENT'], [...third, 'STATUS:CANCELLED']);
        await mailTo(guest, uid, [...third, 'SEQUENCE:1']);
        expect(dateOf(await heldBy(cal), '2027-03-03')).toMatchObject({ status: 'confirmed', availability: 'free' });
    });

    test('to a single date the guest made free keeps that date free once its series replaces it, and frees no other', async () => {
        const { guest, cal } = await guestWithColleague();
        const uid = newUid();
        const third = [...at('03'), 'RECURRENCE-ID:20270303T090000Z'];
        await mailTo(guest, uid, [...third, 'SEQUENCE:0']);
        const [copy] = await heldBy(cal);
        await save(guest, cal, copy.id, { availability: 'free' });

        await mailTo(guest, uid, [...DAILY, 'SEQUENCE:1'], [...third, 'SEQUENCE:1']);
        expect((await heldBy(cal)).map((row) => [row.recurrenceDate, row.availability])).toEqual([
            [null, 'busy'],
            ['2027-03-03', 'free'],
        ]);
    });

    test("is the guest's to mark in the web app, and nothing else of it", async () => {
        const { guest, cal } = await guestWithColleague();
        const uid = newUid();
        await mailTo(guest, uid, [...DAILY, 'SEQUENCE:0']);
        const [copy] = await heldBy(cal);
        const marks = { visibility: 'private', availability: 'free' };

        const following = { ...marks, scope: 'this-and-following', occurrence: '2027-03-03' };
        expect((await call(guest, 'PUT', eventUrl(cal, copy.id), following)).status).toBe(400);
        expect(await markLines(cal, uid)).toEqual([]);

        await save(guest, cal, copy.id, { title: 'Mine', scope: 'this', occurrence: '2027-03-02' });
        expect(await heldBy(cal)).toHaveLength(1);

        const once = { title: 'Mine', availability: 'free', scope: 'this', occurrence: '2027-03-03' };
        expect(await save(guest, cal, copy.id, once)).toMatchObject({
            title: `${SECRET} title`,
            recurrenceDate: '2027-03-03',
            availability: 'free',
        });
        expect(await save(guest, cal, copy.id, { title: 'Mine', ...marks })).toMatchObject({
            title: `${SECRET} title`,
            ...marks,
        });
        expect(await readerSees(cal)).toEqual({ open: [], blocks: [] });
        expect(sent).not.toHaveBeenCalled();
    });

    test("lands private in another owner's calendar when the guest says so in the same save", async () => {
        const { guest, cal } = await guestWithColleague();
        const theirs = await sharedCalendar();
        await share(owner, theirs, [
            { targetId: guest.id, permission: 'write' },
            { targetId: reader.id, permission: 'read' },
        ]);
        const uid = newUid();
        await mailTo(guest, uid, [...at('03'), 'SEQUENCE:0']);
        const [copy] = await heldBy(cal);
        const target = { targetOwnerId: theirs.owner, targetCalendarId: theirs.id };

        const moved = await assertJson<CalendarEvent>(
            await call(guest, 'PUT', `${eventUrl(cal, copy.id)}/move`, {
                ...target,
                title: 'Mine',
                visibility: 'private',
            }),
        );
        expect(moved).toMatchObject({ title: `${SECRET} title`, visibility: 'private' });
        expect(await readerSees(theirs)).toEqual({ open: [], blocks: [3] });
    });

    test('takes the free a device states, and keeps its own when the device states none', async () => {
        const { guest, cal } = await guestWithColleague();
        const uid = newUid();
        await mailTo(guest, uid, [...at('03'), 'SEQUENCE:0']);
        const { calendar } = await getHome(guest.id);
        const { uri } = findOrFail(await calendar.listResources(cal.id), (row) => row.uid === uid);
        const putStating = async (line: string) => {
            const text = (await textOf(cal, uid)).replace(/^TRANSP.*\r\n/m, '');
            const put = await putResource(calendar, cal.id, uri, text.replace('END:VEVENT', `${line}END:VEVENT`));
            expect(put.ok).toBe(true);
            return (await heldBy(cal))[0].availability;
        };

        expect(await putStating('TRANSP:TRANSPARENT\r\n')).toBe('free');
        expect(await putStating('')).toBe('free');
        expect(await putStating('TRANSP:OPAQUE\r\n')).toBe('busy');
    });

    // The organizer's daily series of five days, its guest's copy, and what the guest made of that copy.
    async function invitedSeries(marks: object) {
        const { guest, cal: guestCal } = await guestWithColleague();
        const cal = await sharedCalendar();
        const attendees = [{ email: guest.email, status: 'pending', role: 'required' }];
        const daily = { ...TIMES, startTime: '2027-03-01T09:00:00Z', endTime: '2027-03-01T10:00:00Z' };
        const series = await create(cal, { title: SECRET, rrule: 'FREQ=DAILY;COUNT=5', ...daily, data: { attendees } });
        const [copy] = await eventually(async () => {
            const held = await heldBy(guestCal);
            return held.length > 0 && held;
        }, 'the invitation');
        await save(guest, guestCal, copy.id, marks);
        return { guest, guestCal, cal, series };
    }

    // Runs a save of the organizer and holds back its messages to other Homes, in the order they were sent.
    async function messagesOf(run: () => Promise<unknown>, count: number) {
        const push = spyOn(relay, 'pushToHomes').mockResolvedValue(undefined);
        try {
            await run();
            await eventually(async () => push.mock.calls.length === count, `${count} messages`);
            return push.mock.calls.map(([homes, message]) => ({ homes: [...homes], message }));
        } finally {
            push.mockRestore();
        }
    }

    const FROM_THIRD = { scope: 'this-and-following', occurrence: '2027-03-03' };

    test.each([
        ['after', (sent: Sent[]) => sent],
        ['before', (sent: Sent[]) => sent.toReversed()],
    ])('keeps what the guest set when its organizer splits it, the old series heard %s the new', async (_, order) => {
        const marks = { visibility: 'private', availability: 'free' };
        const own = { reminders: [{ type: 'notification', minutes: 5 }], color: '#ff0000' };
        const { guestCal, cal, series } = await invitedSeries({ ...marks, data: own });

        const split = () => save(owner, cal, series.id, { title: `${SECRET} later`, ...FROM_THIRD });
        for (const { homes, message } of order(await messagesOf(split, 2))) await relay.pushToHomes(homes, message);

        const held = await heldBy(guestCal);
        expect(held.map((row) => row.title).toSorted()).toEqual([SECRET, `${SECRET} later`]);
        for (const row of held) expect(row).toMatchObject({ ...marks, data: own });
        expect(await readerSees(guestCal)).toEqual({ open: [], blocks: [] });
    });

    test('stays private when its organizer splits it at its first date', async () => {
        const { guestCal, cal, series } = await invitedSeries({ visibility: 'private' });
        const from = { ...FROM_THIRD, occurrence: '2027-03-01' };
        await save(owner, cal, series.id, { title: `${SECRET} renamed`, ...from });

        await eventually(async () => (await heldBy(guestCal))[0].title !== SECRET, 'the renamed series');
        expect(await readerSees(guestCal)).toEqual({ open: [], blocks: [1, 2, 3, 4, 5] });
    });

    test('hides the whole later half when a device hid one of its dates', async () => {
        const { guest, guestCal, cal, series } = await invitedSeries({});
        await save(owner, cal, series.id, {
            title: SECRET,
            location: 'Room 4',
            scope: 'this',
            occurrence: '2027-03-04',
        });
        await eventually(async () => (await heldBy(guestCal)).length === 2, 'the edited date');
        const { calendar } = await getHome(guest.id);
        const { uri } = findOrFail(await calendar.listResources(guestCal.id), (row) => row.uid === series.uid);
        const text = await textOf(guestCal, series.uid);
        const hidden = text.replace('LOCATION:Room 4\r\n', 'LOCATION:Room 4\r\nCLASS:PRIVATE\r\n');
        expect((await putResource(calendar, guestCal.id, uri, hidden)).ok).toBe(true);

        await save(owner, cal, series.id, { description: 'Later', ...FROM_THIRD });
        await eventually(
            async () => new Set((await heldBy(guestCal)).map((row) => row.uid)).size === 2,
            'the later half',
        );
        const read = await readMarch(reader, guestCal);
        expect({ open: openDays(read), blocks: days(read.blocks) }).toEqual({ open: [1, 2], blocks: [3, 4, 5] });
    });

    test('to one date stays hidden when a split gives that date a new series', async () => {
        const { guest, cal: guestCal } = await guestWithColleague();
        const cal = await sharedCalendar();
        const series = await create(cal, { title: SECRET, rrule: 'FREQ=DAILY;COUNT=5' });
        const attendees = [{ email: guest.email, status: 'pending', role: 'required' }];
        await save(owner, cal, series.id, { data: { attendees }, scope: 'this', occurrence: '2027-03-05' });
        const [copy] = await eventually(async () => {
            const held = await heldBy(guestCal);
            return held.length > 0 && held;
        }, 'the invitation');
        await save(guest, guestCal, copy.id, { visibility: 'private' });

        // The old series cancels its date, which takes the guest's whole copy of it away.
        const split = () =>
            save(owner, cal, series.id, { location: 'Room 4', scope: 'this-and-following', occurrence: '2027-03-04' });
        for (const { homes, message } of await messagesOf(split, 2)) await relay.pushToHomes(homes, message);
        const [later, ...rest] = await heldBy(guestCal);
        expect(rest).toEqual([]);
        expect(later.uid).not.toBe(copy.uid);
        expect(await readerSees(guestCal)).toEqual({ open: [], blocks: [5] });
    });

    test("takes nothing from a copy that another organizer's split names", async () => {
        const { guestCal, cal, series } = await invitedSeries({ visibility: 'private' });
        const split = () => save(owner, cal, series.id, { title: 'Later', ...FROM_THIRD });
        const [{ homes, message }] = await messagesOf(split, 2);
        if (message.type !== 'calendar:request') throw new Error(`the split sent ${message.type} first`);
        const link = { ...message.link, organizerUserId: testRef(writer.id) };
        await relay.pushToHomes(homes, { ...message, link });

        const later = findOrFail(await heldBy(guestCal), (row) => row.title === 'Later');
        expect(later.visibility).toBe('public');
    });
});
