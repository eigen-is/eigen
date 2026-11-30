// Shared calendar settings keeps the dialog contract, opening on its color, the one thing it edits. It names the
// calendar and the access the user has. Save keeps the user's own color, or none
// when it is the owner's, and closes, and a save the server refuses stays open with no unhandled rejection. Remove
// asks first, on top of the open dialog. A team's calendar can't be removed and lists no people.
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { teamOwnerId } from '@workspace/lib/types';
import type { SharedCalendar } from '@workspace/lib/types/calendar';
import type { Person } from '@workspace/lib/types/public';
import { expectFormContract } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { testRef } from '@workspace/ui/test/reference';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const created = new Date('2026-10-01T00:00:00Z');
const shared = (p: Partial<SharedCalendar>): SharedCalendar => ({
    id: 'sc1',
    ownerUserId: 'u2',
    calendarId: 'team-cal',
    calendarName: 'Team',
    calendarColor: '#22c55e',
    permission: 'read',
    color: null,
    visible: true,
    createdAt: created,
    updatedAt: created,
    ...p,
});
const session = { user: { id: 'u1', email: 'me@test.eigen.is', name: 'Me' } };
const updateShared = { mutateAsync: mock(async (_input: unknown) => {}), isPending: false };
const deleteShared = { mutateAsync: mock(async (_id: string) => {}), isPending: false };
// The shares the owner stored, each naming a member by id, a former member's included.
const ADA = testRef('Ada'.padEnd(32, '0'));
const OLD_ANNA = testRef('oldanna'.padEnd(32, '0'));
const access = {
    data: {
        shares: [
            { targetId: ADA, permission: 'write' },
            { targetId: OLD_ANNA, permission: 'read' },
        ],
    },
};
const LOOKUP: Record<string, Person> = {
    [ADA]: { kind: 'member', name: 'Ada Lovelace', email: 'ada@test.eigen.is', avatar: `p/avatar/${ADA}` },
    [OLD_ANNA]: { kind: 'former', name: 'Anna Jansen' },
};
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realCalendar = { ...(await import('@workspace/lib/calendar')) };
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session }));
mock.module('@workspace/lib/calendar', () => ({
    ...realCalendar,
    useUpdateSharedCalendar: () => updateShared,
    useDeleteSharedCalendar: () => deleteShared,
    useCalendarAccess: () => access,
}));
// The owner's row, which names them by id, shows the id without looking up who they are.
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    useResolvedUser: ({ email, userId }: { email?: string; userId?: string }) => ({
        displayName: email ?? userId ?? '',
        resolvedEmail: email,
        avatarSrc: undefined,
        isLoading: false,
    }),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/calendar', () => realCalendar);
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
const { SharedCalendarConfigDialog } = await import('../../components/shared-calendar-config-dialog');

const onOpenChange = mock((_open: boolean) => {});
let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => {
    for (const mutation of [updateShared, deleteShared]) {
        mutation.mutateAsync.mockReset();
        mutation.mutateAsync.mockImplementation(async () => {});
    }
    onOpenChange.mockClear();
    unhandled.length = 0;
    // Who the signed-in lookup says each share names.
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

// The dialog under a parent that owns `open`, as the sidebar does.
function Harness({ item }: { item: SharedCalendar }) {
    const [open, setOpen] = useState(true);
    return createElement(SharedCalendarConfigDialog, {
        open,
        onOpenChange: (next: boolean) => {
            onOpenChange(next);
            setOpen(next);
        },
        sharedCalendar: item,
    });
}

async function open(item: SharedCalendar) {
    ({ unmount } = await renderInDocument(createElement(Harness, { item })));
}

const dialogs = () => [...document.querySelectorAll('[role="dialog"]')];
const dialogTitled = (title: string) => dialogs().find((d) => d.querySelector('h2')?.textContent === title);
const settings = () => dialogTitled('Shared calendar settings');
const button = (dialog: Element | undefined, label: string) =>
    [...(dialog?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
        (b) => (b.textContent || b.getAttribute('aria-label')) === label,
    );
const click = (target: HTMLButtonElement | undefined) =>
    act(async () => {
        if (!target) throw new Error('nothing to click');
        target.click();
    });
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

// Opens the swatch and picks a color the calendar doesn't have. The popover gives the focus back to the swatch a tick
// after it closes.
const pickOtherColor = async () => {
    await click(button(settings(), 'Color'));
    const unpicked = [
        ...document.querySelectorAll<HTMLButtonElement>('[data-slot="popover-content"] button[title]'),
    ].find((swatch) => !swatch.querySelector('svg'));
    await click(unpicked);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
};

test('Shared calendar settings keeps the dialog contract', async () => {
    await expectFormContract({
        kind: 'dialog',
        render: () => createElement(Harness, { item: shared({}) }),
        submitLabel: 'Save',
        firstField: 'Color',
        onSubmit: updateShared.mutateAsync,
        makeChanged: pickOtherColor,
    });
});

test('it names the calendar and the access in the share words, and lists the owner and the people with access, a former member as deleted', async () => {
    await open(shared({}));
    expect(settings()?.querySelector('[data-slot="dialog-description"]')?.textContent).toBe('Team — Can view');
    expect(settings()?.textContent).toContain('People with access');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(settings()?.textContent).toContain('Ada Lovelace');
    expect(settings()?.textContent).toContain('Can edit');
    expect(settings()?.textContent).toContain('Anna Jansen (deleted)');
});

test('free/busy access reads as the share editor says it', async () => {
    await open(shared({ permission: 'free-busy' }));
    expect(settings()?.querySelector('[data-slot="dialog-description"]')?.textContent).toBe('Team — Free/busy');
});

test("Save with the owner's color stores none, and the dialog closes", async () => {
    await open(shared({}));
    await click(button(settings(), 'Save'));
    await settle();
    expect(updateShared.mutateAsync.mock.calls).toEqual([[{ id: 'sc1', color: null }]]);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test("Save keeps the user's own color", async () => {
    await open(shared({ color: '#f97316' }));
    await click(button(settings(), 'Save'));
    await settle();
    expect(updateShared.mutateAsync.mock.calls).toEqual([[{ id: 'sc1', color: '#f97316' }]]);
});

test('a save the server refuses keeps the dialog open, with no unhandled rejection', async () => {
    updateShared.mutateAsync.mockImplementation(async () => {
        throw toasted('offline');
    });
    await open(shared({}));
    await click(button(settings(), 'Save'));
    await settle();
    expect(updateShared.mutateAsync).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(unhandled).toEqual([]);
});

test('Remove asks on top of the open dialog, and a yes removes it and closes', async () => {
    await open(shared({}));
    await click(button(settings(), 'Remove calendar'));
    expect(dialogTitled('Remove shared calendar')?.querySelector('p')?.innerHTML).toBe(
        'Remove <strong>Team</strong> from your view? You can be re-added by the owner.',
    );
    expect(button(dialogTitled('Remove shared calendar'), 'Remove')?.getAttribute('data-variant')).toBe('destructive');
    expect(settings()).toBeDefined();
    await click(button(dialogTitled('Remove shared calendar'), 'Cancel'));
    expect(settings()).toBeDefined();

    await click(button(settings(), 'Remove calendar'));
    await click(button(dialogTitled('Remove shared calendar'), 'Remove'));
    await settle();
    expect(deleteShared.mutateAsync.mock.calls).toEqual([['sc1']]);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
    expect(dialogs()).toEqual([]);
});

test("a team's calendar can't be removed and lists no people", async () => {
    await open(shared({ ownerUserId: teamOwnerId('0123456789abcdef0123456789abcdef') }));
    expect(button(settings(), 'Remove calendar')).toBeUndefined();
    expect(settings()?.textContent).not.toContain('People with access');
});
