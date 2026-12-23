// Two clients on one event, through the real hooks and dialogs against a server stub that judges etags as the API does.
// A write on a stale etag is refused, says so, and the next try goes through on what was reloaded, with the dialog
// still open. A save keeps the detail column open on the saved event, and a delete closes it. Edit event keeps what was
// typed and follows the rest: a refetch moves only the fields nobody touched, and typed edits can't overwrite a change
// unseen. So a guest's reply costs a form nothing, and a second Save doesn't revert it. A refusal behind a question,
// which scope or whether to mail the guests, brings back the form. A move is one write with what was typed, so a refused
// one keeps the typed text and the redo moves all of the form.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import type {
    Attendee,
    CalendarEvent,
    CalendarEventOccurrence,
    CalendarItem,
    RecurrenceScope,
    SeriesScope,
    SharedCalendar,
} from '@workspace/lib/types/calendar';
import { type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import { dialogTitles } from '../dialog-titles';

installHappyDom();

const USER = 'u1'.padEnd(32, '0');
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
const teamCalendar: SharedCalendar = {
    id: 'share1',
    calendarId: 'team',
    calendarName: 'Team',
    calendarColor: '#000000',
    color: null,
    ownerUserId: 'u2',
    permission: 'write',
    visible: true,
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
    sequence: 0,
    etag: 'v1',
    data: null,
    createByUserId: null,
    invitation: false,
    callId: null,
    createdAt: created,
    updatedAt: created,
    occurrenceDate: '2026-10-09',
};

// The one event on the server, and every write that reached it with the etag it carried.
const server = {
    event: dentist,
    revision: 1,
    shared: [] as SharedCalendar[],
    writes: [] as { write: string; etag: string | undefined; scope?: RecurrenceScope }[],
    // What the last cross-home copy was created with.
    created: null as Partial<CalendarEvent> | null,
    // Answers the next write of this kind with this status once, for a save that fails halfway.
    failNext: null as { write: string; status: number } | null,
};
const refused = (status: number) => ({ data: null, error: { status, value: 'Refused' }, status });
const answered = <T,>(data: T) => ({ data, error: null, status: 200 });
const nextRevision = () => {
    server.revision += 1;
    return `v${server.revision}`;
};
const changeFieldsElsewhere = (fields: Partial<CalendarEvent>) => {
    server.event = { ...server.event, ...fields, etag: nextRevision() };
};
const changeElsewhere = (title: string) => changeFieldsElsewhere({ title });
const invited = (...attendees: [email: string, status: Attendee['status']][]) => ({
    attendees: attendees.map(([email, status]) => ({ email, status, role: 'required' as const })),
});
// The list a client reads: a fresh copy each time, as a refetch's JSON is. A truncated series no longer has this
// occurrence.
const eventList = () =>
    server.event.rrule?.includes('UNTIL')
        ? []
        : [
              {
                  ...server.event,
                  dates: [{ startTime: new Date(server.event.startTime), occurrenceDate: server.event.occurrenceDate }],
              },
          ];

const writeEvent = (
    write: string,
    { etag, scope }: { etag: string | undefined } & SeriesScope,
    apply: () => { data: unknown },
) => {
    server.writes.push({ write, etag, ...(scope && { scope }) });
    if (server.failNext?.write === write) {
        const { status } = server.failNext;
        server.failNext = null;
        return refused(status);
    }
    if (etag !== server.event.etag) return refused(412);
    return apply();
};

const calendarApi = () => ({
    'event-range': () => () => ({ get: async () => answered(eventList()) }),
    shared: { get: async () => answered(server.shared) },
    calendars: Object.assign(
        () => ({
            events: Object.assign(
                () => ({
                    get: async () => answered(server.event),
                    put: async ({ etag, scope, occurrence, ...fields }: Partial<CalendarEvent> & SeriesScope) =>
                        writeEvent('update', { etag, scope }, () => {
                            server.event = { ...server.event, ...fields, etag: nextRevision() };
                            return answered(server.event);
                        }),
                    delete: async (_body: unknown, { query }: { query: { etag: string } & SeriesScope }) =>
                        writeEvent('delete', query, () => answered(undefined)),
                    move: {
                        put: async ({
                            targetCalendarId,
                            targetOwnerId,
                            etag,
                            occurrence,
                            ...fields
                        }: Partial<CalendarEvent> &
                            SeriesScope & { targetCalendarId: string; targetOwnerId: string }) =>
                            writeEvent('move', { etag }, () => {
                                server.event = {
                                    ...server.event,
                                    ...fields,
                                    calendarId: targetCalendarId,
                                    etag: nextRevision(),
                                };
                                return answered(server.event);
                            }),
                    },
                }),
                {
                    // A cross-home copy is a resource of its own, which no etag judges.
                    post: async (fields: Partial<CalendarEvent>) =>
                        writeEvent('create', { etag: server.event.etag }, () => {
                            server.created = fields;
                            return answered(server.event);
                        }),
                },
            ),
        }),
        { get: async () => answered([work, personal]) },
    ),
});

const session = { user: { id: USER, email: 'me@test.eigen.is', name: 'Me' } };
const toasts: string[] = [];
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realApi = { ...(await import('@workspace/lib/api')) };
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realContacts = { ...(await import('@workspace/lib/contacts')) };
const realSonner = { ...(await import('sonner')) };
mock.module('@workspace/lib/api', () => ({ ...realApi, calendarApi }));
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session, useIsGuest: () => false }));
mock.module('@workspace/lib/contacts', () => ({
    ...realContacts,
    useContactSuggestions: () => ({ suggestions: [], isLoading: false }),
}));
mock.module('sonner', () => ({
    ...realSonner,
    toast: { ...realSonner.toast, error: (message: string) => toasts.push(message) },
}));
afterAll(() => {
    mock.module('@workspace/lib/api', () => realApi);
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/contacts', () => realContacts);
    mock.module('sonner', () => realSonner);
});

const { useQueryClient } = await import('@tanstack/react-query');
const { act, createElement, useState } = await import('react');
const { invalidateEventList, useEvents } = await import('@workspace/lib/calendar');
const { EventDetail } = await import('../../components/event-detail');
const { eventKey, useEventDetailState } = await import('../../components/hooks/use-event-detail-state');
type EventKey = ReturnType<typeof eventKey>;

// What the view route does around the column, with the URL's pair in state. The hidden button stands for clicking the
// event, and the other for the stream's refetch after a change elsewhere.
function CalendarPage() {
    const queryClient = useQueryClient();
    const { data: events = [] } = useEvents(USER, 1, 2);
    const [open, setOpen] = useState<EventKey>();
    const detail = useEventDetailState({
        events,
        calendars: [work, personal],
        open,
        focus: dentist.startTime,
        onFollow: () => {},
    });
    const first = events[0];
    return createElement(
        'div',
        null,
        first &&
            createElement('button', {
                type: 'button',
                'data-testid': 'event',
                onClick: () => setOpen(eventKey(first)),
            }),
        createElement('button', {
            type: 'button',
            'data-testid': 'refetch',
            onClick: () => invalidateEventList(queryClient, USER),
        }),
        open &&
            detail.event &&
            createElement(EventDetail, {
                ...detail,
                event: detail.event,
                onClose: () => setOpen(undefined),
                onSaved: () => {},
            }),
    );
}

let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => {
    server.event = dentist;
    server.revision = 1;
    server.shared = [];
    server.created = null;
    server.writes = [];
    server.failNext = null;
    toasts.length = 0;
});

const settle = () =>
    act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
    });
const clickTestId = async (id: string) => {
    await act(async () => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.click());
    await settle();
};
const refetch = () => clickTestId('refetch');
// The detail column's heading: the event it shows, or undefined once it closed.
const columnTitle = () => document.querySelector('[data-slot="detail-column"] h2')?.textContent;
const dialogButton = (name: string) => {
    const found = [
        ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button, [data-slot="detail-column"] button'),
    ].find((button) => button.textContent === name || button.getAttribute('aria-label') === name);
    if (!found) throw new Error(`no dialog has a button named ${name}`);
    return found;
};
const click = async (name: string) => {
    await act(async () => dialogButton(name).click());
    await settle();
};
const titleField = () => {
    const field = document.querySelector<HTMLInputElement>('[role="dialog"] input[placeholder="Add title"]');
    if (!field) throw new Error('no dialog has a title field');
    return field;
};
const descriptionField = () => {
    const field = document.querySelector<HTMLTextAreaElement>(
        '[role="dialog"] textarea[placeholder="Add description"]',
    );
    if (!field) throw new Error('no dialog has a description field');
    return field;
};
const startDateField = () => {
    const field = document.querySelector<HTMLInputElement>('[role="dialog"] input[type="date"]');
    if (!field) throw new Error('no dialog has a date field');
    return field;
};
const typeTitle = (value: string) => type(titleField(), value);
const typeDescription = (value: string) => type(descriptionField(), value);
// Radix opens its Select and picks an option on the pointer events, not on click.
const pointAt = (element: Element) =>
    act(async () => {
        element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        element.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
const pickCalendar = async (from: string, to: string) => {
    const trigger = [...document.querySelectorAll('[role="dialog"] button[role="combobox"]')].find(
        (button) => button.textContent === from,
    );
    if (!trigger) throw new Error(`no picker shows ${from}`);
    await pointAt(trigger);
    const option = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === to);
    if (!option) throw new Error(`the picker has no ${to}`);
    await pointAt(option);
    await settle();
};

const pickRecurringAction = async (id: string) => {
    await act(async () => document.querySelector<HTMLElement>(`[role="dialog"] label[for="recurring-${id}"]`)?.click());
};

const STALE_TOAST = 'This event changed elsewhere. Check it and try again.';

async function openPanel() {
    ({ unmount } = await renderInDocument(createElement(CalendarPage)));
    await settle();
    await clickTestId('event');
}
async function openEdit() {
    await openPanel();
    await click('Edit event');
}

test('a delete refused on a stale etag says so, and the same open dialog then deletes what was reloaded', async () => {
    await openPanel();
    await click('Delete event');
    changeElsewhere('Dentist, moved by a colleague');

    await click('Delete');
    expect(server.writes).toEqual([{ write: 'delete', etag: 'v1' }]);
    expect(toasts).toEqual([STALE_TOAST]);
    expect(dialogTitles()).toEqual(['Delete event']);

    await click('Delete');
    expect(server.writes).toEqual([
        { write: 'delete', etag: 'v1' },
        { write: 'delete', etag: 'v2' },
    ]);
    expect(dialogTitles()).toEqual([]);
    expect(columnTitle()).toBeUndefined();
});

test('the column shows and deletes the event as the latest refetch has it', async () => {
    await openPanel();
    changeElsewhere('Dentist, moved by a colleague');
    await refetch();
    expect(columnTitle()).toBe('Dentist, moved by a colleague');

    await click('Delete event');
    await click('Delete');
    expect(server.writes).toEqual([{ write: 'delete', etag: 'v2' }]);
    expect(toasts).toEqual([]);
});

test('a refetch that changes nothing keeps typed edits, and Save sends them', async () => {
    await openEdit();
    await typeTitle('Dentist at noon');
    await refetch();
    expect(titleField().value).toBe('Dentist at noon');

    await click('Save');
    expect(server.writes).toEqual([{ write: 'update', etag: 'v1' }]);
    expect(server.event.title).toBe('Dentist at noon');
    expect(dialogTitles()).toEqual([]);
    expect(columnTitle()).toBe('Dentist at noon');
});

test('a change elsewhere keeps typed edits on screen, but saving them over it is refused', async () => {
    await openEdit();
    await typeTitle('Dentist at noon');
    changeElsewhere('Dentist, moved by a colleague');
    await refetch();
    expect(titleField().value).toBe('Dentist at noon');

    await click('Save');
    expect(server.writes).toEqual([{ write: 'update', etag: 'v1' }]);
    expect(server.event.title).toBe('Dentist, moved by a colleague');
    expect(toasts).toEqual([STALE_TOAST]);
});

test('a refusal keeps what was typed and follows the rest, and the next Save sends the new etag', async () => {
    await openEdit();
    await typeTitle('Dentist at noon');
    changeFieldsElsewhere({ location: 'New practice' });

    await click('Save');
    expect(toasts).toEqual([STALE_TOAST]);
    expect(titleField().value).toBe('Dentist at noon');
    expect(document.querySelector<HTMLInputElement>('[role="dialog"] input[placeholder="Add location"]')?.value).toBe(
        'New practice',
    );

    await click('Save');
    expect(server.writes).toEqual([
        { write: 'update', etag: 'v1' },
        { write: 'update', etag: 'v2' },
    ]);
    expect(server.event.title).toBe('Dentist at noon');
    expect(server.event.location).toBe('New practice');
    expect(dialogTitles()).toEqual([]);
});

test('typing after a refusal answers to what was reloaded, so a change after it is refused again', async () => {
    await openEdit();
    await typeTitle('Dentist at noon');
    changeElsewhere('First change');
    await click('Save');

    await typeTitle('Dentist at one');
    changeElsewhere('Second change');
    await refetch();
    expect(titleField().value).toBe('Dentist at one');

    await click('Save');
    expect(server.writes.map(({ etag }) => etag)).toEqual(['v1', 'v2']);
    expect(server.event.title).toBe('Second change');
    expect(toasts).toEqual([STALE_TOAST, STALE_TOAST]);
});

test('a refusal moves the etag once: a change after it is refused again, with nothing typed since', async () => {
    await openEdit();
    await typeDescription('Bring the x-rays');
    changeFieldsElsewhere({ location: 'New practice' });
    await click('Save');
    expect(toasts).toEqual([STALE_TOAST]);

    changeFieldsElsewhere({ description: "A colleague's note" });
    await refetch();
    expect(descriptionField().value).toBe('Bring the x-rays');

    await click('Save');
    expect(server.writes.map(({ etag }) => etag)).toEqual(['v1', 'v2']);
    expect(server.event.description).toBe("A colleague's note");
    expect(toasts).toEqual([STALE_TOAST, STALE_TOAST]);

    await click('Save');
    expect(server.writes.map(({ etag }) => etag)).toEqual(['v1', 'v2', 'v3']);
    expect(server.event.description).toBe('Bring the x-rays');
    expect(dialogTitles()).toEqual([]);
});

test('a clean form writes nothing, so a change it had not seen stays', async () => {
    await openEdit();
    changeElsewhere('First change');
    await click('Save');
    expect(server.writes).toEqual([]);
    expect(toasts).toEqual([]);
    expect(dialogTitles()).toEqual([]);
    expect(server.event.title).toBe('First change');
});

test('a clean form follows the event, and its Save answers to what it shows', async () => {
    await openEdit();
    changeElsewhere('Dentist, moved by a colleague');
    await refetch();
    expect(titleField().value).toBe('Dentist, moved by a colleague');

    await typeDescription('Bring the x-rays');
    await click('Save');
    expect(server.writes).toEqual([{ write: 'update', etag: 'v2' }]);
    expect(toasts).toEqual([]);
    expect(dialogTitles()).toEqual([]);
});

test("a guest's reply costs a typed description nothing, and the second Save doesn't revert it", async () => {
    server.event = { ...dentist, data: invited(['ada@example.org', 'pending']) };
    await openEdit();
    await typeDescription('Bring the x-rays');
    changeFieldsElsewhere({ data: invited(['ada@example.org', 'accepted']) });

    await click('Save');
    await click('Send');
    expect(toasts).toEqual([STALE_TOAST]);
    expect(dialogTitles()).toEqual(['Edit event']);
    expect(descriptionField().value).toBe('Bring the x-rays');

    await click('Save');
    await click('Send');
    expect(server.writes).toEqual([
        { write: 'update', etag: 'v1' },
        { write: 'update', etag: 'v2' },
    ]);
    expect(server.event.description).toBe('Bring the x-rays');
    expect(server.event.data).toEqual(invited(['ada@example.org', 'accepted']));
    expect(dialogTitles()).toEqual([]);
});

test("a guest's reply on a series reaches its master's list too, and the second Save keeps it", async () => {
    server.event = { ...dentist, rrule: 'FREQ=WEEKLY', data: invited(['ada@example.org', 'pending']) };
    await openEdit();
    await typeDescription('Bring the x-rays');
    await click('Save');
    changeFieldsElsewhere({ data: invited(['ada@example.org', 'accepted']) });
    await pickRecurringAction('all');

    await click('OK');
    await click('Send');
    expect(toasts).toEqual([STALE_TOAST]);
    expect(dialogTitles()).toEqual(['Edit event']);
    expect(descriptionField().value).toBe('Bring the x-rays');

    await click('Save');
    await pickRecurringAction('all');
    await click('OK');
    await click('Send');
    expect(server.writes).toEqual([
        { write: 'update', etag: 'v1', scope: 'all' },
        { write: 'update', etag: 'v2', scope: 'all' },
    ]);
    expect(server.event.description).toBe('Bring the x-rays');
    expect(server.event.data).toEqual(invited(['ada@example.org', 'accepted']));
});

test('a guest list the user edited says who is on it, and each guest answers as the server says', async () => {
    server.event = { ...dentist, data: invited(['ada@example.org', 'pending'], ['bob@example.org', 'pending']) };
    await openEdit();
    await click('Remove bob@example.org');
    changeFieldsElsewhere({ data: invited(['ada@example.org', 'accepted'], ['bob@example.org', 'pending']) });

    await click('Save');
    await click('Send');
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('bob@example.org');

    await click('Save');
    await click('Send');
    expect(server.event.data).toEqual(invited(['ada@example.org', 'accepted']));
});

test('a date, its times and the repeat stay together: one typed holds them all against a change elsewhere', async () => {
    const saveToAll = async () => {
        await click('Save');
        await pickRecurringAction('all');
        await click('OK');
    };
    server.event = { ...dentist, rrule: 'FREQ=WEEKLY' };
    await openEdit();
    await type(startDateField(), '2026-10-20');
    changeFieldsElsewhere({
        title: 'Standup, renamed',
        startTime: new Date(2026, 9, 9, 16, 0),
        endTime: new Date(2026, 9, 9, 17, 0),
        rrule: 'FREQ=DAILY',
    });
    await saveToAll();
    expect(toasts).toEqual([STALE_TOAST]);
    expect(titleField().value).toBe('Standup, renamed');

    await saveToAll();
    expect(server.event.startTime).toEqual(new Date(2026, 9, 20, 14, 0));
    expect(server.event.endTime).toEqual(new Date(2026, 9, 20, 14, 30));
    expect(server.event.rrule).toBe('FREQ=WEEKLY');
    expect(server.event.title).toBe('Standup, renamed');
});

test('a series occurrence follows a refetch: a refused Save goes through on the second try', async () => {
    const saveToAll = async () => {
        await click('Save');
        await pickRecurringAction('all');
        await click('OK');
    };
    server.event = { ...dentist, rrule: 'FREQ=WEEKLY' };
    await openEdit();
    await typeDescription('Bring the x-rays');
    changeElsewhere('Standup, renamed');

    await saveToAll();
    expect(toasts).toEqual([STALE_TOAST]);
    expect(titleField().value).toBe('Standup, renamed');

    await saveToAll();
    expect(server.writes).toEqual([
        { write: 'update', etag: 'v1', scope: 'all' },
        { write: 'update', etag: 'v2', scope: 'all' },
    ]);
    expect(server.event.description).toBe('Bring the x-rays');
    expect(dialogTitles()).toEqual([]);
});

test('a series occurrence follows a refetch: a refused delete goes through on the second try', async () => {
    server.event = { ...dentist, rrule: 'FREQ=WEEKLY' };
    await openPanel();
    await click('Delete event');
    changeElsewhere('Standup, renamed');

    await pickRecurringAction('all');
    await click('OK');
    expect(toasts).toEqual([STALE_TOAST]);
    expect(dialogTitles()).toEqual(['Delete recurring event']);

    await pickRecurringAction('all');
    await click('OK');
    expect(server.writes).toEqual([
        { write: 'delete', etag: 'v1', scope: 'all' },
        { write: 'delete', etag: 'v2', scope: 'all' },
    ]);
    expect(dialogTitles()).toEqual([]);
});

test("a series occurrence's cross-home move over a change the form has seen is refused, and moves nothing", async () => {
    server.shared = [teamCalendar];
    server.event = { ...dentist, rrule: 'FREQ=WEEKLY' };
    await openEdit();
    await typeTitle('Standup at noon');
    await pickCalendar('Work', 'Team');
    changeFieldsElsewhere({ location: 'New practice' });
    await refetch();

    await click('Save');
    await click('Move');
    expect(server.writes).toEqual([{ write: 'move', etag: 'v1' }]);
    expect(server.event.calendarId).toBe('work');
    expect(toasts).toEqual([STALE_TOAST]);
    expect(dialogTitles()).toEqual(['Edit event']);
    expect(titleField().value).toBe('Standup at noon');
});

test('a refusal behind the recurring choice brings back the form, on the current event', async () => {
    const standup = { ...dentist, rrule: 'FREQ=WEEKLY' };
    server.event = standup;
    await openEdit();
    await typeDescription('Bring the x-rays');
    await click('Save');
    expect(dialogTitles()).toEqual(['Edit recurring event']);
    changeElsewhere('Standup, renamed');

    await click('OK');
    expect(server.writes).toEqual([{ write: 'update', etag: 'v1', scope: 'this' }]);
    expect(toasts).toEqual([STALE_TOAST]);
    expect(dialogTitles()).toEqual(['Edit event']);
    expect(titleField().value).toBe('Standup, renamed');
});

test('a cross-home move refused on a change elsewhere keeps what was typed, and the redo moves all of it', async () => {
    server.shared = [teamCalendar];
    server.event = { ...dentist, data: invited(['ada@example.org', 'pending']) };
    await openEdit();
    await typeTitle('Dentist at noon');
    await pickCalendar('Work', 'Team');
    await click('Save');
    expect(dialogTitles()).toEqual(['Move to another calendar owner?']);
    changeFieldsElsewhere({ location: 'New practice' });

    await click('Move');
    expect(server.writes).toEqual([{ write: 'move', etag: 'v1' }]);
    expect(server.event.calendarId).toBe('work');
    expect(toasts).toEqual([STALE_TOAST]);
    expect(dialogTitles()).toEqual(['Edit event']);
    expect(titleField().value).toBe('Dentist at noon');

    await typeDescription('Bring the x-rays');
    await click('Save');
    await click('Move');
    expect(server.writes).toEqual([
        { write: 'move', etag: 'v1' },
        { write: 'move', etag: 'v2' },
    ]);
    expect(server.event).toMatchObject({
        calendarId: 'team',
        title: 'Dentist at noon',
        location: 'New practice',
        description: 'Bring the x-rays',
    });
    expect(dialogTitles()).toEqual([]);
});

test('a cross-home move over a change the form has seen is refused, and the next Save moves it', async () => {
    server.shared = [teamCalendar];
    await openEdit();
    await typeTitle('Dentist at noon');
    await pickCalendar('Work', 'Team');
    changeFieldsElsewhere({ location: 'New practice' });
    await refetch();

    await click('Save');
    expect(server.writes).toEqual([{ write: 'move', etag: 'v1' }]);
    expect(toasts).toEqual([STALE_TOAST]);
    expect(dialogTitles()).toEqual(['Edit event']);
    expect(titleField().value).toBe('Dentist at noon');

    await click('Save');
    expect(server.writes).toEqual([
        { write: 'move', etag: 'v1' },
        { write: 'move', etag: 'v2' },
    ]);
    expect(server.event).toMatchObject({ calendarId: 'team', title: 'Dentist at noon', location: 'New practice' });
    expect(toasts).toEqual([STALE_TOAST]);
    expect(dialogTitles()).toEqual([]);
});

test('a refusal behind the move warning moves nothing and brings back the form', async () => {
    server.shared = [teamCalendar];
    server.event = { ...dentist, data: invited(['ada@example.org', 'pending']) };
    await openEdit();
    await typeTitle('Dentist at noon');
    await pickCalendar('Work', 'Team');
    await click('Save');
    changeFieldsElsewhere({ location: 'New practice' });
    await refetch();

    await click('Move');
    expect(server.writes).toEqual([{ write: 'move', etag: 'v1' }]);
    expect(server.event.calendarId).toBe('work');
    expect(toasts).toEqual([STALE_TOAST]);
    expect(dialogTitles()).toEqual(['Edit event']);
});

test('a move to another of your calendars is one write on the loaded etag', async () => {
    await openEdit();
    await pickCalendar('Work', 'Personal');
    await click('Save');
    expect(server.writes).toEqual([{ write: 'move', etag: 'v1' }]);
    expect(server.event.calendarId).toBe('personal');
    expect(toasts).toEqual([]);
});

test('a retry after a move failed keeps the edits and moves them in one write', async () => {
    server.failNext = { write: 'move', status: 409 };
    await openEdit();
    await typeTitle('Dentist at noon');
    await pickCalendar('Work', 'Personal');
    await click('Save');
    expect(dialogTitles()).toEqual(['Edit event']);
    expect(titleField().value).toBe('Dentist at noon');

    await click('Save');
    expect(server.writes).toEqual([
        { write: 'move', etag: 'v1' },
        { write: 'move', etag: 'v1' },
    ]);
    expect(toasts.filter((toast) => toast === STALE_TOAST)).toEqual([]);
    expect(server.event).toMatchObject({ calendarId: 'personal', title: 'Dentist at noon' });
});

test('a move over a change elsewhere is refused, and nothing moves', async () => {
    await openEdit();
    await pickCalendar('Work', 'Personal');
    changeElsewhere('Dentist, moved by a colleague');
    await refetch();

    await click('Save');
    expect(server.writes).toEqual([{ write: 'move', etag: 'v1' }]);
    expect(server.event.calendarId).toBe('work');
    expect(toasts).toEqual([STALE_TOAST]);
});

test('this and following is one update on the loaded etag, and a failed one retries on it', async () => {
    server.event = { ...dentist, rrule: 'FREQ=WEEKLY' };
    server.failNext = { write: 'update', status: 500 };
    await openEdit();
    await typeDescription('Bring the x-rays');
    await click('Save');
    await pickRecurringAction('this-and-following');
    await click('OK');
    expect(dialogTitles()).toEqual(['Edit recurring event']);

    await pickRecurringAction('this-and-following');
    await click('OK');
    expect(server.writes).toEqual([
        { write: 'update', etag: 'v1', scope: 'this-and-following' },
        { write: 'update', etag: 'v1', scope: 'this-and-following' },
    ]);
    expect(toasts.filter((toast) => toast === STALE_TOAST)).toEqual([]);
    expect(dialogTitles()).toEqual([]);
});

test('this and following with typed edits over a change elsewhere is refused, and nothing is split', async () => {
    server.event = { ...dentist, rrule: 'FREQ=WEEKLY' };
    await openEdit();
    await typeDescription('Bring the x-rays');
    await click('Save');
    changeElsewhere('Standup, renamed');
    await refetch();
    await pickRecurringAction('this-and-following');
    await click('OK');
    expect(server.writes).toEqual([{ write: 'update', etag: 'v1', scope: 'this-and-following' }]);
    expect(server.created).toBeNull();
    expect(server.event.title).toBe('Standup, renamed');
    expect(toasts).toEqual([STALE_TOAST]);
    expect(descriptionField().value).toBe('Bring the x-rays');
});

test('cancelling one occurrence of a series sends the etag of the file it writes into', async () => {
    server.event = { ...dentist, rrule: 'FREQ=WEEKLY' };
    await openPanel();
    await click('Delete event');
    await click('OK');
    expect(server.writes).toEqual([{ write: 'delete', etag: 'v1', scope: 'this' }]);
});

test('reopening Edit event loads the event as it is now, not as the last opening left it', async () => {
    await openEdit();
    await typeTitle('Typed and abandoned');
    await click('Cancel');
    expect(dialogTitles()).toEqual([]);
    changeElsewhere('Dentist, moved by a colleague');
    await refetch();

    await clickTestId('event');
    await click('Edit event');
    expect(titleField().value).toBe('Dentist, moved by a colleague');
    await typeDescription('Bring the x-rays');
    await click('Save');
    expect(server.writes).toEqual([{ write: 'update', etag: 'v2' }]);
});
