// A calendar event with a Meeting of its own, through the calendar routes: the line and the link in the stored file,
// the Meeting's row in the Home that owns the calendar, and what each save, move and delete does to the three.

import { afterEach, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test';
import path from 'node:path';
import { teamOwnerId } from '@workspace/lib/types';
import type { CalendarEvent, CalendarEventDetail } from '@workspace/lib/types/calendar';
import type { MeetingAccess } from '@workspace/lib/types/call';
import { SSEventType } from '@workspace/lib/types/sse';
import { textWithCall } from '../../lib/calendar/event-call';
import * as propagation from '../../lib/calendar/invite-propagation';
import { getPublicAppUrl } from '../../lib/config/env';
import { PATHS } from '../../lib/config/paths';
import { getPublicConfig } from '../../lib/config/server-config';
import { getServerSettings, updateServerSettings } from '../../lib/config/server-settings';
import { ApiError } from '../../lib/core';
import { getHome } from '../../lib/home';
import { sizeHome } from '../../lib/home/home-jobs';
import { parseIcs } from '../../lib/ical';
import * as mailer from '../../lib/mailer/mailer';
import { defaultCalendarOf, drawnFrom, eventsUrl, receiveMailed, storedEvents } from '../calendar-test-helpers';
import { davRequest } from '../dav-test-helpers';
import { readRows } from '../db-test-helpers';
import { vcal, veventOf } from '../ics-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    addMember,
    assertJson,
    authedRequest,
    call,
    collectSSE,
    createTeam,
    freshUser,
    getTestContext,
} from '../setup';
import { eventually, findOrFail, present } from '../wait-test-helpers';

const MB = 1024 * 1024;
const MAILED = { email: 'mailed@else.test', status: 'pending', role: 'required' };
const LINE = /^X-EIGEN-CALL:(.*)$/gm;

let ctx: TestContext;
let anna: TestUser;
let url: string;
let calendarId: string;

beforeAll(async () => {
    ctx = await getTestContext();
    anna = await freshUser('Anna');
    calendarId = await defaultCalendarOf(anna);
    url = eventsUrl(anna, calendarId);
});

afterEach(() => mock.restore());

const linkOf = (ownerId: string, callId: string | null) =>
    `${getPublicAppUrl('VITE_APP_MEET_URL', '/meet')}/${ownerId}/${callId}`;

const single = {
    title: 'Budget',
    startTime: new Date('2027-01-04T09:00:00Z'),
    endTime: new Date('2027-01-04T10:00:00Z'),
    allDay: false,
    timezone: 'UTC',
};
// Four Mondays from 4 January 2027.
const weekly = { ...single, title: 'Weekly', rrule: 'FREQ=WEEKLY;COUNT=4' };

const create = async (body: object, user = anna, at = url) =>
    assertJson<CalendarEvent>(await call(user, 'POST', at, body));
const save = async (id: string, body: object) =>
    assertJson<CalendarEvent>(await call(anna, 'PUT', `${url}/${id}`, body));
const read = async (id: string, user = anna, at = url) =>
    assertJson<CalendarEventDetail>(await call(user, 'GET', `${at}/${id}`));

type MeetingRow = { id: string; title: string; access: MeetingAccess; createdBy: string; createdAt: number };

// Every Meeting an owner has, none while the Home has no calls.db.
async function meetingsOf(ownerId: string): Promise<MeetingRow[]> {
    const file = path.join((await getHome(ownerId)).homeDir, PATHS.CALLS.DB);
    if (!(await Bun.file(file).exists())) return [];
    return readRows<MeetingRow>(file, 'SELECT * FROM meetings ORDER BY id');
}

async function meetingOf(ownerId: string, callId: string | null): Promise<MeetingRow | undefined> {
    return (await meetingsOf(ownerId)).find((row) => row.id === callId);
}

// The stored file of an event, its folded lines joined.
async function fileOf(ownerId: string, event: Pick<CalendarEvent, 'calendarId' | 'uri'>): Promise<string> {
    const { calendar } = await getHome(ownerId);
    const resource = present(await calendar.getResource(event.calendarId, event.uri), 'the stored file');
    return new TextDecoder()
        .decode(resource.bytes)
        .replace(/\r\n[ \t]/g, '')
        .replaceAll('\r', '');
}

const linesIn = (file: string) => [...file.matchAll(LINE)].map(([, id]) => id);

// Each VEVENT of one series as its date, its Location and its description.
async function textsOf(ownerId: string, uid: string): Promise<Record<string, [string | null, string | null]>> {
    const { calendar } = await getHome(ownerId);
    const rows = (await calendar.getEventsByUid(uid)).filter((row) => row.status !== 'cancelled');
    return Object.fromEntries(rows.map((row) => [row.recurrenceDate ?? 'series', [row.location, row.description]]));
}

async function withFullHome(ownerId: string, act: () => Promise<void>): Promise<void> {
    const original = getServerSettings().quotas.homeDataMaxMB;
    const { used } = (await sizeHome(await getHome(ownerId), [])).homeData;
    await updateServerSettings({ quotas: { homeDataMaxMB: used / MB } });
    try {
        await act();
    } finally {
        await updateServerSettings({ quotas: { homeDataMaxMB: original } });
    }
}

describe('A new event with a call', () => {
    test("makes a Meeting in the calendar's Home, one line in the file and the link in Location", async () => {
        const event = await create({ ...single, call: { access: 'restricted' } });
        const { callId } = event;
        expect(await meetingOf(anna.id, callId)).toMatchObject({
            id: String(callId),
            title: 'Budget',
            access: 'restricted',
            createdBy: anna.id,
        });
        expect(event.location).toBe(linkOf(anna.id, callId));
        expect(event.description).toBeNull();
        expect(linesIn(await fileOf(anna.id, event))).toEqual([String(callId)]);
        expect(await read(event.id)).toMatchObject({ callId, callAccess: 'restricted' });
    });

    test('puts the link on the first line of the description when Location is taken', async () => {
        const event = await create({
            ...single,
            location: 'Room 4',
            description: 'Bring cake',
            call: { access: 'trusted' },
        });
        expect(event.location).toBe('Room 4');
        expect(event.description).toBe(`${linkOf(anna.id, event.callId)}\nBring cake`);
    });

    test('an event without one has no line, no type and no Meeting', async () => {
        const before = await meetingsOf(anna.id);
        const event = await create({ ...single, call: null });
        expect(await read(event.id)).toMatchObject({ callId: null, callAccess: null, location: null });
        expect(await meetingsOf(anna.id)).toEqual(before);
    });

    test('every occurrence and every edited date of a series names the one Meeting', async () => {
        const event = await create({ ...weekly, title: 'Named', call: { access: 'trusted' } });
        await save(event.id, { scope: 'this', occurrence: '2027-01-11', title: 'Named alone' });
        const range = url.replace(
            /events$/,
            `event-range/${Date.UTC(2027, 0, 1) / 1000}/${Date.UTC(2027, 1, 1) / 1000}`,
        );
        const shown = await drawnFrom(await call(anna, 'GET', range));
        const ours = shown.filter((row) => row.uid === event.uid);
        expect(ours.map((row) => row.callId)).toEqual(Array(4).fill(event.callId));
    });
});

describe('A save of an event with a call', () => {
    test('a new type alone writes no event, tells no guest and still judges the etag', async () => {
        const event = await create({ ...single, data: { attendees: [MAILED] }, call: { access: 'trusted' } });
        const told = spyOn(propagation, 'tellGuests');
        const mailed = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        const path = `${url}/${event.id}`;
        expect((await call(anna, 'PUT', path, { call: { access: 'open' }, etag: 'stale' })).status).toBe(412);
        expect((await read(event.id)).callAccess).toBe('trusted');
        const saved = await save(event.id, { call: { access: 'open' }, etag: event.etag });
        expect(saved).toMatchObject({ id: event.id, etag: event.etag, callId: event.callId });
        expect((await read(event.id)).callAccess).toBe('open');
        await Promise.all(told.mock.results.map((result) => result.value));
        expect(mailed).not.toHaveBeenCalled();
    });

    test('a new type alone tells the open editors to read the event again, and the same type tells nobody', async () => {
        const event = await create({ ...single, call: { access: 'trusted' } });
        const sse = await collectSSE(anna.id);
        const updates = () => sse.events.filter(({ type }) => type === SSEventType.CALENDAR_EVENT_UPDATED).length;
        try {
            await save(event.id, { call: { access: 'trusted' } });
            await save(event.id, { call: { access: 'open' } });
            expect(updates()).toBe(1);
            await assertJson(
                await call(anna, 'PUT', `${url}/${event.id}/move`, {
                    targetCalendarId: calendarId,
                    call: { access: 'restricted' },
                }),
            );
            expect(updates()).toBe(2);
        } finally {
            sse.stop();
        }
    });

    test('a new type for a Meeting deleted at the same moment is no error', async () => {
        const event = await create({ ...single, call: { access: 'trusted' } });
        const { calls } = await getHome(anna.id);
        const meeting = await calls.getMeeting(String(event.callId));
        await calls.deleteMeeting(String(event.callId));
        spyOn(calls, 'getMeeting').mockResolvedValueOnce(meeting);
        const saved = await save(event.id, { title: 'Renamed', call: { access: 'open' } });
        expect(saved).toMatchObject({ title: 'Renamed', callId: event.callId });
    });

    test.each([
        ['no Location', { location: null }],
        ['an empty Location', { location: '' }],
        ['every field as it is', { title: 'Budget', location: '', description: '', call: { access: 'trusted' } }],
    ])('a form that sends %s back changes nothing', async (_, body) => {
        const event = await create({ ...single, data: { attendees: [MAILED] }, call: { access: 'trusted' } });
        const told = spyOn(propagation, 'tellGuests');
        expect((await save(event.id, body)).etag).toBe(event.etag);
        expect(told).not.toHaveBeenCalled();
    });

    test('a Location typed over the link moves the link to the description, for an edited date too', async () => {
        const event = await create({ ...weekly, call: { access: 'trusted' } });
        const link = linkOf(anna.id, event.callId);
        await save(event.id, { scope: 'this', occurrence: '2027-01-11', description: 'Alone' });
        await save(event.id, { scope: 'this', occurrence: '2027-01-18', location: 'Room 9' });
        expect(await textsOf(anna.id, event.uid)).toEqual({
            series: [link, null],
            '2027-01-11': [link, 'Alone'],
            '2027-01-18': ['Room 9', link],
        });
        await save(event.id, { location: 'Room 4' });
        expect(await textsOf(anna.id, event.uid)).toEqual({
            series: ['Room 4', link],
            '2027-01-11': ['Room 4', `${link}\nAlone`],
            '2027-01-18': ['Room 9', link],
        });
    });

    test('the whole series saved from a date with its own Location holds the link once', async () => {
        const event = await create({ ...weekly, call: { access: 'trusted' } });
        const link = linkOf(anna.id, event.callId);
        await save(event.id, { scope: 'this', occurrence: '2027-01-18', location: 'Room 9' });
        await save(event.id, { scope: 'all', occurrence: '2027-01-18', description: 'Agenda' });
        expect(await textsOf(anna.id, event.uid)).toEqual({
            series: [link, 'Agenda'],
            '2027-01-18': ['Room 9', `${link}\nAgenda`],
        });
    });

    test.each([
        ['keeps the call', {}],
        ['gives it another type', { call: { access: 'open' } }],
        ['removes the call', { call: null }],
        ['splits the series before both dates', { scope: 'this-and-following', occurrence: '2027-01-11' }],
    ])('a new description reaches a date with only its own Location, in a save that %s', async (_, how) => {
        const event = await create({ ...weekly, description: 'Notes', call: { access: 'trusted' } });
        await save(event.id, { scope: 'this', occurrence: '2027-01-18', location: 'Room 9' });
        await save(event.id, { scope: 'this', occurrence: '2027-01-25', location: 'Room 9', description: 'Mine' });
        const saved = await save(event.id, {
            scope: 'all',
            occurrence: '2027-01-04',
            location: '',
            description: 'Agenda',
            ...how,
        });
        const link = saved.callId && linkOf(anna.id, saved.callId);
        const before = link ? `${link}\n` : '';
        expect(await textsOf(anna.id, saved.uid)).toEqual({
            series: [link, 'Agenda'],
            '2027-01-18': ['Room 9', `${before}Agenda`],
            '2027-01-25': ['Room 9', `${before}Mine`],
        });
    });

    test("a date with another call's link keeps it when its series gets a new text", async () => {
        const event = await create({ ...weekly, call: { access: 'trusted' } });
        const other = await create({ ...single, call: { access: 'trusted' } });
        const [link, otherLink] = [linkOf(anna.id, event.callId), linkOf(anna.id, other.callId)];
        await save(event.id, { scope: 'this', occurrence: '2027-01-18', description: otherLink });
        await save(event.id, { scope: 'all', occurrence: '2027-01-04', description: 'Agenda' });
        expect((await textsOf(anna.id, event.uid))['2027-01-18']).toEqual([link, otherLink]);
    });

    test('a description sent back as it was moves no link that a date has inside a sentence', async () => {
        const event = await create({ ...weekly, description: 'Notes', call: { access: 'trusted' } });
        const description = `Notes\n${linkOf(anna.id, event.callId)}`;
        await save(event.id, { scope: 'this', occurrence: '2027-01-18', location: 'Room 9', description });
        await save(event.id, { title: 'Renamed', description: 'Notes' });
        expect((await textsOf(anna.id, event.uid))['2027-01-18']).toEqual(['Room 9', description]);
    });

    test('adding one to an event that has none tells its guests of the new Location', async () => {
        const event = await create({ ...single, data: { attendees: [MAILED] } });
        const told = spyOn(propagation, 'tellGuests');
        const mailed = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        const saved = await save(event.id, { call: { access: 'open' } });
        expect(saved.location).toBe(linkOf(anna.id, saved.callId));
        expect((await meetingOf(anna.id, saved.callId))?.access).toBe('open');
        await Promise.all(told.mock.results.map((result) => result.value));
        const [[mail]] = mailed.mock.calls;
        const sent = String(mail.icalEvent?.content).replace(/\r\n[ \t]/g, '');
        expect(sent).toContain(`LOCATION:${saved.location}`);
        expect(sent).not.toContain('X-EIGEN');
    });

    test('its Meeting takes the title typed in the same save, cut to the length a Meeting holds', async () => {
        const event = await create(single);
        const saved = await save(event.id, { title: 'x'.repeat(250), call: { access: 'trusted' } });
        expect((await meetingOf(anna.id, saved.callId))?.title).toBe('x'.repeat(200));
    });

    test('every link that is there as text already gives way to the new one, and other text stays', async () => {
        const old = linkOf(anna.id, crypto.randomUUID());
        const meet = getPublicAppUrl('VITE_APP_MEET_URL', '/meet');
        const others = `Join: LINK.\n${meet}/\n${meet}/a/b/c\nhttps://else.test/meet/a/b\nhttps://else.test/?at=${old}`;
        const typed = { location: `${old}/?from=mail`, description: others.replace('LINK', linkOf('other', 'one')) };
        const texts = { location: null, description: `Old: ${old}` };

        const event = await create({ ...weekly, ...typed });
        await save(event.id, { scope: 'this', occurrence: '2027-01-11', ...texts });
        const saved = await save(event.id, { call: { access: 'trusted' } });
        const link = linkOf(anna.id, saved.callId);
        expect(await textsOf(anna.id, event.uid)).toEqual({
            series: [link, others.replace('LINK', link)],
            '2027-01-11': [null, `Old: ${link}`],
        });

        const born = await create({ ...single, ...typed, call: { access: 'trusted' } });
        const own = linkOf(anna.id, born.callId);
        expect(born).toMatchObject({ location: own, description: others.replace('LINK', own) });
    });

    test('the links of a long description are replaced in one pass', async () => {
        const { calendar } = await getHome(anna.id);
        const old = linkOf('other', 'one');
        const sliced = spyOn(String.prototype, 'slice');
        const { description } = textWithCall(
            calendar,
            { location: 'Room 4', description: `${old} `.repeat(500) },
            { does: 'add', callId: 'new' },
        );
        // What was cut out of the text, all links together, is no more than the few passes a reader makes over it.
        const cut = sliced.mock.results.reduce((sum, { value }) => sum + String(value).length, 0);
        sliced.mockRestore();
        expect(description).toBe(`${linkOf(anna.id, 'new')} `.repeat(500));
        expect(cut).toBeLessThan(10 * String(description).length);
    });

    test('a description typed while adding one reaches a date with its own Location too', async () => {
        const event = await create(weekly);
        await save(event.id, { scope: 'this', occurrence: '2027-01-11', location: 'Room 1' });
        const saved = await save(event.id, { description: 'Agenda', call: { access: 'trusted' } });
        const link = linkOf(anna.id, saved.callId);
        expect(await textsOf(anna.id, event.uid)).toEqual({
            series: [link, 'Agenda'],
            '2027-01-11': ['Room 1', `${link}\nAgenda`],
        });
    });

    test('an event whose Meeting was deleted from its call gets a new one, with the new link in place of the old', async () => {
        const event = await create({ ...single, call: { access: 'open' } });
        await (await getHome(anna.id)).calls.deleteMeeting(String(event.callId));
        expect((await read(event.id)).callAccess).toBeNull();
        // The form shows a dead link as text, so a save may leave it or take it out.
        const { location } = event;
        expect(await save(event.id, { title: 'Renamed' })).toMatchObject({ location, callId: event.callId });
        expect((await save(event.id, { location: 'Room 4' })).description).toBeNull();
        await save(event.id, { location });

        const saved = await save(event.id, { call: { access: 'trusted' } });
        expect(saved.callId).not.toBe(event.callId);
        expect(saved).toMatchObject({ location: linkOf(anna.id, saved.callId), description: null });
        expect(linesIn(await fileOf(anna.id, saved))).toEqual([String(saved.callId)]);
        expect((await read(event.id)).callAccess).toBe('trusted');
    });
});

describe('Removing the call', () => {
    test('deletes the Meeting and takes the line and the link out, and leaves the rest of the text', async () => {
        const event = await create({
            ...weekly,
            location: 'Room 4',
            description: 'One\n\nTwo',
            data: { attendees: [MAILED] },
            call: { access: 'trusted' },
        });
        await save(event.id, { scope: 'this', occurrence: '2027-01-11', location: '' });
        const told = spyOn(propagation, 'tellGuests');
        const saved = await save(event.id, { call: null });
        expect(saved.callId).toBeNull();
        expect(await textsOf(anna.id, event.uid)).toEqual({
            series: ['Room 4', 'One\n\nTwo'],
            '2027-01-11': [null, 'One\n\nTwo'],
        });
        expect(linesIn(await fileOf(anna.id, saved))).toEqual([]);
        expect(await meetingOf(anna.id, event.callId)).toBeUndefined();
        expect(told).toHaveBeenCalledTimes(1);
    });

    test('takes the link out of the text the form sends beside it', async () => {
        const event = await create({ ...single, call: { access: 'trusted' } });
        const saved = await save(event.id, {
            title: 'Quiet',
            location: event.location,
            description: 'Note',
            call: null,
        });
        expect(saved).toMatchObject({ title: 'Quiet', location: null, description: 'Note', callId: null });
    });

    test('a refused removal keeps the Meeting', async () => {
        const event = await create({ ...single, call: { access: 'trusted' } });
        expect((await call(anna, 'PUT', `${url}/${event.id}`, { call: null, etag: 'stale' })).status).toBe(412);
        expect((await read(event.id)).callAccess).toBe('trusted');
    });

    test('from an event without one writes nothing', async () => {
        const event = await create(weekly);
        for (const at of [{}, { scope: 'this-and-following', occurrence: '2027-01-18' }]) {
            const saved = await save(event.id, { call: null, ...at });
            expect(saved).toMatchObject({ id: event.id, etag: event.etag });
        }
    });

    test('deleting or cancelling the event keeps the Meeting', async () => {
        const event = await create({ ...single, call: { access: 'trusted' } });
        await save(event.id, { status: 'cancelled' });
        expect((await meetingOf(anna.id, event.callId))?.access).toBe('trusted');
        expect((await call(anna, 'DELETE', `${url}/${event.id}`)).status).toBe(200);
        expect((await meetingOf(anna.id, event.callId))?.access).toBe('trusted');
    });
});

describe('A refused save leaves no Meeting', () => {
    const later = { scope: 'this-and-following', occurrence: '2027-01-18' };
    test.each([
        ['a stale etag', { etag: 'stale' }, 412],
        ['an end before the start', { endTime: new Date('2027-01-01T09:00:00Z') }, 400],
        ['a split at a stale etag', { ...later, etag: 'stale' }, 412],
        ['a split with a rule nobody can read', { ...later, rrule: 'FREQ=HOURLY' }, 400],
        ['a split at a date the series lacks', { ...later, occurrence: '2027-01-19' }, 404],
        ['one date of a series', { scope: 'this', occurrence: '2027-01-18' }, 400],
    ])('%s', async (_, body, status) => {
        const event = await create(weekly);
        const before = await meetingsOf(anna.id);
        const refused = await call(anna, 'PUT', `${url}/${event.id}`, { ...body, call: { access: 'open' } });
        expect(refused.status).toBe(status);
        expect(await meetingsOf(anna.id)).toEqual(before);
        expect(await read(event.id)).toMatchObject({ etag: event.etag, callId: null, location: null });
    });

    test('a create in a calendar that is gone or that ends before it starts', async () => {
        const before = await meetingsOf(anna.id);
        const nowhere = eventsUrl(anna, crypto.randomUUID());
        const open = { access: 'open' };
        expect((await call(anna, 'POST', nowhere, { ...single, call: open })).status).toBe(404);
        const reversed = { ...single, endTime: new Date('2027-01-01T09:00:00Z'), call: open };
        expect((await call(anna, 'POST', url, reversed)).status).toBe(400);
        expect(await meetingsOf(anna.id)).toEqual(before);
    });

    test('a create, an added call and a split over the storage budget', async () => {
        const big = await create({ ...weekly, description: 'x'.repeat(1.5 * MB) });
        const before = await meetingsOf(anna.id);
        await withFullHome(anna.id, async () => {
            const open = { call: { access: 'open' } };
            expect((await call(anna, 'POST', url, { ...single, ...open })).status).toBe(507);
            const grown = { description: 'y'.repeat(2 * MB), ...open };
            expect((await call(anna, 'PUT', `${url}/${big.id}`, grown)).status).toBe(507);
            expect((await call(anna, 'PUT', `${url}/${big.id}`, { ...later, ...open })).status).toBe(507);
        });
        expect(await meetingsOf(anna.id)).toEqual(before);
    });
});

describe('The Meeting and the event are written one after the other', () => {
    async function refuseWrite(): Promise<void> {
        const { calendar } = await getHome(anna.id);
        spyOn(calendar, 'writeResource').mockRejectedValueOnce(new ApiError(507, 'Full'));
    }

    test('a removed Meeting goes after the event, so a refused save leaves it as it was', async () => {
        const event = await create({ ...single, call: { access: 'restricted' } });
        const before = await meetingsOf(anna.id);
        await refuseWrite();
        expect((await call(anna, 'PUT', `${url}/${event.id}`, { call: null })).status).toBe(507);
        expect(await meetingsOf(anna.id)).toEqual(before);
        expect(await read(event.id)).toMatchObject({ etag: event.etag, callAccess: 'restricted' });
    });

    test('a removal is saved although its Meeting can not be deleted', async () => {
        const event = await create({ ...single, call: { access: 'open' } });
        spyOn((await getHome(anna.id)).calls, 'deleteMeeting').mockRejectedValueOnce(new Error('locked'));
        const logged = spyOn(console, 'error').mockImplementation(() => {});
        expect(await save(event.id, { call: null })).toMatchObject({ callId: null, location: null });
        expect(logged).toHaveBeenCalledTimes(1);
    });

    test('a refused save says its own error when the Meeting it made can not be deleted', async () => {
        const event = await create(single);
        const { calls } = await getHome(anna.id);
        await refuseWrite();
        spyOn(calls, 'deleteMeeting').mockRejectedValueOnce(new Error('no undo'));
        const logged = spyOn(console, 'error').mockImplementation(() => {});
        expect((await call(anna, 'PUT', `${url}/${event.id}`, { call: { access: 'open' } })).status).toBe(507);
        expect(logged).toHaveBeenCalledTimes(1);
    });

    test.each(['create', 'update'])('a %s that fails once its event is stored keeps the Meeting', async (kind) => {
        const event = kind === 'update' ? await create(single) : null;
        const { calendar } = await getHome(anna.id);
        const write = calendar.writeResource.bind(calendar);
        spyOn(calendar, 'writeResource').mockImplementationOnce(async (...writes) => {
            await write(...writes);
            spyOn(calendar, 'joinedEvents').mockImplementationOnce(() => {
                throw new Error('unreadable');
            });
        });
        const before = await meetingsOf(anna.id);
        const body = { ...single, title: `Kept ${kind}`, call: { access: 'open' } };
        const failed = await call(anna, event ? 'PUT' : 'POST', event ? `${url}/${event.id}` : url, body);
        expect(failed.status).toBe(500);
        expect(await meetingsOf(anna.id)).toHaveLength(before.length + 1);
        const stored = findOrFail(storedEvents(calendar, calendarId), ({ title }) => title === body.title);
        expect((await meetingOf(anna.id, stored.callId))?.access).toBe('open');
    });
});

describe('Nobody but a save names the Meeting of an event', () => {
    test('a body can name no id, and no type but the three', async () => {
        const other = await create({ ...single, call: { access: 'trusted' } });
        const event = await create({ ...single, callId: other.callId });
        expect(event.callId).toBeNull();
        const saved = await save(event.id, { callId: other.callId, call: { access: 'open', id: other.callId } });
        expect(saved.callId).not.toBe(other.callId);
        expect((await call(anna, 'PUT', `${url}/${event.id}`, { call: { access: 'public' } })).status).toBe(422);
        expect((await read(event.id)).callAccess).toBe('open');
    });

    test("a phone's PUT can't set the line, and one that strips it keeps it; the next web save brings the link back", async () => {
        const event = await create({ ...single, call: { access: 'trusted' } });
        const put = async (uri: string, lines: string[]) =>
            davRequest('PUT', `/dav/calendars/${anna.id}/${calendarId}/${uri}`, {
                email: anna.email,
                headers: { 'Content-Type': 'text/calendar' },
                body: vcal(['BEGIN:VEVENT', ...lines, 'END:VEVENT']),
            });
        const when = [
            'DTSTAMP:20270101T000000Z',
            'DTSTART:20270104T090000Z',
            'DTEND:20270104T100000Z',
            'SUMMARY:Phone',
        ];

        const forged = `forged-${crypto.randomUUID()}`;
        const made = await put(`${forged}.ics`, [`UID:${forged}`, ...when, `X-EIGEN-CALL:${event.callId}`]);
        expect(made.status).toBe(201);
        const { calendar } = await getHome(anna.id);
        const [fake] = await calendar.getEventsByUid(forged);
        expect(fake.callId).toBeNull();
        expect(await fileOf(anna.id, fake)).not.toContain('X-EIGEN-CALL');

        const stripped = [`UID:${event.uid}`, ...when, `X-EIGEN-CALL:${crypto.randomUUID()}`];
        expect((await put(event.uri, stripped)).status).toBe(204);
        const synced = await read(event.id);
        expect(synced).toMatchObject({ title: 'Phone', callId: event.callId, location: null });
        expect(linesIn(await fileOf(anna.id, synced))).toEqual([String(event.callId)]);
        // Its own phone sees the line, like every other of Eigen's.
        const served = await davRequest('GET', `/dav/calendars/${anna.id}/${calendarId}/${event.uri}`, {
            email: anna.email,
        });
        expect((await served.text()).replace(/\r\n[ \t]/g, '')).toContain(`X-EIGEN-CALL:${event.callId}`);

        expect((await save(event.id, { title: 'Phone' })).location).toBe(linkOf(anna.id, event.callId));
    });

    test('an imported file and a mailed invitation bring none', async () => {
        const { callId } = await create({ ...single, call: { access: 'trusted' } });
        const { calendar } = await getHome(anna.id);
        const file = (uid: string, extra: string[] = []) =>
            vcal(
                veventOf(uid, [
                    'DTSTART:20270104T090000Z',
                    'DTEND:20270104T100000Z',
                    'SUMMARY:From outside',
                    `X-EIGEN-CALL:${callId}`,
                    ...extra,
                ]),
            );
        const imported = crypto.randomUUID();
        const answer = await authedRequest(anna.sessionToken, `/calendar/${anna.id}/import?calendarId=${calendarId}`, {
            method: 'POST',
            body: file(imported),
        });
        expect(await assertJson<object>(answer)).toMatchObject({ imported: 1 });
        const mailed = crypto.randomUUID();
        const people = ['ORGANIZER:mailto:olga@else.test', `ATTENDEE:mailto:${anna.email}`];
        const [parsed] = parseIcs(file(mailed, people)).events;
        await receiveMailed(calendar, parsed, 'olga@else.test');
        for (const uid of [imported, mailed]) {
            const [event] = await calendar.getEventsByUid(uid);
            expect(event.callId).toBeNull();
            expect(await fileOf(anna.id, event)).not.toContain('X-EIGEN-CALL');
        }
        const [invitation] = await calendar.getEventsByUid(mailed);
        for (const asked of [{ access: 'open' }, null]) {
            const refused = await call(anna, 'PUT', `${url}/${invitation.id}`, { call: asked });
            expect(refused.status).toBe(400);
        }
    });
});

describe('This and following', () => {
    const later = { scope: 'this-and-following', occurrence: '2027-01-18' };

    // A series with a call and one edited date in each half.
    async function series(): Promise<CalendarEvent> {
        const event = await create({ ...weekly, call: { access: 'restricted' } });
        await save(event.id, { scope: 'this', occurrence: '2027-01-11', location: 'Room 1' });
        await save(event.id, { scope: 'this', occurrence: '2027-01-25', location: 'Room 9' });
        return event;
    }

    test.each([
        ['the same type', {}, 'restricted'],
        ['the type the save picks', { call: { access: 'open' } }, 'open'],
    ] as const)(
        'the later half gets a Meeting of its own with %s, and its link in place of the old',
        async (_, call, access) => {
            const old = await series();
            const born = await save(old.id, { ...later, title: 'Later', location: old.location, ...call });
            expect(born.uid).not.toBe(old.uid);
            expect(born.callId).not.toBe(old.callId);
            expect((await meetingOf(anna.id, born.callId))?.access).toBe(access);
            expect((await meetingOf(anna.id, old.callId))?.access).toBe('restricted');
            expect(linesIn(await fileOf(anna.id, born))).toEqual([String(born.callId)]);
            expect(linesIn(await fileOf(anna.id, old))).toEqual([String(old.callId)]);
            const [was, is] = [linkOf(anna.id, old.callId), linkOf(anna.id, born.callId)];
            expect(await textsOf(anna.id, old.uid)).toEqual({ series: [was, null], '2027-01-11': ['Room 1', was] });
            expect(await textsOf(anna.id, born.uid)).toEqual({ series: [is, null], '2027-01-25': ['Room 9', is] });
        },
    );

    test('without a call the later half has neither line nor link, and the earlier keeps its Meeting', async () => {
        const old = await series();
        const born = await save(old.id, { ...later, call: null });
        expect(born.uid).not.toBe(old.uid);
        expect(born.callId).toBeNull();
        expect(await textsOf(anna.id, born.uid)).toEqual({ series: [null, null], '2027-01-25': ['Room 9', null] });
        expect(await read(old.id)).toMatchObject({ callId: old.callId, callAccess: 'restricted' });
    });

    test('a series without one gives only the later half a call', async () => {
        const old = await create(weekly);
        const born = await save(old.id, { ...later, call: { access: 'trusted' } });
        expect(born.location).toBe(linkOf(anna.id, born.callId));
        expect(await read(old.id)).toMatchObject({ callId: null, location: null });
    });

    test('a save that names no field splits nothing', async () => {
        const old = await series();
        const { etag } = await read(old.id);
        expect(await save(old.id, later)).toMatchObject({ id: old.id, etag, callId: old.callId });
    });

    test('from the first date it is the whole series, which keeps its Meeting', async () => {
        const old = await series();
        const before = await meetingsOf(anna.id);
        const saved = await save(old.id, { ...later, occurrence: '2027-01-04', call: { access: 'open' } });
        expect(saved).toMatchObject({ id: old.id, callId: old.callId });
        expect(await meetingsOf(anna.id)).toHaveLength(before.length);
        expect((await read(old.id)).callAccess).toBe('open');
    });
});

describe('A move', () => {
    test('inside the Home keeps the line, and takes a new type along', async () => {
        const event = await create({ ...single, call: { access: 'trusted' } });
        const second = await assertJson<{ id: string }>(
            await call(anna, 'POST', `/calendar/${anna.id}/calendars`, { name: 'Second' }),
        );
        const moved = await assertJson<CalendarEvent>(
            await call(anna, 'PUT', `${url}/${event.id}/move`, {
                targetCalendarId: second.id,
                call: { access: 'open' },
            }),
        );
        expect(moved).toMatchObject({ calendarId: second.id, callId: event.callId, etag: event.etag });
        expect(await read(event.id, anna, eventsUrl(anna, second.id))).toMatchObject({ callAccess: 'open' });
    });

    test('to a team drops the line, keeps the link as text and leaves the Meeting where it is', async () => {
        const teamId = await createTeam(ctx, getPublicConfig().orgId, `Call team ${crypto.randomUUID()}`);
        const owner = teamOwnerId(teamId);
        const enable = { calendar: { enabled: true } };
        await assertJson(await call(ctx.alice.user, 'PUT', `/team/${owner}/settings`, enable));
        await addMember(ctx, teamId, anna.id);
        const teamCalendar = await defaultCalendarOf(anna, owner);
        const shares = [{ targetId: owner, permission: 'write' }];
        const share = await call(ctx.alice.user, 'PUT', `/calendar/${owner}/calendars/${teamCalendar}`, { shares });
        await assertJson(share);

        const event = await create({ ...single, call: { access: 'trusted' } });
        const to = { targetCalendarId: teamCalendar, targetOwnerId: owner };
        const path = `${url}/${event.id}/move`;
        expect((await call(anna, 'PUT', path, { ...to, call: null })).status).toBe(400);
        // The form sends what it shows, which may leave the link out.
        const moved = await assertJson<CalendarEvent>(await call(anna, 'PUT', path, { ...to, location: '' }));
        expect(moved).toMatchObject({ callId: null, location: event.location });

        // A phone took the link out, and the move itself names no field.
        const synced = await create({ ...single, call: { access: 'trusted' } });
        const phone = await davRequest('PUT', `/dav/calendars/${anna.id}/${calendarId}/${synced.uri}`, {
            email: anna.email,
            headers: { 'Content-Type': 'text/calendar' },
            body: vcal(veventOf(synced.uid, ['SUMMARY:Phone', 'DTSTART:20270104T090000Z', 'DTEND:20270104T100000Z'])),
        });
        expect(phone.status).toBe(204);
        const kept = await assertJson<CalendarEvent>(await call(anna, 'PUT', `${url}/${synced.id}/move`, to));
        expect(kept).toMatchObject({ title: 'Phone', callId: null, location: synced.location });
        expect(await fileOf(owner, moved)).not.toContain('X-EIGEN-CALL');
        expect((await meetingOf(anna.id, event.callId))?.access).toBe('trusted');

        // A team's own event keeps its Meeting in the team's Home.
        const teamUrl = `/calendar/${owner}/calendars/${teamCalendar}/events`;
        const own = await create({ ...single, call: { access: 'open' } }, anna, teamUrl);
        expect(own.location).toBe(linkOf(owner, own.callId));
        expect(await meetingOf(owner, own.callId)).toMatchObject({ access: 'open', createdBy: anna.id });
    });
});

describe('Who sees and changes the call of an event', () => {
    test('a write share may, a read share may only look, and free-busy sees nothing of it', async () => {
        const [writer, reader, busy] = await Promise.all([freshUser('Wim'), freshUser('Rie'), freshUser('Bas')]);
        const shares = [
            { targetId: writer.email, permission: 'write' },
            { targetId: reader.email, permission: 'read' },
            { targetId: busy.email, permission: 'free-busy' },
        ];
        const calendar = url.replace(/\/events$/, '');
        await assertJson(await call(anna, 'PUT', calendar, { shares }));
        const event = await create({ ...single, call: { access: 'trusted' } }, writer);
        expect(await meetingOf(anna.id, event.callId)).toMatchObject({ createdBy: writer.id });
        expect((await read(event.id, reader)).callAccess).toBe('trusted');
        for (const user of [reader, busy]) {
            const refused = await call(user, 'PUT', `${url}/${event.id}`, { call: { access: 'open' } });
            expect(refused.status).toBe(403);
        }
        expect((await call(busy, 'GET', `${url}/${event.id}`)).status).toBe(403);
        const range = `${calendar}/event-range/${Date.UTC(2027, 0, 1) / 1000}/${Date.UTC(2027, 1, 1) / 1000}`;
        const blocks = await (await call(busy, 'GET', range)).text();
        expect(blocks).toContain('confirmed');
        expect(blocks).not.toContain(String(event.callId));
        expect(blocks).not.toContain('callId');
        await assertJson(await call(writer, 'PUT', `${url}/${event.id}`, { call: { access: 'open' } }));
        expect((await read(event.id)).callAccess).toBe('open');
    });

    test("a member's copy and an export carry the link and no line", async () => {
        const gijs = await freshUser('Gijs');
        const attendees = [{ email: gijs.email, status: 'pending', role: 'required' }];
        const event = await create({ ...single, title: 'Shared', data: { attendees }, call: { access: 'trusted' } });
        const { calendar } = await getHome(gijs.id);
        const gijsCalendar = await defaultCalendarOf(gijs);
        const copies = () => storedEvents(calendar, gijsCalendar).filter((row) => row.title === 'Shared');
        await eventually(async () => copies().length === 1, "the guest's copy");
        const copy = findOrFail(copies(), (row) => row.invitation);
        expect(copy).toMatchObject({ callId: null, location: event.location });
        expect(await fileOf(gijs.id, copy)).not.toContain('X-EIGEN-CALL');

        const exported = await call(anna, 'POST', `/calendar/${anna.id}/export`, { calendarId, ids: [event.id] });
        const text = (await exported.text()).replace(/\r\n[ \t]/g, '');
        expect(text).toContain(`LOCATION:${event.location}`);
        expect(text).not.toContain('X-EIGEN');
    });
});
