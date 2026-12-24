// The event's detail column has its actions in its bar, each named so a screen reader finds them, and another owner's
// read-only event has none. An event the server calls an invitation offers its replies, a changed date's on its series,
// and locks its details. Edit and Delete open their dialogs, and a save or a reply keeps the column open while a delete
// closes it. A delete of a series offers every scope on every date and is one delete of the series that names the date,
// an invitation's too. A delete says who hears of it: the event's guests, or an invitation's organizer. Its body is the
// event's title and time with no block, the calendar under them, then the event's sections. A shared calendar's event
// names its creator, with their address only in the creator's card.
import { afterAll, afterEach, expect, mock, spyOn, test } from 'bun:test';
import type { CalendarEventOccurrence, CalendarItem, SharedCalendar } from '@workspace/lib/types/calendar';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { testRef } from '@workspace/ui/test/reference';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import { dialogTitles } from '../dialog-titles';

installHappyDom();

const created = new Date('2026-10-01T00:00:00Z');
const work: CalendarItem = {
    id: 'work',
    name: 'Work',
    color: '#3b82f6',
    isDefault: true,
    visible: true,
    ctag: 1,
    shares: null,
    createdAt: created,
    updatedAt: created,
};
const dentist: CalendarEventOccurrence = {
    id: 'e1',
    calendarId: 'work',
    uid: 'e1@eigen',
    uri: 'e1.ics',
    title: 'Dentist',
    description: null,
    location: null,
    startTime: new Date(2026, 9, 9, 14, 0),
    endTime: new Date(2026, 9, 9, 14, 30),
    allDay: false,
    rrule: null,
    timezone: 'Europe/Amsterdam',
    parentEventId: null,
    recurrenceDate: null,
    status: 'confirmed',
    visibility: 'public',
    availability: 'busy',
    sequence: 0,
    etag: '1',
    data: null,
    createByUserId: null,
    invitation: false,
    createdAt: created,
    updatedAt: created,
    occurrenceDate: '2026-10-09',
};
const ME = testRef('me'.padEnd(32, '0'));
const session = { user: { id: ME, email: 'me@test.eigen.is', name: 'Me' } };
// Stable across renders, as React Query's results are, or the dialogs' effects would rerun on every render.
const calendars = { data: [work] };
const sharedCalendars = { data: [] };
const readOnly: SharedCalendar = {
    id: 'sc1',
    ownerUserId: 'u2',
    calendarId: 'team',
    calendarName: 'Team',
    calendarColor: '#22c55e',
    permission: 'read',
    color: null,
    visible: true,
    createdAt: created,
    updatedAt: created,
};
const noMaster = { data: undefined };
const idle = {
    mutate: mock((_input: unknown) => {}),
    mutateAsync: mock(async (_input: unknown) => {}),
    isPending: false,
};
const notExporting = { exportCalendar: mock(async () => {}), isExporting: false };
const rsvp = {
    mutate: mock((_input: unknown) => {}),
    mutateAsync: mock(async (_input: unknown) => {}),
    isPending: false,
};
const deleteEvent = { mutateAsync: mock(async (_input: unknown) => {}), isPending: false };
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realCalendar = { ...(await import('@workspace/lib/calendar')) };
const realContacts = { ...(await import('@workspace/lib/contacts')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => session,
    useIsGuest: () => false,
    useMyReference: () => ME,
}));
mock.module('@workspace/lib/calendar', () => ({
    ...realCalendar,
    useCalendars: () => calendars,
    useSharedCalendars: () => sharedCalendars,
    useUpdateEvent: () => idle,
    useCreateEvent: () => idle,
    useDeleteEvent: () => deleteEvent,
    useMoveEvent: () => idle,
    useRsvp: () => rsvp,
    useExportCalendar: () => notExporting,
    useEvent: () => noMaster,
}));
mock.module('@workspace/lib/contacts', () => ({
    ...realContacts,
    useContactSuggestions: () => ({ suggestions: [], isLoading: false }),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/calendar', () => realCalendar);
    mock.module('@workspace/lib/contacts', () => realContacts);
});

const { act, createElement } = await import('react');
const { EventDetail } = await import('../../components/event-detail');

const onClose = mock(() => {});
let unmount = async () => {};
afterEach(async () => {
    await unmount();
    rsvp.mutateAsync.mockClear();
    deleteEvent.mutateAsync.mockClear();
    onClose.mockClear();
});

async function open(event: CalendarEventOccurrence = dentist, sharedCalendar: SharedCalendar | null = null) {
    ({ unmount } = await renderInDocument(
        createElement(EventDetail, {
            event,
            calendar: sharedCalendar ? null : work,
            sharedCalendar,
            ownerId: sharedCalendar ? sharedCalendar.ownerUserId : ME,
            onClose,
            onSaved: () => {},
        }),
    ));
}

const column = () => document.querySelector('[data-slot="detail-column"]');
const barButtons = () =>
    [...(column()?.querySelectorAll('button[aria-label]') ?? [])].map((b) => b.getAttribute('aria-label'));
const press = (element: HTMLElement | null | undefined) =>
    act(async () => {
        if (!element) throw new Error('nothing to press');
        element.focus();
        element.click();
    });
// Radix gives the focus back a tick after the dialog is gone.
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
const button = (label: string) =>
    [
        ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button, [data-slot="detail-column"] button'),
    ].find((b) => b.lastChild?.textContent === label || b.getAttribute('aria-label') === label);
const click = (name: string) => press(button(name));

test("the bar holds the event's actions and then X, and another owner's read-only event has none", async () => {
    await open();
    expect(barButtons()).toEqual(['Edit event', 'Delete event', 'Export event', 'Close']);
    await unmount();
    await open({ ...dentist, calendarId: 'team' }, readOnly);
    expect(barButtons()).toEqual(['Close']);
});

test('closing Edit event gives the focus back to its button, and the column stays open', async () => {
    for (const close of ['Cancel', 'Save']) {
        await open();
        await click('Edit event');
        await settle();
        await click(close);
        await settle();
        expect([close, document.querySelectorAll('[role="dialog"]').length]).toEqual([close, 0]);
        expect([close, document.activeElement?.getAttribute('aria-label')]).toEqual([close, 'Edit event']);
        expect([close, onClose.mock.calls.length]).toEqual([close, 0]);
        await unmount();
    }
});

// The server says whether an event is an invitation, whatever address its organizer line holds, and my own line is the
// one my stamp names.
const invitedUnder = (organizer: string, invitation: boolean): CalendarEventOccurrence => ({
    ...dentist,
    invitation,
    data: {
        organizer: { email: organizer },
        attendees: [{ email: 'old@test.eigen.is', status: 'pending', role: 'required', ref: ME }],
    },
});

// An answer goes to the viewer's own copy, and a colleague's calendar shows the colleague's.
test("a colleague's copy of an invitation I am a guest of offers no replies", async () => {
    await open({ ...invitedUnder('boss@else.test', true), calendarId: 'team' }, readOnly);
    expect(button('Accept')).toBeUndefined();
});

test('an invitation offers its replies and no edit of its details, and my own event the reverse', async () => {
    await open(invitedUnder(session.user.email, true));
    expect(button('Accept')).toBeDefined();
    await click('Edit event');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Only the organizer can change');
    await unmount();

    await open(invitedUnder('boss@else.test', false));
    expect(button('Accept')).toBeUndefined();
    await click('Edit event');
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('Only the organizer can change');
});

test('the column and Edit event count the guests of an invitation the server left out', async () => {
    await open({ ...invitedUnder('boss@else.test', true), remainingAttendees: 150 });
    expect(column()?.textContent).toContain('152 guests');
    await click('Edit event');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('152 guests');
});

test('a reply to an invitation keeps its button busy until the write ends, and the column open after it', async () => {
    let finish = () => {};
    rsvp.mutateAsync.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve(undefined))));
    await open({
        ...dentist,
        invitation: true,
        data: { attendees: [{ email: session.user.email, status: 'pending', role: 'required' }] },
    });
    await click('Accept');
    expect(button('Accept')?.getAttribute('aria-busy')).toBe('true');
    await click('Decline');
    expect(rsvp.mutateAsync.mock.calls.map(([input]) => input)).toEqual([
        { calendarId: 'work', eventId: 'e1', status: 'accepted' },
    ]);

    await act(async () => finish());
    expect(button('Accept')?.getAttribute('aria-busy')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
});

test('an event with no title heads its column (No title)', async () => {
    await open({ ...dentist, title: '' });
    expect(column()?.querySelector('h2')?.textContent).toBe('(No title)');
});

test('the button named Edit event opens Edit event', async () => {
    await open();
    await click('Edit event');
    expect(dialogTitles()).toEqual(['Edit event']);
});

test('the button named Delete event asks to delete it, and the delete closes the column', async () => {
    await open();
    await click('Delete event');
    expect(dialogTitles()).toEqual(['Delete event']);
    await click('Delete');
    expect(deleteEvent.mutateAsync.mock.calls.map(([input]) => input)).toEqual([
        { id: 'e1', calendarId: 'work', etag: '1' },
    ]);
    expect(onClose).toHaveBeenCalledTimes(1);
});

// A delete says who hears of it, with the save's own rule for who is told.
const ada = { email: 'ada@example.org', status: 'pending' as const, role: 'required' as const };
test.each([
    ['with guests', { ...dentist, data: { attendees: [ada] } }, 'Its guests are told it was cancelled.'],
    [
        'of a series with guests',
        { ...dentist, rrule: 'FREQ=WEEKLY', data: { attendees: [ada] } },
        'Its guests are told it was cancelled.',
    ],
    ['without guests', dentist, null],
    ['of an invitation', invitedUnder('boss@else.test', true), 'The organizer is told you declined.'],
])('the question to delete an event %s says who is told', async (_, event, told) => {
    await open(event);
    await click('Delete event');
    const text = document.querySelector('[role="dialog"]')?.textContent ?? '';
    const sentences = ['Its guests are told it was cancelled.', 'The organizer is told you declined.'];
    expect(sentences.filter((sentence) => text.includes(sentence))).toEqual(told ? [told] : []);
});

const SCOPES = ['this', 'this-and-following', 'all'] as const;
const changedDate = { ...dentist, id: 'e1-override', parentEventId: 'e1', recurrenceDate: '2026-10-09' };

for (const [whose, invitation] of [
    ['my own series', false],
    ['an invitation', true],
] as const) {
    test.each(SCOPES)(`deleting %s of ${whose} is one delete of the series that names the date`, async (scope) => {
        await open({ ...dentist, invitation, rrule: 'FREQ=WEEKLY' });
        await click('Delete event');
        await act(async () => {
            document.querySelector<HTMLElement>(`[role="dialog"] label[for="recurring-${scope}"]`)?.click();
        });
        await click('OK');
        expect(deleteEvent.mutateAsync.mock.calls.map(([input]) => input)).toEqual([
            { id: 'e1', calendarId: 'work', etag: '1', scope, occurrence: '2026-10-09' },
        ]);
        expect(rsvp.mutateAsync).not.toHaveBeenCalled();
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    test(`deleting a changed date of ${whose} offers every scope, and names its series`, async () => {
        await open({ ...changedDate, invitation });
        await click('Delete event');
        expect(dialogTitles()).toEqual(['Delete recurring event']);
        const options = [...document.querySelectorAll('[role="dialog"] [role="radio"]')].map((radio) => radio.id);
        expect(options).toEqual(['recurring-this', 'recurring-this-and-following', 'recurring-all']);
        await click('OK');
        expect(deleteEvent.mutateAsync.mock.calls.map(([input]) => input)).toEqual([
            { id: 'e1', calendarId: 'work', etag: '1', scope: 'this', occurrence: '2026-10-09' },
        ]);
    });
}

// The server refuses a reply that names the changed date's own id.
test.each([
    ['Accept', 'accepted'],
    ['Maybe', 'tentative'],
    ['Decline', 'declined'],
])('%s on a changed date of an invitation answers its series for that date', async (label, status) => {
    const me = { email: session.user.email, status: 'pending' as const, role: 'required' as const };
    await open({ ...changedDate, invitation: true, data: { attendees: [me] } });
    await click(label);
    await click('OK');
    expect(rsvp.mutateAsync.mock.calls.map(([input]) => input)).toEqual([
        { calendarId: 'work', eventId: 'e1', status, scope: 'this', recurrenceDate: '2026-10-09' },
    ]);
});

test("the event has no block, in its calendar's color or not, and the calendar is in the line under it", async () => {
    await open({ ...dentist, location: 'Grote Markt' });
    expect(column()?.querySelector('.eigen-block')).toBeNull();
    const title = column()?.querySelector<HTMLElement>('h2');
    expect(title?.textContent).toBe('Dentist');
    expect(title?.nextElementSibling?.nextElementSibling?.textContent).toBe('Work');
    expect(title?.parentElement?.querySelector('section h3')?.textContent).toBe('Location');
});

test('a private and a free event say so under the calendar, each on its own line', async () => {
    const lines = (text: string) =>
        [...(column()?.querySelectorAll('span') ?? [])].filter((s) => s.textContent === text);
    await open();
    expect([lines('Private').length, lines('Free').length]).toEqual([0, 0]);
    await unmount();

    await open({ ...dentist, visibility: 'private', availability: 'free' });
    expect(column()?.querySelector('h2')?.parentElement?.textContent).toMatch(/WorkPrivateFree$/);
    await unmount();

    // A calendar the lists don't hold yet has no name to show.
    ({ unmount } = await renderInDocument(
        createElement(EventDetail, {
            event: { ...dentist, visibility: 'private' },
            calendar: null,
            sharedCalendar: null,
            ownerId: ME,
            onClose,
            onSaved: () => {},
        }),
    ));
    expect([lines('Private').length, lines('Free').length]).toEqual([1, 0]);
});

test("an event on a shared calendar names its creator, and the creator's address shows only in their card", async () => {
    const BEA = testRef('bea'.padEnd(32, '0'));
    const bea = { kind: 'member', name: 'Bea de Wit', email: 'bea@test.eigen.is', avatar: `p/avatar/${BEA}` };
    const lookup = spyOn(globalThis, 'fetch').mockImplementation(
        Object.assign(async () => Response.json({ [BEA]: bea }), { preconnect: fetch.preconnect }),
    );
    await open({ ...dentist, calendarId: 'team', createByUserId: BEA }, readOnly);
    await settle();
    const text = column()?.textContent;
    lookup.mockRestore();

    expect(text).toContain('Created by Bea de Wit');
    expect(text).not.toContain('bea@test.eigen.is');
});
