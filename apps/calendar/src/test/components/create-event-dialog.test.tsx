// New event keeps the dialog contract, says Create, and with no title says "Add a title" under the field. Enter in the
// guest field adds the guest and Enter in a time field sets the time, and neither saves. A guest typed but not added
// goes out with the event, and one the field refuses keeps the dialog open with the reason. The guest row's buttons are
// named and save nothing. A save the server refuses keeps the dialog open with no unhandled rejection, every opening
// starts empty, and there is no form until the calendars have loaded. An emptied date keeps the form and its old date.
// A call goes out with the event only once it was added, or when the dialog opened with one.
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import type { Attendee, CalendarItem, CreateEventInput } from '@workspace/lib/types/calendar';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pressEnter } from '@workspace/ui/test/press-enter';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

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
const session = { user: { id: 'u1', email: 'me@test.eigen.is', name: 'Me' } };
// Stable across renders, as React Query's results are.
const loaded = { data: [work] };
const loading = { data: undefined };
let calendars: { data: CalendarItem[] | undefined } = loaded;
const sharedCalendars = { data: [] };
const createEvent = { mutateAsync: mock(async (_input: CreateEventInput) => {}), isPending: false };
const noSuggestions = { suggestions: [], isLoading: false };
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realCalendar = { ...(await import('@workspace/lib/calendar')) };
const realContacts = { ...(await import('@workspace/lib/contacts')) };
const realPublic = { ...(await import('@workspace/lib/public')) };
let publicConfig = { publicLinks: true };
let callsEnabled = true;
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session }));
mock.module('@workspace/lib/calendar', () => ({
    ...realCalendar,
    useCalendars: () => calendars,
    useSharedCalendars: () => sharedCalendars,
    useCreateEvent: () => createEvent,
}));
mock.module('@workspace/lib/contacts', () => ({ ...realContacts, useContactSuggestions: () => noSuggestions }));
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePublicConfig: () => ({ data: publicConfig }),
    useCallsEnabled: () => callsEnabled,
}));
// The lookup and the address book know no one, so a guest row shows the address it was given.
const realFetch = globalThis.fetch;
const lookup = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
        async (input: URL | RequestInfo, init?: RequestInit) =>
            /\/(users\/lookup|contacts)$/.test(String(input)) ? Response.json([]) : realFetch(input, init),
        { preconnect: fetch.preconnect },
    ),
);
afterAll(() => {
    lookup.mockRestore();
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/calendar', () => realCalendar);
    mock.module('@workspace/lib/contacts', () => realContacts);
    mock.module('@workspace/lib/public', () => realPublic);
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

// A mutation hook toasts its failure before the dialog sees it, and the dialog drops only a toasted error.
const toasted = (message: string) => {
    const failure = new Error(message);
    onMutationError(failure);
    return failure;
};
const { CreateEventDialog } = await import('../../components/create-event-dialog');

const onOpenChange = mock((_open: boolean) => {});
let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => {
    createEvent.mutateAsync.mockReset();
    createEvent.mutateAsync.mockImplementation(async () => {});
    onOpenChange.mockClear();
    calendars = loaded;
    publicConfig = { publicLinks: true };
    callsEnabled = true;
    unhandled.length = 0;
});

// The dialog under a parent that owns `open`, as the calendar route does, so a test can close and reopen it.
let setOpen = (_open: boolean) => {};
function Harness() {
    const [open, setOpenState] = useState(true);
    setOpen = setOpenState;
    return createElement(CreateEventDialog, {
        open,
        onOpenChange: (next: boolean) => {
            onOpenChange(next);
            setOpenState(next);
        },
        defaultDate: new Date(2026, 9, 9),
    });
}

async function open() {
    ({ unmount } = await renderInDocument(createElement(Harness)));
}

const dialog = () => document.querySelector('[role="dialog"]');
const input = (selector: string) => {
    const field = document.querySelector<HTMLInputElement>(`[role="dialog"] ${selector}`);
    if (!field) throw new Error(`the dialog has no ${selector}`);
    return field;
};
const titleField = () => input('input[placeholder="Add title"]');
const guestField = () => input('#attendee-input');
// A pending button's spinner comes before its label.
const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
        (b) => b.lastChild?.textContent === label,
    );
const create = () => act(async () => button('Create')?.click());

// An icon-only button, found by the name a screen reader reads out.
const named = (label: string) => {
    const found = document.querySelector<HTMLButtonElement>(`[role="dialog"] button[aria-label="${label}"]`);
    if (!found) throw new Error(`the dialog has no button named ${label}`);
    return found;
};

const enter = (field: HTMLInputElement) => act(async () => pressEnter(field));
// A guest row shows once the lookup has answered for its address.
const guests = async () => {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    return [...(dialog()?.querySelectorAll('.group') ?? [])].map((row) => row.textContent);
};
const errorText = () => dialog()?.querySelector('[data-slot="field-error"]')?.textContent;
const titles = () => [...document.querySelectorAll('[role="dialog"] h2')].map((h) => h.textContent);
const ada: Attendee = { email: 'ada@example.org', name: undefined, status: 'pending', role: 'required' };

test('New event keeps the dialog contract', async () => {
    await expectFormContract({
        kind: 'dialog',
        render: () => createElement(Harness),
        submitLabel: 'Create',
        firstField: 'Title',
        onSubmit: createEvent.mutateAsync,
        makeChanged: () => type(titleField(), 'Dentist'),
        makeInvalid: () => type(titleField(), '   '),
        invalidField: 'Title',
        modEnterFields: ['Guests', 'Start time', 'Description'],
    });
});

test('a title of only spaces says "Add a title" under the field and saves nothing', async () => {
    await open();
    await type(titleField(), '   ');
    await create();
    expect(errorText()).toBe('Add a title');
    expect(createEvent.mutateAsync).not.toHaveBeenCalled();
});

test('Enter in the guest field adds the guest and saves nothing, and the guest goes out with the event', async () => {
    await open();
    await type(titleField(), 'Dentist');
    await type(guestField(), 'ada@example.org');
    await enter(guestField());
    expect(await guests()).toEqual(['ada@example.orgPending']);
    expect(guestField().value).toBe('');
    expect(createEvent.mutateAsync).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();

    await create();
    expect(createEvent.mutateAsync.mock.calls[0]?.[0].data).toEqual({ attendees: [ada] });
});

test('a guest typed but not added goes out with the event', async () => {
    await open();
    await type(titleField(), 'Dentist');
    await type(guestField(), 'ada@example.org');
    await create();
    expect(createEvent.mutateAsync.mock.calls[0]?.[0].data).toEqual({ attendees: [ada] });
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test('a typed guest the field refuses keeps the dialog open, with the reason under the field', async () => {
    await open();
    await type(titleField(), 'Dentist');
    await type(guestField(), 'me@test.eigen.is');
    await create();
    expect(createEvent.mutateAsync).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(errorText()).toBe('You cannot invite yourself');
    expect(document.activeElement).toBe(guestField());
});

test('a typed guest is a change, so Esc asks before it drops it', async () => {
    await open();
    await type(guestField(), 'ada@');
    await act(async () => {
        guestField().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(titles()).toContain('Discard changes?');
});

test("the guest row's add and remove buttons are named and save nothing", async () => {
    await open();
    await type(titleField(), 'Dentist');
    await type(guestField(), 'ada@example.org');
    await act(async () => named('Add').click());
    expect(await guests()).toEqual(['ada@example.orgPending']);
    await type(guestField(), 'bob@example.org');
    await act(async () => named('Add').click());
    await act(async () => named('Remove ada@example.org').click());
    expect(await guests()).toEqual(['bob@example.orgPending']);
    await act(async () => named('Remove bob@example.org').click());
    expect(await guests()).toEqual([]);
    expect(createEvent.mutateAsync).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
});

test('Enter in a time field sets the time and saves nothing', async () => {
    await open();
    await type(titleField(), 'Dentist');
    const startTime = input('input.tabular-nums');
    await type(startTime, '14:00');
    await enter(startTime);
    expect(createEvent.mutateAsync).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();

    await create();
    expect(createEvent.mutateAsync.mock.calls[0]?.[0].startTime).toEqual(new Date(2026, 9, 9, 14, 0));
});

test('a save the server refuses keeps the dialog open, with no unhandled rejection', async () => {
    createEvent.mutateAsync.mockImplementation(async () => {
        throw toasted('Calendar is read-only');
    });
    await open();
    await type(titleField(), 'Dentist');
    await create();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(createEvent.mutateAsync).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(button('Create')?.getAttribute('aria-busy')).toBeNull();
    expect(unhandled).toEqual([]);
});

test('times the caller gives fill the start and end, and all day', async () => {
    const save = async (initial: { start: Date; end: Date; allDay: boolean }) => {
        createEvent.mutateAsync.mockClear();
        ({ unmount } = await renderInDocument(createElement(CreateEventDialog, { open: true, onOpenChange, initial })));
        await type(titleField(), 'Focus');
        await create();
        await unmount();
        const input = createEvent.mutateAsync.mock.calls[0]?.[0];
        // toMatchObject would pass any Date against any other.
        return { startTime: input?.startTime, endTime: input?.endTime, allDay: input?.allDay };
    };
    expect(
        await save({ start: new Date(2026, 9, 9, 10, 0), end: new Date(2026, 9, 9, 11, 30), allDay: false }),
    ).toEqual({ startTime: new Date(2026, 9, 9, 10, 0), endTime: new Date(2026, 9, 9, 11, 30), allDay: false });
    expect(await save({ start: new Date(2026, 9, 9), end: new Date(2026, 9, 9), allDay: true })).toEqual({
        startTime: new Date(Date.UTC(2026, 9, 9)),
        endTime: new Date(Date.UTC(2026, 9, 10)),
        allDay: true,
    });
});

const shown = (label: string) => {
    const box = field(label);
    return box instanceof HTMLInputElement ? box.value : undefined;
};

test('an emptied date keeps the form and the date it had, and shows it again once the field is left', async () => {
    const day = new Date(2026, 9, 9);
    const initial = { start: day, end: day, allDay: true };
    ({ unmount } = await renderInDocument(createElement(CreateEventDialog, { open: true, onOpenChange, initial })));
    await type(titleField(), 'Holiday');
    for (const label of ['Start date', 'End date']) {
        await act(async () => field(label).focus());
        await type(label, '');
        expect(shown(label)).toBe('');
        await act(async () => titleField().focus());
        expect(shown(label)).toBe('2026-10-09');
    }
    await type('Start date', '');
    await create();
    const saved = createEvent.mutateAsync.mock.calls[0]?.[0];
    expect([saved?.startTime, saved?.endTime]).toEqual([
        new Date(Date.UTC(2026, 9, 9)),
        new Date(Date.UTC(2026, 9, 10)),
    ]);
});

test('a new start date moves the end along, all day or past midnight', async () => {
    const move = async (initial: { start: Date; end: Date; allDay: boolean }) => {
        createEvent.mutateAsync.mockClear();
        ({ unmount } = await renderInDocument(createElement(CreateEventDialog, { open: true, onOpenChange, initial })));
        await type(titleField(), 'Trip');
        await type('Start date', '2026-10-30');
        await create();
        await unmount();
        const saved = createEvent.mutateAsync.mock.calls[0]?.[0];
        return [saved?.startTime, saved?.endTime];
    };
    expect(await move({ start: new Date(2026, 9, 9, 22, 0), end: new Date(2026, 9, 10, 2, 0), allDay: false })).toEqual(
        [new Date(2026, 9, 30, 22, 0), new Date(2026, 9, 31, 2, 0)],
    );
    expect(await move({ start: new Date(2026, 9, 9), end: new Date(2026, 9, 11), allDay: true })).toEqual([
        new Date(Date.UTC(2026, 9, 30)),
        new Date(Date.UTC(2026, 10, 2)),
    ]);
});

test('closing and reopening starts empty', async () => {
    await open();
    await type(titleField(), 'Dentist');
    await type(guestField(), 'ada@example.org');
    await enter(guestField());
    await act(async () => setOpen(false));
    await act(async () => setOpen(true));
    expect(titleField().value).toBe('');
    expect(await guests()).toEqual([]);
});

test('there is no form until the calendars have loaded', async () => {
    calendars = loading;
    await open();
    expect(dialog()?.querySelector('input')).toBeNull();
    expect(button('Create')).toBeUndefined();
});

const sentCall = () => createEvent.mutateAsync.mock.calls[0]?.[0].call;
// Radix opens its Select and picks an option on the pointer events, not on click.
const pointAt = (element: Element) =>
    act(async () => {
        element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        element.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
const callTypes = async () => {
    await pointAt(field('Who can join'));
    return [...document.querySelectorAll('[role="option"]')];
};
// What a screen reader says after the type.
const callHint = () =>
    document.getElementById(field('Who can join').getAttribute('aria-describedby') ?? '')?.textContent;
const pickType = async (label: string) => {
    const option = (await callTypes()).find((o) => o.textContent === label);
    if (!option) throw new Error(`the call has no ${label}`);
    await pointAt(option);
};
const openWithCall = async () => {
    ({ unmount } = await renderInDocument(createElement(CreateEventDialog, { open: true, onOpenChange, call: true })));
};

test('an event gets no call by itself, and Add call gives it one that Trusted people join', async () => {
    await open();
    await type(titleField(), 'Standup');
    await create();
    expect(sentCall()).toBeUndefined();
    await unmount();
    createEvent.mutateAsync.mockClear();

    await open();
    await type(titleField(), 'Standup');
    await act(async () => button('Add call')?.click());
    expect(field('Who can join').textContent).toBe('Trusted');
    expect(button('Add call')).toBeUndefined();
    await create();
    expect(sentCall()).toEqual({ access: 'trusted' });
});

test('the picked type goes out, and Remove call takes the call back', async () => {
    await open();
    await type(titleField(), 'Standup');
    await act(async () => button('Add call')?.click());
    expect(callHint()).toBe('Colleagues and invited people can join');
    await pickType('Restricted');
    expect(callHint()).toBe('Only invited people can join');
    await create();
    expect(sentCall()).toEqual({ access: 'restricted' });
    await unmount();
    createEvent.mutateAsync.mockClear();

    await open();
    await type(titleField(), 'Standup');
    await act(async () => button('Add call')?.click());
    await act(async () => named('Remove call').click());
    await create();
    expect(sentCall()).toBeUndefined();
});

test('Add call and Remove call hand the focus to what takes their place', async () => {
    await open();
    await act(async () => button('Add call')?.click());
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Who can join');
    await act(async () => named('Remove call').click());
    expect(document.activeElement?.textContent).toBe('Add call');
    await unmount();
    await openWithCall();
    expect(document.activeElement?.getAttribute('placeholder')).toBe('Add title');
});

test('a call is a change, and the one the dialog opened with is not', async () => {
    const pressEscape = () =>
        act(async () => {
            titleField().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        });
    await openWithCall();
    await pressEscape();
    expect(titles()).toEqual(['New event']);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
    await unmount();

    await open();
    await act(async () => button('Add call')?.click());
    await pressEscape();
    expect(titles()).toContain('Discard changes?');
});

test('a dialog opened with a call sends it', async () => {
    await openWithCall();
    await type(titleField(), 'Standup');
    await create();
    expect(sentCall()).toEqual({ access: 'trusted' });
});

test('Open is offered only while public links are on', async () => {
    const labels = async () => {
        await openWithCall();
        const shown = (await callTypes()).map((option) => option.textContent);
        await unmount();
        return shown;
    };
    expect(await labels()).toEqual(['Open', 'Trusted', 'Restricted']);
    publicConfig = { publicLinks: false };
    expect(await labels()).toEqual(['Trusted', 'Restricted']);
});

test('a server without calls offers none', async () => {
    callsEnabled = false;
    await open();
    expect(button('Add call')).toBeUndefined();
});
