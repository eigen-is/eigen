// Edit event saves only what the user changed, and asks what a save of an event asks: which events of a series it
// changes, whether to mail the guests, and what a move to another calendar does. With nothing changed it asks and
// writes nothing, and a Cancel or a refused save brings the form back as it was typed. The event's call is one more
// thing to change, and its link stays out of the fields.
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import type {
    CalendarEventOccurrence,
    CalendarItem,
    MoveEventInput,
    SeriesScope,
    SharedCalendar,
    UpdateEventInput,
} from '@workspace/lib/types/calendar';
import type { MeetingAccess } from '@workspace/lib/types/call';
import type { ContactSuggestion } from '@workspace/lib/types/contact';
import type { Person } from '@workspace/lib/types/public';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pressEnter } from '@workspace/ui/test/press-enter';
import { testRef } from '@workspace/ui/test/reference';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import { dialogTitles } from '../dialog-titles';

const previousMeetUrl = process.env.VITE_APP_MEET_URL;
process.env.VITE_APP_MEET_URL = 'http://localhost:3000/meet';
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
const personal: CalendarItem = { ...work, id: 'personal', name: 'Personal', isDefault: false };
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
    sequence: 0,
    etag: '1',
    data: null,
    createByUserId: null,
    invitation: false,
    callId: null,
    createdAt: created,
    updatedAt: created,
    occurrenceDate: '2026-10-09',
};
// A weekly series, opened on one of its occurrences. It is its own master, and its own row is what useEvent returns.
const standup: CalendarEventOccurrence = {
    ...dentist,
    id: 's1',
    uid: 's1@eigen',
    title: 'Standup',
    rrule: 'FREQ=WEEKLY',
};
// A date of it with its own times, as the range read gives one: the rule of its series, which is its parent.
const edited: CalendarEventOccurrence = {
    ...standup,
    id: 'o1',
    parentEventId: 's1',
    recurrenceDate: '2026-10-09',
};
// Text as a CalDAV client may store it, with spaces around it.
const spaced = { title: 'Dentist ', description: '  notes\n', location: ' Room 1 ' };
const guests = { attendees: [{ email: 'ada@example.org', status: 'pending' as const, role: 'required' as const }] };
// An invitation whose copy sits in a calendar the picker doesn't list.
const invitation: CalendarEventOccurrence = {
    ...dentist,
    id: 'i1',
    calendarId: 'inbox',
    invitation: true,
    data: { ...guests, organizer: { email: 'bob@example.org' } },
};
// A guest whose account was deleted, stamped on the line with the address she held, and a member the field suggests.
const OLD_ANNA = testRef('oldanna'.padEnd(32, '0'));
const BEA = testRef('bea'.padEnd(32, '0'));
const oldAnna = { email: 'anna@test.eigen.is', status: 'accepted' as const, role: 'required' as const, ref: OLD_ANNA };
const LOOKUP: Record<string, Person> = {
    [OLD_ANNA]: { kind: 'former', name: 'Anna Jansen' },
    [BEA]: { kind: 'member', name: 'Bea de Wit', email: 'bea@test.eigen.is', avatar: `p/avatar/${BEA}` },
};
// The saver is a member, so the save tells her own line nothing.
const session = { user: { id: 'u1'.padEnd(32, '0'), email: 'me@test.eigen.is', name: 'Me' } };
// Stable across renders, as React Query's results are, or the dialog's effects would rerun on every render.
const noCalendars = { data: [] };
const oneCalendar = { data: [work] };
const twoCalendars = { data: [work, personal] };
let calendars = oneCalendar;
const noShares = { data: [] };
let sharedCalendars: { data: SharedCalendar[] } = noShares;
const noMaster = { data: undefined };
let master: { data: (CalendarEventOccurrence & { callAccess?: MeetingAccess | null }) | undefined } = noMaster;
const idle = {
    mutateAsync: mock(async (_input: unknown): Promise<CalendarEventOccurrence | undefined> => undefined),
    isPending: false,
};
const updateEvent = {
    mutateAsync: mock(
        async (_input: UpdateEventInput & SeriesScope): Promise<Partial<CalendarEventOccurrence>> => ({
            etag: '2',
        }),
    ),
    isPending: false,
};
const deleteEvent = { mutateAsync: mock(async (_input: unknown) => {}), isPending: false };
const moveEvent = {
    mutateAsync: mock(async (_input: MoveEventInput) => ({ etag: '2' })),
    isPending: false,
};
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realCalendar = { ...(await import('@workspace/lib/calendar')) };
const realContacts = { ...(await import('@workspace/lib/contacts')) };
const realPublic = { ...(await import('@workspace/lib/public')) };
const publicConfig = { data: { publicLinks: true } };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session }));
mock.module('@workspace/lib/calendar', () => ({
    ...realCalendar,
    useCalendars: () => calendars,
    useSharedCalendars: () => sharedCalendars,
    useUpdateEvent: () => updateEvent,
    useCreateEvent: () => idle,
    useDeleteEvent: () => deleteEvent,
    useMoveEvent: () => moveEvent,
    useEvent: (_ownerId: string, _calendarId: string, id: string | null) => (id ? master : noMaster),
}));
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePublicConfig: () => publicConfig,
    useCallsEnabled: () => true,
}));
let suggestions: ContactSuggestion[] = [];
mock.module('@workspace/lib/contacts', () => ({
    ...realContacts,
    useContacts: () => ({ data: [], isLoading: false }),
    useContactSuggestions: () => ({ suggestions, isLoading: false }),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/calendar', () => realCalendar);
    mock.module('@workspace/lib/contacts', () => realContacts);
    mock.module('@workspace/lib/public', () => realPublic);
    if (previousMeetUrl === undefined) delete process.env.VITE_APP_MEET_URL;
    else process.env.VITE_APP_MEET_URL = previousMeetUrl;
});

// A rejected save the dialog leaves unhandled would surface here, after the toast the hook already showed.
const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);
process.on('unhandledRejection', onUnhandled);
afterAll(() => {
    process.off('unhandledRejection', onUnhandled);
});

const { act, createElement, useState } = await import('react');
const { onMutationError } = await import('@workspace/lib/api-error');
const { EditEventDialog } = await import('../../components/edit-event-dialog');

const onOpenChange = mock((_open: boolean) => {});
const onSaved = mock((_save: unknown) => {});
let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => {
    updateEvent.mutateAsync.mockReset();
    updateEvent.mutateAsync.mockImplementation(async () => ({ etag: '2' }));
    idle.mutateAsync.mockReset();
    idle.mutateAsync.mockImplementation(async () => {});
    deleteEvent.mutateAsync.mockReset();
    deleteEvent.mutateAsync.mockImplementation(async () => {});
    moveEvent.mutateAsync.mockReset();
    moveEvent.mutateAsync.mockImplementation(async () => ({ etag: '2' }));
    onOpenChange.mockClear();
    onSaved.mockClear();
    calendars = oneCalendar;
    sharedCalendars = noShares;
    master = noMaster;
    suggestions = [];
    unhandled.length = 0;
    // Who the signed-in lookup says each stamped guest is.
    spyOn(globalThis, 'fetch').mockImplementation(
        Object.assign(
            async (input: URL | RequestInfo, init?: RequestInit) => {
                const { ids }: { ids: string[] } = JSON.parse(String(init?.body ?? '{"ids":[]}'));
                return String(input).endsWith('/users/lookup')
                    ? Response.json(Object.fromEntries(ids.map((id) => [id, LOOKUP[id]])))
                    : Response.json({});
            },
            { preconnect: fetch.preconnect },
        ),
    );
});
afterEach(() => mock.restore());

// The dialog under a parent that owns `open`, as the event's detail does.
function Harness() {
    const [open, setOpen] = useState(true);
    return createElement(EditEventDialog, {
        open,
        onOpenChange: setOpen,
        event: dentist,
        ownerId: session.user.id,
        onSaved,
    });
}

// The event the last open() showed, for what a save that sends no times leaves it at.
let opened = dentist;
async function open(event = dentist, ownerId = session.user.id) {
    opened = event;
    ({ unmount } = await renderInDocument(
        createElement(EditEventDialog, { open: true, onOpenChange, event, ownerId, onSaved }),
    ));
}

// An event on a calendar another owner shares with the viewer, moved from there to the viewer's own Work.
const theirWork: SharedCalendar = {
    id: 'sh2',
    ownerUserId: 'u2',
    calendarId: 'work',
    calendarName: 'Their work',
    calendarColor: '#000',
    permission: 'write',
    color: null,
    visible: true,
    createdAt: created,
    updatedAt: created,
};
async function openTheirs(event: CalendarEventOccurrence) {
    sharedCalendars = { data: [theirWork] };
    await open(event, 'u2');
    await pick('Their work', 'Work');
}

const dialogText = () => [...document.querySelectorAll('[role="dialog"]')].map((dialog) => dialog.textContent);
const button = (label: string) => {
    const found = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
        // A pending button's spinner comes before its label.
        (b) => b.lastChild?.textContent === label || b.getAttribute('aria-label') === label,
    );
    if (!found) throw new Error(`the dialog has no ${label}`);
    return found;
};
const click = (label: string) => act(async () => button(label).click());
const save = () => click('Save');
const SEND = 'Send update emails to guests?';
const send = async () => {
    await click('Send');
    await settle();
};
const pickScope = async (scope: string) => {
    await act(async () => document.querySelector<HTMLButtonElement>(`#recurring-${scope}`)?.click());
    await click('OK');
    await settle();
};
const scopeOptions = () => [...document.querySelectorAll('[role="dialog"] label')].map((label) => label.textContent);
const sentUpdates = () => updateEvent.mutateAsync.mock.calls.map(([input]) => input);
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
const titleField = () => {
    const field = document.querySelector<HTMLInputElement>('[role="dialog"] input[placeholder="Add title"]');
    if (!field) throw new Error('the dialog has no title field');
    return field;
};
// Radix opens its Select and picks an option on the pointer events, not on click.
const pointAt = (element: Element) =>
    act(async () => {
        element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        element.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
// The picker is found by the calendar it shows, since the repeat picker above it is a combobox too.
const pick = async (from: string, to: string) => {
    const trigger = [...document.querySelectorAll('[role="dialog"] button[role="combobox"]')].find(
        (b) => b.textContent === from,
    );
    if (!trigger) throw new Error(`the dialog has no picker showing ${from}`);
    await pointAt(trigger);
    const option = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === to);
    if (!option) throw new Error(`the picker has no ${to}`);
    await pointAt(option);
};
const guestField = () => {
    const field = document.querySelector<HTMLInputElement>('[role="dialog"] #attendee-input');
    if (!field) throw new Error('the dialog has no guest field');
    return field;
};
const pressEscape = () =>
    act(async () => {
        document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

test('Edit event keeps the dialog contract', async () => {
    await expectFormContract({
        kind: 'dialog',
        render: () => createElement(Harness),
        submitLabel: 'Save',
        firstField: 'Title',
        onSubmit: updateEvent.mutateAsync,
        makeChanged: () => type(titleField(), 'Dentist at nine'),
        makeInvalid: () => type(titleField(), ' '),
        invalidField: 'Title',
        modEnterFields: ['Guests', 'Description'],
    });
});

test('an emptied title says "Add a title" under the field and saves nothing', async () => {
    await open();
    await type(titleField(), '');
    await save();
    expect(document.querySelector('[role="dialog"] [data-slot="field-error"]')?.textContent).toBe('Add a title');
    expect(updateEvent.mutateAsync).not.toHaveBeenCalled();
});

// When the event starts and ends after the last Save of an event without a series, which sends only times it changed.
const savedTimes = () => {
    const saved = updateEvent.mutateAsync.mock.calls.at(-1)?.[0];
    return [saved?.startTime ?? opened.startTime, saved?.endTime ?? opened.endTime];
};

test('an emptied start date or all-day end date keeps the form, and Save keeps the date', async () => {
    await open();
    await type('Start date', '');
    await save();
    await settle();
    expect(savedTimes()).toEqual([dentist.startTime, dentist.endTime]);
    await unmount();

    const startTime = new Date(Date.UTC(2026, 9, 9));
    const endTime = new Date(Date.UTC(2026, 9, 11));
    await open({ ...dentist, allDay: true, startTime, endTime });
    await type('End date', '');
    await save();
    await settle();
    expect(savedTimes()).toEqual([startTime, endTime]);
});

test.each([
    { name: 'overnight', start: [22, 0], days: 1, end: [2, 0] },
    { name: 'over three days', start: [10, 0], days: 2, end: [16, 0] },
])('an event $name keeps its length when its start date changes', async ({ start, days, end }) => {
    const from = (day: number) => [
        new Date(2026, 9, day, start[0], start[1]),
        new Date(2026, 9, day + days, end[0], end[1]),
    ];
    const [startTime, endTime] = from(9);
    await open({ ...dentist, startTime, endTime });
    // A year typed by hand passes through the years 2, 20 and 202.
    for (const date of ['0002-10-30', '0020-10-30', '0202-10-30', '2026-10-30']) await type('Start date', date);
    await save();
    await settle();
    expect(savedTimes()).toEqual(from(30));
});

test('an all-day end set before the start comes along to a new start date', async () => {
    const [startTime, endTime] = [new Date(Date.UTC(2026, 11, 20)), new Date(Date.UTC(2026, 11, 21))];
    await open({ ...dentist, allDay: true, startTime, endTime });
    await type('End date', '2026-12-10');
    await type('Start date', '2026-12-05');
    await save();
    await settle();
    expect(savedTimes()).toEqual([new Date(Date.UTC(2026, 11, 5)), new Date(Date.UTC(2026, 11, 6))]);
});

test('passing through the end time keeps the length of an event over several days', async () => {
    const startTime = new Date(2026, 9, 9, 10);
    const endTime = new Date(2026, 9, 11, 16);
    await open({ ...dentist, startTime, endTime });
    await type('Title', 'Festival');
    await act(async () => field('End time').focus());
    await act(async () => field('End time').blur());
    await save();
    await settle();
    expect(savedTimes()).toEqual([startTime, endTime]);
});

test('a guest typed but not added is saved with the event', async () => {
    await open();
    await type(guestField(), 'ada@example.org');
    await save();
    await send();
    expect(updateEvent.mutateAsync.mock.calls.at(-1)?.[0].data?.attendees).toEqual([
        { email: 'ada@example.org', name: undefined, status: 'pending', role: 'required' },
    ]);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test('an edited date shows its form and the rule of its series at once, before the series has loaded', async () => {
    await open(edited);
    expect(titleField().value).toBe('Standup');
    expect(field('Repeat').textContent).toBe('Custom: Every week');
    expect(button('Save').disabled).toBe(false);
});

test('Save updates the event and closes the dialog', async () => {
    await open();
    await type(titleField(), 'Dentist at nine');
    await save();
    await settle();
    expect(updateEvent.mutateAsync.mock.calls.map(([input]) => [input.id, input.title])).toEqual([
        ['e1', 'Dentist at nine'],
    ]);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test('a save hands back the occurrence, what the server stored and where the occurrence starts now', async () => {
    const split = { ...standup, id: 's2', uid: 's2@eigen' };
    updateEvent.mutateAsync.mockImplementationOnce(async () => split);
    await open(standup);
    await type(titleField(), 'Standup at nine');
    await save();
    await pickScope('this-and-following');
    expect(onSaved.mock.calls).toEqual([[{ occurrence: standup, saved: split, startTime: standup.startTime }]]);
});

test('a save the server refuses keeps the dialog open, with no unhandled rejection', async () => {
    updateEvent.mutateAsync.mockImplementation(async () => {
        const failure = new Error('Calendar is read-only');
        // The mutation hook toasts its failure before the dialog sees it.
        onMutationError(failure);
        throw failure;
    });
    await open();
    await type(titleField(), 'Dentist at nine');
    await save();
    await settle();
    expect(updateEvent.mutateAsync).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(button('Save').disabled).toBe(false);
    expect(unhandled).toEqual([]);
});

test('a Save or Escape with nothing changed closes the dialog, and asks and writes nothing', async () => {
    for (const event of [
        standup,
        edited,
        { ...dentist, data: guests },
        { ...standup, ...spaced },
        { ...dentist, title: ' Checkup', description: '', location: ' ', data: guests },
    ]) {
        for (const close of [save, pressEscape]) {
            await open(event);
            await close();
            await settle();
            expect([event.title, dialogTitles()]).toEqual([event.title, ['Edit event']]);
            expect([event.title, onOpenChange.mock.calls]).toEqual([event.title, [[false]]]);
            await unmount();
            onOpenChange.mockClear();
        }
    }
    expect(updateEvent.mutateAsync).not.toHaveBeenCalled();
});

test('a space typed after the title is no edit, for a Save or Escape', async () => {
    for (const close of [save, pressEscape]) {
        await open();
        await type(titleField(), 'Dentist ');
        await close();
        await settle();
        expect(dialogTitles()).toEqual(['Edit event']);
        expect(onOpenChange.mock.calls).toEqual([[false]]);
        await unmount();
        onOpenChange.mockClear();
    }
    expect(updateEvent.mutateAsync).not.toHaveBeenCalled();
});

test('an edit of text a client stored with spaces sends only that field, and emptied ones as none', async () => {
    await open({ ...dentist, ...spaced });
    await type('Location', 'Room 2');
    await save();
    await settle();
    await unmount();

    await open({ ...dentist, ...spaced });
    await type('Description', '');
    await type('Location', '');
    await save();
    await settle();
    const event = { calendarId: 'work', id: 'e1', etag: '1' };
    expect(sentUpdates()).toEqual([
        { ...event, location: 'Room 2' },
        { ...event, description: null, location: null },
    ]);
});

test('a Save with nothing changed before the calendars have loaded sends nothing', async () => {
    calendars = noCalendars;
    await open();
    await save();
    await settle();
    expect(updateEvent.mutateAsync).not.toHaveBeenCalled();
    expect(moveEvent.mutateAsync).not.toHaveBeenCalled();
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test("a save of an event whose calendar the picker doesn't list updates it where it is", async () => {
    await open(dentist, 'u2');
    await type(titleField(), 'Dentist at nine');
    await save();
    await settle();
    expect(sentUpdates()).toEqual([{ calendarId: 'work', id: 'e1', etag: '1', title: 'Dentist at nine' }]);
    expect(moveEvent.mutateAsync).not.toHaveBeenCalled();
});

test('Enter in the title saves the event and closes the dialog', async () => {
    await open();
    await type(titleField(), 'Dentist at nine');
    await act(async () => pressEnter(titleField()));
    await settle();
    expect(updateEvent.mutateAsync.mock.calls.map(([input]) => [input.id, input.title])).toEqual([
        ['e1', 'Dentist at nine'],
    ]);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test('while a save runs, Save shows it is busy and Cancel and Escape wait for it', async () => {
    let finish = () => {};
    updateEvent.mutateAsync.mockImplementation(() => new Promise((resolve) => (finish = () => resolve({ etag: '2' }))));
    await open();
    await type(titleField(), 'Dentist at nine');
    await save();
    expect([button('Cancel').disabled, button('Save').getAttribute('aria-busy')]).toEqual([true, 'true']);
    await click('Cancel');
    await pressEscape();
    expect(onOpenChange).not.toHaveBeenCalled();
    await act(async () => finish());
    await settle();
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test('Save on a series occurrence asks which events to change, and that answer saves and closes it once', async () => {
    await open(standup);
    await type(titleField(), 'Standup at nine');
    await save();
    expect(updateEvent.mutateAsync).not.toHaveBeenCalled();
    expect(dialogTitles()).toEqual(['Edit recurring event']);
    expect(onOpenChange).not.toHaveBeenCalled();

    await click('OK');
    await settle();
    expect(sentUpdates()).toMatchObject([{ id: 's1', scope: 'this', occurrence: '2026-10-09' }]);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test.each(['this', 'this-and-following', 'all'] as const)(
    '%s is one update of the series, naming the date and sending only what was typed',
    async (scope) => {
        await open(standup);
        await type(titleField(), 'Standup at nine');
        await save();
        await pickScope(scope);
        expect(sentUpdates()).toEqual([
            { calendarId: 'work', id: 's1', etag: '1', scope, occurrence: '2026-10-09', title: 'Standup at nine' },
        ]);
        expect(idle.mutateAsync).not.toHaveBeenCalled();
        expect(onOpenChange.mock.calls).toEqual([[false]]);
    },
);

test('an edited date offers every scope, and saves on its series', async () => {
    master = { data: standup };
    await open(edited);
    await type(titleField(), 'Standup at nine');
    await save();
    expect(scopeOptions()).toEqual(['This event', 'This and following events', 'All events in series']);
    await pickScope('this-and-following');
    expect(sentUpdates()).toEqual([
        {
            calendarId: 'work',
            id: 's1',
            etag: '1',
            scope: 'this-and-following',
            occurrence: '2026-10-09',
            title: 'Standup at nine',
        },
    ]);
});

// The server moves the rule a user kept along with the start, and takes one it is sent as picked.
test('a new start on an edited date offers every scope and sends no rule', async () => {
    master = { data: standup };
    await open(edited);
    await type('Start date', '2026-10-10');
    await save();
    expect(scopeOptions()).toEqual(['This event', 'This and following events', 'All events in series']);
    await pickScope('this-and-following');
    expect(sentUpdates()).toMatchObject([{ scope: 'this-and-following', startTime: new Date(2026, 9, 10, 14, 0) }]);
    expect(sentUpdates()[0]).not.toHaveProperty('rrule');
});

// A date's own row holds no rule, so "This event" would change nothing of it.
test.each([
    ['a date', standup],
    ['an edited date', edited],
])('"Does not repeat" picked on %s asks between this and following and all, and not this event', async (_, event) => {
    master = { data: standup };
    await open(event);
    await pointAt(field('Repeat'));
    const none = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === 'Does not repeat');
    if (!none) throw new Error('the repeat picker has no Does not repeat');
    await pointAt(none);
    await save();
    expect(scopeOptions()).toEqual(['This and following events', 'All events in series']);
    await click('OK');
    await settle();
    expect(sentUpdates()).toMatchObject([{ id: 's1', scope: 'this-and-following', rrule: null }]);
});

test('Cancel on the recurring choice sends nothing and brings back the form as it was typed', async () => {
    await open(standup);
    await type(titleField(), 'Standup at nine');
    await save();
    await click('Cancel');
    expect(updateEvent.mutateAsync).not.toHaveBeenCalled();
    expect(dialogTitles()).toEqual(['Edit event']);
    expect(titleField().value).toBe('Standup at nine');
    expect(onOpenChange).not.toHaveBeenCalled();
});

test.each([
    ['the recurring choice', standup],
    ['the guest question', { ...dentist, data: guests }],
])('Escape on %s sends nothing and brings back the form as it was typed', async (_, event) => {
    await open(event);
    await type(titleField(), 'At nine');
    await save();
    await pressEscape();
    await settle();
    expect(updateEvent.mutateAsync).not.toHaveBeenCalled();
    expect(dialogTitles()).toEqual(['Edit event']);
    expect(titleField().value).toBe('At nine');
    expect(button('Save').getAttribute('aria-busy')).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
});

test.each(['Send', 'Move'])('a double click on %s makes one request', async (label) => {
    let finish = () => {};
    const answer = new Promise<void>((resolve) => (finish = resolve));
    updateEvent.mutateAsync.mockImplementation(() => answer.then(() => ({ etag: '2' })));
    moveEvent.mutateAsync.mockImplementation(() => answer.then(() => ({ etag: '2' })));
    if (label === 'Move') await openTheirs({ ...dentist, data: guests });
    else await open({ ...dentist, data: guests });
    await type(titleField(), 'Dentist at nine');
    await save();
    await click(label);
    await click(label);
    await act(async () => finish());
    await settle();
    expect(updateEvent.mutateAsync.mock.calls.length + moveEvent.mutateAsync.mock.calls.length).toBe(1);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

const ada = guests.attendees[0];
const bea = { email: 'bea@example.org', status: 'accepted' as const, role: 'required' as const };

test('a save that mails guests asks first, and Send saves it and closes the dialog once', async () => {
    await open({ ...dentist, data: guests });
    await type(titleField(), 'Dentist at nine');
    await save();
    expect(dialogTitles()).toEqual([SEND]);
    expect(updateEvent.mutateAsync).not.toHaveBeenCalled();
    await send();
    expect(sentUpdates().map((input) => input.title)).toEqual(['Dentist at nine']);
    expect(dialogTitles()).not.toContain(SEND);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test('Cancel on the guest question sends nothing and brings back the form as it was typed', async () => {
    await open({ ...standup, data: guests });
    await type(titleField(), 'Standup at nine');
    await save();
    await pickScope('all');
    expect(dialogTitles()).toEqual([SEND]);
    await click('Cancel');
    expect(updateEvent.mutateAsync).not.toHaveBeenCalled();
    expect(dialogTitles()).toEqual(['Edit event']);
    expect(titleField().value).toBe('Standup at nine');
    expect(onOpenChange).not.toHaveBeenCalled();
});

test('a save that tells nobody but me saves at once', async () => {
    const me = { email: session.user.email, status: 'accepted' as const, role: 'required' as const };
    await open({ ...dentist, data: { attendees: [me] } });
    await type(titleField(), 'Dentist at nine');
    await save();
    await settle();
    expect(sentUpdates().map((input) => input.title)).toEqual(['Dentist at nine']);
    expect(dialogTitles()).not.toContain(SEND);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

// On someone else's calendar the server leaves out only its owner, so the saver on the list is told like any guest.
const OWNER = testRef('owner'.padEnd(32, '0'));
test.each([
    ['the saver', { email: session.user.email }, true],
    ["the calendar's owner", { email: 'owner@test.eigen.is', ref: OWNER }, false],
])("a save on another person's calendar that lists %s asks first: %p", async (_, who, asks) => {
    const share = { id: 'sh1', ownerUserId: OWNER, calendarId: 'work', calendarName: 'Work', calendarColor: '#000' };
    sharedCalendars = {
        data: [{ ...share, permission: 'write', color: null, visible: true, createdAt: created, updatedAt: created }],
    };
    const attendees = [{ ...who, status: 'accepted' as const, role: 'required' as const }];
    await open({ ...dentist, data: { attendees } }, OWNER);
    await type(titleField(), 'Dentist at nine');
    await save();
    await settle();
    expect(dialogTitles().includes(SEND)).toBe(asks);
    expect(updateEvent.mutateAsync).toHaveBeenCalledTimes(asks ? 0 : 1);
});

// The series' guests hear a change to more than one date, and a date's own guests a change to that date.
test.each([
    ['this', false],
    ['this-and-following', true],
    ['all', true],
] as const)(
    'on a date without guests of a series with guests, %s asks before it mails them: %p',
    async (scope, asks) => {
        master = { data: { ...standup, data: guests } };
        await open(edited);
        await type(titleField(), 'Standup at nine');
        await save();
        await pickScope(scope);
        expect(dialogTitles().includes(SEND)).toBe(asks);
        expect(updateEvent.mutateAsync).toHaveBeenCalledTimes(asks ? 0 : 1);
    },
);

// Until the series has loaded, or when it failed to, its guests are unknown, so a save of more than one date asks.
test.each([
    ['this', false],
    ['this-and-following', true],
    ['all', true],
] as const)('on a date whose series has not loaded, %s asks before it saves: %p', async (scope, asks) => {
    await open(edited);
    await type(titleField(), 'Standup at nine');
    await save();
    await pickScope(scope);
    expect(dialogTitles().includes(SEND)).toBe(asks);
    expect(updateEvent.mutateAsync).toHaveBeenCalledTimes(asks ? 0 : 1);
});

test('This event on a date whose guests the user left alone sends no guests', async () => {
    await open({ ...standup, data: { attendees: [ada, bea] } });
    await type(titleField(), 'Standup at nine');
    await save();
    await pickScope('this');
    await send();
    expect(sentUpdates()).toMatchObject([{ scope: 'this', title: 'Standup at nine' }]);
    expect(sentUpdates()[0]?.data).toBeUndefined();
});

test('This event sends the list the user changed, and asks first, as the guest left hears it', async () => {
    await open({ ...standup, data: { attendees: [ada, bea] } });
    await click(`Remove ${bea.email}`);
    await save();
    await pickScope('this');
    expect(dialogTitles()).toEqual([SEND]);
    await send();
    expect(sentUpdates()).toMatchObject([{ scope: 'this', data: { attendees: [ada] } }]);
});

const addGuest = async (email: string) => {
    await type(guestField(), email);
    await act(async () => pressEnter(guestField()));
};
// What the last save sent.
const savedForSeries = () => sentUpdates().at(-1);

test("All events from a date with its own list leaves the series' guests and data alone", async () => {
    master = { data: { ...standup, data: { attendees: [ada, bea], url: 'https://series.test' } } };
    await open({ ...edited, data: { attendees: [bea], url: 'https://date.test' } });
    await type(titleField(), 'Standup at nine');
    await save();
    await pickScope('all');
    await send();
    expect(savedForSeries()).toMatchObject({ id: 's1', scope: 'all' });
    expect(JSON.stringify(savedForSeries())).not.toContain('example.org');
    expect(JSON.stringify(savedForSeries())).not.toContain('https://date.test');
});

test('a guest added and removed again is no edit, so Save only closes the dialog', async () => {
    await open({ ...standup, data: guests });
    await addGuest('dee@example.org');
    await click('Remove dee@example.org');
    await save();
    await settle();
    expect(dialogTitles()).toEqual(['Edit event']);
    expect(updateEvent.mutateAsync).not.toHaveBeenCalled();
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test('All events from a date with its own list sends that list as the user left it, for the server to apply', async () => {
    master = { data: { ...standup, data: { attendees: [ada, bea], url: 'https://series.test' } } };
    const cy = { ...ada, email: 'cy@example.org' };
    await open({ ...edited, data: { attendees: [bea, cy], url: 'https://date.test' } });
    await click(`Remove ${bea.email}`);
    await addGuest('dee@example.org');
    await save();
    await pickScope('all');
    await send();
    expect(savedForSeries()?.data?.attendees?.map((guest) => guest.email)).toEqual([cy.email, 'dee@example.org']);
    expect(JSON.stringify(savedForSeries())).not.toContain('https://');
});

test("removing a one-off event's last guest saves an empty list", async () => {
    await open({ ...dentist, data: { attendees: [ada] } });
    await click(`Remove ${ada.email}`);
    await save();
    await send();
    expect(savedForSeries()?.data?.attendees).toEqual([]);
});

test("a move to another owner's calendar asks first, and Move saves it in one call and closes once", async () => {
    await openTheirs({ ...dentist, data: guests });
    await save();
    expect(moveEvent.mutateAsync).not.toHaveBeenCalled();
    expect(dialogText().some((text) => text?.includes('get a new invitation'))).toBe(true);

    await click('Move');
    await settle();
    expect(moveEvent.mutateAsync.mock.calls.map(([input]) => input)).toEqual([
        { calendarId: 'work', id: 'e1', etag: '1', targetCalendarId: 'work', targetOwnerId: session.user.id },
    ]);
    expect(idle.mutateAsync).not.toHaveBeenCalled();
    expect(deleteEvent.mutateAsync).not.toHaveBeenCalled();
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

// A date without guests may belong to a series with them, who hear of a move to another owner as a cancellation.
test.each([
    ['has guests', { data: { ...standup, data: guests } }],
    ['has not loaded', noMaster],
])('a move to another owner from a date without guests asks first when its series %s', async (_, series) => {
    master = series;
    await openTheirs(edited);
    await save();
    expect(dialogTitles()).toEqual(['Move to another calendar owner?']);
    await click('Cancel');
    await settle();
    expect(moveEvent.mutateAsync).not.toHaveBeenCalled();
    expect(dialogTitles()).toEqual(['Edit event']);
});

test('a move that failed is retried as one call, into the calendar picked since', async () => {
    calendars = twoCalendars;
    moveEvent.mutateAsync.mockImplementationOnce(async () => {
        const failure = new Error('Network error');
        onMutationError(failure);
        throw failure;
    });
    await openTheirs({ ...dentist, data: guests });
    await save();
    await click('Move');
    await settle();
    await click('Cancel');
    await pick('Work', 'Personal');
    await save();
    await click('Move');
    await settle();
    expect(moveEvent.mutateAsync.mock.calls.map(([input]) => input)).toMatchObject([
        { targetCalendarId: 'work' },
        { targetCalendarId: 'personal' },
    ]);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test('a move with edits is one call that carries what was typed, and no update', async () => {
    calendars = twoCalendars;
    await open();
    await type(titleField(), 'Dentist at nine');
    await pick('Work', 'Personal');
    await save();
    await settle();
    expect(moveEvent.mutateAsync.mock.calls.map(([input]) => input)).toEqual([
        {
            calendarId: 'work',
            id: 'e1',
            etag: '1',
            targetCalendarId: 'personal',
            targetOwnerId: session.user.id,
            title: 'Dentist at nine',
        },
    ]);
    expect(updateEvent.mutateAsync).not.toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalledTimes(1);
});

test('a move whose edits mail guests asks first, and Cancel writes nothing and keeps what was typed', async () => {
    calendars = twoCalendars;
    await open({ ...dentist, data: guests });
    await type(titleField(), 'Dentist at nine');
    await pick('Work', 'Personal');
    await save();
    expect(dialogText().some((text) => text?.includes(SEND))).toBe(true);
    await click('Cancel');
    await settle();
    expect(moveEvent.mutateAsync).not.toHaveBeenCalled();
    expect(titleField().value).toBe('Dentist at nine');

    await save();
    await send();
    expect(moveEvent.mutateAsync.mock.calls.map(([input]) => input)).toMatchObject([
        { targetCalendarId: 'personal', title: 'Dentist at nine' },
    ]);
});

test('a move of a series date with edits says they reach every date, and asks no scope', async () => {
    calendars = twoCalendars;
    await open(standup);
    await type(titleField(), 'Standup at nine');
    await pick('Work', 'Personal');
    await save();
    expect(dialogText().some((text) => text?.includes('Your changes apply to every date of the series.'))).toBe(true);
    await click('Move');
    await settle();
    expect(dialogText().some((text) => text?.includes('Edit recurring event'))).toBe(false);
    expect(moveEvent.mutateAsync.mock.calls.map(([input]) => input)).toEqual([
        {
            calendarId: 'work',
            id: 's1',
            etag: '1',
            occurrence: '2026-10-09',
            targetCalendarId: 'personal',
            targetOwnerId: session.user.id,
            title: 'Standup at nine',
        },
    ]);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test("copying an invitation's guests saves nothing", async () => {
    await open(invitation);
    await click('Copy emails');
    await settle();
    expect(updateEvent.mutateAsync).not.toHaveBeenCalled();
    expect(idle.mutateAsync).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
});

test('a save sends a deleted guest back with the stamp stored for her, beside a guest added there', async () => {
    await open({ ...dentist, data: { attendees: [oldAnna, ada] } });
    await type(titleField(), 'Dentist at nine');
    await type(guestField(), 'dee@example.org');
    await save();
    await send();
    expect(updateEvent.mutateAsync.mock.calls.at(-1)?.[0].data?.attendees).toEqual([
        oldAnna,
        ada,
        { email: 'dee@example.org', name: undefined, status: 'pending', role: 'required' },
    ]);
});

test('a member picked in the guest field is sent with their reference, and a typed outside address without one', async () => {
    suggestions = [
        {
            kind: 'team',
            id: 'bea@test.eigen.is',
            displayName: 'Bea de Wit',
            email: 'bea@test.eigen.is',
            teamId: 't',
            ref: BEA,
        },
    ];
    await open();
    await type(guestField(), 'bea');
    await act(async () => {
        document
            .querySelector('[role="dialog"] li')
            ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    });
    suggestions = [];
    await type(guestField(), 'ada@example.org');
    await save();
    await send();
    expect(updateEvent.mutateAsync.mock.calls.at(-1)?.[0].data?.attendees).toEqual([
        { email: 'bea@test.eigen.is', name: 'Bea de Wit', status: 'pending', role: 'required', ref: BEA },
        { email: 'ada@example.org', name: undefined, status: 'pending', role: 'required' },
    ]);
    expect(updateEvent.mutateAsync.mock.calls.at(-1)?.[0].data?.attendees?.[1]?.ref).toBeUndefined();
});

test('a guest whose stamp names a deleted account shows as deleted, and Remove saves the list without her', async () => {
    await open({ ...dentist, data: { attendees: [oldAnna, ada] } });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(dialogText().join('')).toContain('Anna Jansen (deleted)');
    await click(`Remove ${oldAnna.email}`);
    await save();
    await send();
    expect(updateEvent.mutateAsync.mock.calls.at(-1)?.[0].data?.attendees).toEqual([ada]);
});

test("a member picked for a deleted guest's address, once she is removed, is sent as the member picked", async () => {
    const NEW_ANNA = testRef('newanna'.padEnd(32, '0'));
    const email = oldAnna.email;
    suggestions = [{ kind: 'team', id: email, displayName: 'Anna de Boer', email, teamId: 't', ref: NEW_ANNA }];
    await open({ ...dentist, data: { attendees: [oldAnna] } });
    await click(`Remove ${email}`);
    await type(guestField(), 'anna');
    await act(async () => {
        document
            .querySelector('[role="dialog"] li')
            ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    });
    await save();
    await send();
    expect(updateEvent.mutateAsync.mock.calls.at(-1)?.[0].data?.attendees).toEqual([
        { email, name: 'Anna de Boer', status: 'pending', role: 'required', ref: NEW_ANNA },
    ]);
});

// An event with a call, whose link the server put in the Location, and its own row with who can join.
const CALL_LINK = `http://localhost:3000/meet/${session.user.id}/m1`;
const review: CalendarEventOccurrence = { ...dentist, title: 'Review', location: CALL_LINK, callId: 'm1' };
const openReview = (event = review, callAccess: MeetingAccess | null = 'trusted') => {
    master = { data: { ...event, callAccess } };
    return open(event);
};
const callType = () => field('Who can join').textContent;
const hasButton = (label: string) =>
    [...document.querySelectorAll('[role="dialog"] button')].some((b) => b.textContent === label);
const shownText = (label: string) => {
    const box = field(label);
    return box instanceof HTMLInputElement || box instanceof HTMLTextAreaElement ? box.value : undefined;
};
const at = { calendarId: 'work', id: 'e1', etag: '1' };

test("the fields leave out the call's link, and a Save with nothing changed sends nothing", async () => {
    const taken = { ...review, location: 'Room 1', description: `${CALL_LINK}\nAgenda` };
    for (const [event, location, description] of [
        [review, '', ''],
        [taken, 'Room 1', 'Agenda'],
    ] as const) {
        await openReview(event);
        expect([shownText('Location'), shownText('Description')]).toEqual([location, description]);
        expect(callType()).toBe('Trusted');
        await save();
        await settle();
        await unmount();
    }
    expect(dialogTitles()).toEqual([]);
    expect(updateEvent.mutateAsync).not.toHaveBeenCalled();
});

test('a call is added, changed and removed as what it is, and nothing else goes along', async () => {
    await open();
    await click('Add call');
    await save();
    await settle();
    await unmount();

    await openReview();
    await pick('Trusted', 'Restricted');
    await save();
    await settle();
    await unmount();

    await openReview();
    await click('Remove call');
    await save();
    await settle();
    expect(sentUpdates()).toEqual([
        { ...at, call: { access: 'trusted' } },
        { ...at, call: { access: 'restricted' } },
        { ...at, call: null },
    ]);
});

test('a removed call asks "Discard changes?", and one added again in its place is no change', async () => {
    await openReview();
    await click('Remove call');
    await pressEscape();
    expect(dialogTitles()).toContain('Discard changes?');
    await click('Keep editing');
    await click('Add call');
    await save();
    await settle();
    expect(updateEvent.mutateAsync).not.toHaveBeenCalled();
});

test('until the type is known the call shows none, and can be neither changed nor removed', async () => {
    await open(review);
    expect(callType()).toBe('');
    expect(button('Remove call').disabled).toBe(true);
    expect(field('Who can join').matches(':disabled')).toBe(true);
    expect(shownText('Location')).toBe('');
});

test('a call deleted from the call itself leaves its link as text, and another can be added', async () => {
    await openReview(review, null);
    expect(shownText('Location')).toBe(CALL_LINK);
    await click('Add call');
    await save();
    await settle();
    expect(sentUpdates()).toEqual([{ ...at, call: { access: 'trusted' } }]);
});

test('a changed call of a series asks between this and following and all', async () => {
    const series = { ...standup, location: CALL_LINK, callId: 'm1' };
    await openReview(series);
    await pick('Trusted', 'Restricted');
    await save();
    expect(scopeOptions()).toEqual(['This and following events', 'All events in series']);
    await pickScope('all');
    expect(sentUpdates()).toMatchObject([{ id: 's1', scope: 'all', call: { access: 'restricted' } }]);
});

// Guests hear of a new or a lost link. A new type is on the Meeting alone, unless a split makes the later dates another.
test.each([
    ['a new type', () => pick('Trusted', 'Restricted'), null, false],
    ['a removed call', () => click('Remove call'), null, true],
    ['a new type of every date', () => pick('Trusted', 'Restricted'), 'all', false],
    ['a new type of the later dates', () => pick('Trusted', 'Restricted'), 'this-and-following', true],
] as const)('%s asks to mail the guests only when they hear of it', async (_, change, scope, asks) => {
    await openReview({ ...(scope ? standup : review), location: CALL_LINK, callId: 'm1', data: guests });
    await change();
    await save();
    if (scope) await pickScope(scope);
    await settle();
    expect(dialogTitles().includes(SEND)).toBe(asks);
    expect(updateEvent.mutateAsync).toHaveBeenCalledTimes(asks ? 0 : 1);
});

test('an invitation offers no call', async () => {
    await open(invitation);
    expect(hasButton('Add call')).toBe(false);
});

test('a move to another owner leaves the call as it is, says so and sends none', async () => {
    sharedCalendars = { data: [theirWork] };
    await openReview();
    await pick('Trusted', 'Restricted');
    await pick('Work', 'Their work');
    expect(callType()).toBe('Trusted');
    expect(field('Who can join').matches(':disabled')).toBe(true);
    expect(button('Remove call').disabled).toBe(true);
    expect(dialogText().join('')).toContain('You can change the call after the move');
    await save();
    await settle();
    expect(moveEvent.mutateAsync.mock.calls.map(([input]) => input)).toEqual([
        { ...at, targetCalendarId: 'work', targetOwnerId: 'u2' },
    ]);
});

test('a move within one owner takes the changed call along', async () => {
    calendars = twoCalendars;
    await openReview();
    await click('Remove call');
    await pick('Work', 'Personal');
    await save();
    await settle();
    expect(moveEvent.mutateAsync.mock.calls.map(([input]) => input.call)).toEqual([null]);
});
