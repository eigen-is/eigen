// The list on Meet's start page: which events of the viewer's calendars show, under which day and in which order, on
// which days its toolbar puts it, which meetings stand out, where each Join leads, and what stands there while the
// calendars load, fail or hold no meeting.

import { afterAll, afterEach, beforeEach, expect, mock, setSystemTime, test } from 'bun:test';
import type { LiveCall } from '@workspace/lib/call';
import type { Attendee, CalendarEventOccurrence } from '@workspace/lib/types/calendar';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pickOption, selectTrigger } from '@workspace/ui/test/pointer-press';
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
const calendars = { ...loaded, data: [] as { id: string; visible: boolean; color: string }[] };
const own = { ...loaded, data: [] as CalendarEventOccurrence[] };
const sharedCalendars = { ...loaded, data: [] };
const shared = { isLoading: false, data: [] as CalendarEventOccurrence[] };
const asked: unknown[] = [];
const live = new Map<string, LiveCall>();
const lookedAt: unknown[] = [];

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
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => ({ user: ME }) }));
const realCall = { ...(await import('@workspace/lib/call')) };
mock.module('@workspace/lib/call', () => ({
    ...realCall,
    useLiveCalls: (meetings: unknown[]) => {
        lookedAt.splice(0, lookedAt.length, ...meetings);
        return live;
    },
}));
afterAll(() => {
    mock.module('@workspace/lib/calendar', () => realCalendar);
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/call', () => realCall);
    if (previousUrl === undefined) delete process.env.VITE_APP_MEET_URL;
    else process.env.VITE_APP_MEET_URL = previousUrl;
});

const { act, useState } = await import('react');
const { MeetHome } = await import('../../components/meet-home');

const EMPTY = 'Use the “New” button to start a meeting';
const text = () => document.body.textContent ?? '';
// The route's part: it keeps what the toolbar picks.
function Page() {
    const [[view, date], show] = useState<['day' | 'week', Date | undefined]>(['week', undefined]);
    return <MeetHome ownerId={ME.id} view={view} date={date} onShow={(...picked) => show(picked)} />;
}
const home = () => renderInDocument(<Page />);
const title = () => document.querySelector('.eigen-toolbar-title')?.textContent;
const press = (name: string) =>
    act(async () =>
        [...document.querySelectorAll('button')]
            .find((button) => (button.getAttribute('aria-label') ?? button.textContent) === name)
            ?.click(),
    );
const listed = () =>
    [...document.querySelectorAll('section')].map((day) => [
        day.querySelector('h3')?.textContent,
        ...[...day.querySelectorAll('li')].map((row) => row.textContent?.replace(/Join$/, '')),
    ]);

beforeEach(() => {
    setSystemTime(NOW);
    calendars.data = [
        { id: 'work', visible: true, color: '#22c55e' },
        { id: 'hidden', visible: false, color: '#22c55e' },
    ];
    Object.assign(calendars, loaded);
    Object.assign(sharedCalendars, loaded);
    Object.assign(own, loaded, { data: [] });
    Object.assign(shared, { isLoading: false, data: [] });
    asked.length = 0;
    live.clear();
});
afterEach(() => {
    setSystemTime();
});

test('the meetings of the coming week stand under their days, today first', async () => {
    own.data = [
        meeting('Review', at(19, 9)),
        meeting('Standup', at(13, 11)),
        meeting('Offsite', new Date(Date.UTC(2026, 9, 13)), { allDay: true, endTime: new Date(Date.UTC(2026, 9, 14)) }),
        meeting('Running', at(13, 10)),
        meeting('', at(14, 9), { id: 'untitled' }),
    ];
    await home();
    expect(listed()).toEqual([
        ['13Oct, Tue', 'All dayOffsite', '10:00 – 11:00RunningNow', '11:00 – 12:00Standup'],
        ['14Oct, Wed', '09:00 – 10:00(No title)'],
        ['19Oct, Mon', '09:00 – 10:00Review'],
    ]);
    expect(asked[0]).toEqual([ME.id, at(13, 0).getTime() / 1000, at(20, 0).getTime() / 1000 - 1]);
});

const answered = (status: Attendee['status']) => ({
    invitation: true,
    data: { attendees: [{ email: ME.email, role: 'required' as const, status }] },
});

test('the toolbar shows other days, one day alone, and the coming week again', async () => {
    own.data = [meeting('Standup', at(13, 11)), meeting('Earlier', at(8, 9)), meeting('Tomorrow', at(14, 9))];
    await home();
    expect(title()).toBe('13 – 19 Oct 2026');
    await press('Previous week');
    expect(title()).toBe('6 – 12 Oct 2026');
    expect(listed()).toEqual([['8Oct, Thu', '09:00 – 10:00Earlier']]);
    await press('Today');
    await pickOption(selectTrigger('View'), 'Day');
    expect(title()).toBe('Tuesday, 13 Oct 2026');
    await press('Next day');
    expect(listed()).toEqual([['14Oct, Wed', '09:00 – 10:00Tomorrow']]);
});

test('a meeting that is on now and one with people in its call stand out, and one that ended is dimmed', async () => {
    own.data = [
        meeting('ended', at(13, 9)),
        meeting('now', at(13, 10)),
        meeting('early', at(13, 12)),
        meeting('closed', at(13, 13)),
        meeting('later', at(13, 14)),
        meeting('tomorrow', at(14, 9)),
    ];
    live.set('anna/weekly-early', { alreadyIn: false, people: [{ identity: 't', name: 'Tom', kind: 'colleague' }] });
    live.set('anna/weekly-closed', { alreadyIn: false, people: [] });
    await home();
    const rows = [...document.querySelectorAll('li')].map((row) => [
        row.textContent?.slice('09:00 – 10:00'.length),
        row.classList.contains('opacity-60'),
        row.querySelector('a')?.dataset.variant,
    ]);
    expect(rows).toEqual([
        ['endedJoin', true, 'outline'],
        ['nowNowJoin', false, 'default'],
        ['earlyTom is in this callJoin', false, 'default'],
        ['closedThis call has startedJoin', false, 'default'],
        ['laterJoin', false, 'outline'],
        ['tomorrowJoin', false, 'outline'],
    ]);
    // Tomorrow's call is not asked about.
    expect(lookedAt).toHaveLength(5);
});

test('only an event with a call the viewer can join shows', async () => {
    own.data = [
        meeting('No link', at(13, 12), { location: 'Room 4' }),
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
        meeting('Zoom', at(13, 14), { location: 'Room 5', description: 'https://us02web.zoom.us/j/854?pwd=a' }),
    ];
    await home();
    const joins = [...document.querySelectorAll('li a')].map((a) =>
        ['aria-label', 'href', 'target', 'rel'].map((name) => a.getAttribute(name)),
    );
    expect(joins).toEqual([
        ['Join Here', HERE, null, null],
        ['Join Google', GOOGLE, '_blank', 'noopener noreferrer'],
        ['Join Zoom', 'https://us02web.zoom.us/j/854?pwd=a', '_blank', 'noopener noreferrer'],
    ]);
    expect(listed()).toEqual([
        ['13Oct, Tue', '12:00 – 13:00HereRoom 4', '13:00 – 14:00GoogleGoogle Meet', '14:00 – 15:00ZoomRoom 5'],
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
    expect(text()).toContain('Encountering the null vector: a rendezvous with nothing at all.');
});
