// The list on Meet's start page: which events of the viewer's calendars show, under which day and in which order, where
// each Join leads, and what stands there while the calendars load, fail or hold no meeting.

import { afterAll, afterEach, beforeEach, expect, mock, setSystemTime, test } from 'bun:test';
import type { Attendee, CalendarEventOccurrence } from '@workspace/lib/types/calendar';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

const previousUrl = process.env.VITE_APP_MEET_URL;
process.env.VITE_APP_MEET_URL = 'http://localhost:3000/meet';
installHappyDom();

const HERE = 'http://localhost:3000/meet/anna/weekly';
const GOOGLE = 'https://meet.google.com/abc-defg-hij';
const ME = { id: 'anna', email: 'anna@eigen.test', name: 'Anna' };
const NOW = new Date(2026, 9, 13, 10, 30);
const at = (day: number, hour: number) => new Date(2026, 9, day, hour);

const meeting = (title: string, startTime: Date, more: Partial<CalendarEventOccurrence> = {}) => ({
    id: title,
    calendarId: 'work',
    uid: title,
    uri: `${title}.ics`,
    title,
    description: null,
    location: `${HERE}-${title}`,
    startTime,
    endTime: new Date(startTime.getTime() + 3600_000),
    allDay: false,
    rrule: null,
    timezone: null,
    parentEventId: null,
    recurrenceDate: null,
    status: 'confirmed' as const,
    sequence: 0,
    etag: 'e1',
    data: null,
    createByUserId: null,
    invitation: false,
    callId: null,
    createdAt: NOW,
    updatedAt: NOW,
    occurrenceDate: '2026-10-13',
    ...more,
});

const loaded = { isLoading: false, isError: false };
const calendars = { ...loaded, data: [] as { id: string; visible: boolean }[] };
const own = { ...loaded, data: [] as CalendarEventOccurrence[] };
const sharedCalendars = { ...loaded, data: [] };
const shared = { isLoading: false, data: [] as CalendarEventOccurrence[] };
const asked: unknown[] = [];

const realCalendar = { ...(await import('@workspace/lib/calendar')) };
mock.module('@workspace/lib/calendar', () => ({
    ...realCalendar,
    useMyCalendarPerson: () => ({ ref: undefined, email: ME.email }),
    useCalendars: () => calendars,
    useSharedCalendars: () => sharedCalendars,
    useEvents: (...range: unknown[]) => {
        asked.push(range);
        return own;
    },
    useAllSharedCalendarEvents: () => shared,
}));
afterAll(() => {
    mock.module('@workspace/lib/calendar', () => realCalendar);
    if (previousUrl === undefined) delete process.env.VITE_APP_MEET_URL;
    else process.env.VITE_APP_MEET_URL = previousUrl;
});

const { MeetHome } = await import('../../components/meet-home');

const EMPTY = 'Use the “New” button to start a meeting';
const text = () => document.body.textContent ?? '';
const home = () => renderInDocument(<MeetHome ownerId={ME.id} />);
const listed = () =>
    [...document.querySelectorAll('section')].map((day) => [
        day.querySelector('h3')?.textContent,
        ...[...day.querySelectorAll('li')].map((row) => row.textContent?.replace(/Join$/, '')),
    ]);

beforeEach(() => {
    setSystemTime(NOW);
    calendars.data = [
        { id: 'work', visible: true },
        { id: 'hidden', visible: false },
    ];
    Object.assign(calendars, loaded);
    Object.assign(sharedCalendars, loaded);
    Object.assign(own, loaded, { data: [] });
    Object.assign(shared, { isLoading: false, data: [] });
    asked.length = 0;
});
afterEach(() => {
    setSystemTime();
});

test('the meetings of today and the week after it stand under their days, today first', async () => {
    own.data = [
        meeting('Review', at(20, 9)),
        meeting('Standup', at(13, 11)),
        meeting('Offsite', new Date(Date.UTC(2026, 9, 13)), { allDay: true, endTime: new Date(Date.UTC(2026, 9, 14)) }),
        meeting('Running', at(13, 10)),
        meeting('', at(14, 9), { id: 'untitled' }),
    ];
    await home();
    expect(listed()).toEqual([
        ['13Oct, Tue', 'All dayOffsite', '10:00 – 11:00Running', '11:00 – 12:00Standup'],
        ['14Oct, Wed', '09:00 – 10:00(No title)'],
        ['20Oct, Tue', '09:00 – 10:00Review'],
    ]);
    expect(asked[0]).toEqual([ME.id, at(13, 0).getTime() / 1000, at(21, 0).getTime() / 1000 - 1]);
});

const answered = (status: Attendee['status']) => ({
    invitation: true,
    data: { attendees: [{ email: ME.email, role: 'required' as const, status }] },
});

test('an event shows only while it can still be joined', async () => {
    own.data = [
        meeting('No link', at(13, 12), { location: 'Room 4' }),
        meeting('Ended', at(13, 9)),
        meeting('Cancelled', at(13, 12), { status: 'cancelled' }),
        meeting('Declined', at(13, 12), answered('declined')),
        meeting('Hidden', at(13, 12), { calendarId: 'hidden' }),
        meeting('Invited', at(13, 12), answered('pending')),
    ];
    await home();
    expect(listed()).toEqual([['13Oct, Tue', '12:00 – 13:00Invited']]);
});

test('a meeting on two calendars shows once, and another one at the same time beside it', async () => {
    own.data = [meeting('Mine', at(13, 12), { location: HERE }), meeting('Other', at(13, 12))];
    shared.data = [
        meeting('Theirs', at(13, 12), { calendarId: 'team', location: HERE }),
        meeting('Team', at(13, 14), { calendarId: 'team', location: HERE }),
    ];
    await home();
    expect(listed()).toEqual([['13Oct, Tue', '12:00 – 13:00Mine', '12:00 – 13:00Other', '14:00 – 15:00Team']]);
});

test("a meeting the viewer declined stays out, a colleague's copy of it too, and one they accepted stays", async () => {
    own.data = [
        meeting('Declined', at(13, 12), { ...answered('declined'), location: HERE }),
        meeting('Accepted', at(13, 14), { ...answered('accepted'), location: HERE }),
    ];
    // Their copy of the second still has the viewer's answer of before.
    shared.data = [
        meeting('Theirs', at(13, 12), { calendarId: 'team', location: HERE }),
        meeting('Old answer', at(13, 14), { ...answered('declined'), calendarId: 'team', location: HERE }),
    ];
    await home();
    expect(listed()).toEqual([['13Oct, Tue', '14:00 – 15:00Accepted']]);
});

test('Join opens a call here in this tab and one elsewhere in a new tab', async () => {
    own.data = [
        meeting('Here', at(13, 12), { location: 'Room 4', description: `Agenda\n${HERE}` }),
        meeting('Google', at(13, 13), { location: GOOGLE }),
    ];
    await home();
    const joins = [...document.querySelectorAll('li a')].map((a) =>
        ['aria-label', 'href', 'target', 'rel'].map((name) => a.getAttribute(name)),
    );
    expect(joins).toEqual([
        ['Join Here', HERE, null, null],
        ['Join Google', GOOGLE, '_blank', 'noopener noreferrer'],
    ]);
});

test('without a meeting the page says how to start one, once every calendar has answered', async () => {
    shared.isLoading = true;
    const view = await home();
    expect(text()).not.toContain(EMPTY);
    await view.unmount();
    shared.isLoading = false;
    await home();
    expect(text()).toContain(EMPTY);
});

test.each([
    ['the calendars', calendars],
    ['the shared calendars', sharedCalendars],
    ['the events', own],
])('%s that fail to load are no empty week', async (_what, query) => {
    query.isError = true;
    await home();
    expect(text()).toBe('Encountering the null vector: a rendezvous with nothing at all.');
});
