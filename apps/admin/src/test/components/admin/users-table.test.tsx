// The users and guests lists of Admin, with their toolbar: how they sort, search and select, what a row says of an
// account, such as its role, its SSO and its 2FA, and whom Allow SSO for everyone allows.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import type { HomeSizeResponse } from '@workspace/lib/types/settings';
import { contextMenuEvent } from '@workspace/ui/test/context-menu-event';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { menuRows } from '@workspace/ui/test/menu-rows';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import { pressListKey } from '../../press-list-key';

installHappyDom();

const allowSso = mock(async (_userIds: readonly string[]) => {});
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAdmin = { ...(await import('@workspace/lib/admin')) };
mock.module('@workspace/lib/admin', () => ({
    ...realAdmin,
    useAllowSso: () => ({ mutateAsync: allowSso, isPending: false }),
}));
afterAll(() => {
    mock.module('@workspace/lib/admin', () => realAdmin);
});

const { act, createElement, useState } = await import('react');
const { AuthProvider } = await import('@workspace/lib/auth');
const { AdminUsersTable, AdminUsersToolbar } = await import('../../../components/admin/users-table');

const user = (p: Partial<AdminUserRow> & { id: string; name: string; email: string }): AdminUserRow => ({
    promotionNeedsPassword: false,
    twoFactor: 'off',
    role: 'member',
    createdAt: new Date('2026-10-01'),
    lastActiveAt: null,
    teams: [],
    ...p,
});
// User ids as the server makes them, since each row asks who its user is by reference.
const U1 = 'u1'.padEnd(32, '0');
const U2 = 'u2'.padEnd(32, '0');
const U3 = 'u3'.padEnd(32, '0');
const ada = user({ id: U1, name: 'Ada Lovelace', email: 'lovelace@test.eigen.is', role: 'owner' });
const grace = user({ id: U2, name: 'Grace Hopper', email: 'hopper@test.eigen.is' });
const linus = user({ id: U3, name: 'Linus', email: 'torvalds@test.eigen.is', role: null });
const used = (bytes: number): HomeSizeResponse => ({
    homeData: { used: 0, max: 0 },
    drive: { default: { used: bytes, max: 0 } },
    total: { used: bytes },
});
const usage = { [U1]: used(10), [U2]: used(3000), [U3]: used(500) };

let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => allowSso.mockClear());

async function renderTable(
    props: {
        users?: AdminUserRow[];
        searchQuery?: string;
        guests?: boolean;
        activeUserId?: string;
        onRowClick?: (id: string) => void;
    } = {},
) {
    let container: HTMLElement;
    ({ container, unmount } = await renderInDocument(
        createElement(
            AuthProvider,
            null,
            createElement(AdminUsersTable, {
                users: props.users ?? [grace, linus, ada],
                usage,
                searchQuery: props.searchQuery ?? '',
                activeUserId: props.activeUserId,
                onRowClick: props.onRowClick ?? (() => {}),
                guests: props.guests,
            }),
        ),
    ));
    return container;
}

// Each row's name, in the order the list shows them.
const names = (container: HTMLElement) =>
    [...container.querySelectorAll('button.eigen-list-item .truncate.font-medium')].map((cell) => cell.textContent);
const sortBy = (container: HTMLElement, label: string) =>
    act(async () => {
        [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)?.click();
    });

test('the list sorts by name until a header is clicked', async () => {
    const table = await renderTable();
    expect(names(table)).toEqual(['Ada Lovelace', 'Grace Hopper', 'Linus']);
});

test('Disk sorts the largest home first, and a second click the smallest', async () => {
    const table = await renderTable();
    await sortBy(table, 'Disk');
    expect(names(table)).toEqual(['Grace Hopper', 'Linus', 'Ada Lovelace']);
    await sortBy(table, 'Disk');
    expect(names(table)).toEqual(['Ada Lovelace', 'Linus', 'Grace Hopper']);
});

test('Email sorts A to Z by address, not by name', async () => {
    const table = await renderTable();
    await sortBy(table, 'Email');
    expect(names(table)).toEqual(['Grace Hopper', 'Ada Lovelace', 'Linus']);
    await sortBy(table, 'Email');
    expect(names(table)).toEqual(['Linus', 'Ada Lovelace', 'Grace Hopper']);
});

test('a search matches a name or an email, in any case', async () => {
    expect(names(await renderTable({ searchQuery: 'GRACE' }))).toEqual(['Grace Hopper']);
    await unmount();
    expect(names(await renderTable({ searchQuery: 'torvalds' }))).toEqual(['Linus']);
});

test('a search ignores accents', async () => {
    const zoe = user({ id: U1, name: 'Zoë', email: 'z@test.eigen.is' });
    expect(names(await renderTable({ users: [zoe, grace], searchQuery: 'zoe' }))).toEqual(['Zoë']);
});

test('an account outside the organization says so where its role would be', async () => {
    const table = await renderTable({ users: [linus] });
    expect(table.textContent).toContain('No organization');
});

test('a role reads as it does in the details of the user', async () => {
    const table = await renderTable({ users: [ada, { ...grace, role: 'admin' }, { ...linus, role: 'member' }] });
    const roles = [...table.querySelectorAll('[data-slot="badge"]')].map((badge) => badge.textContent);
    expect(roles).toEqual(['Owner', 'Admin', 'Member']);
});

test('a Cmd-click selects a member but not an account outside the organization', async () => {
    const table = await renderTable();
    const rows = [...table.querySelectorAll('button.eigen-list-item')];
    for (const row of rows) {
        await act(async () => row.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })));
    }
    const selected = [...table.querySelectorAll('button.eigen-list-item-selected .truncate.font-medium')];
    expect(selected.map((cell) => cell.textContent)).toEqual(['Ada Lovelace', 'Grace Hopper']);
});

test('the arrow keys open the rows in the order the list shows them', async () => {
    const opened: string[] = [];
    const table = await renderTable({ onRowClick: (id) => opened.push(id) });
    await sortBy(table, 'Disk');
    await pressListKey(table, 'ArrowDown');
    await pressListKey(table, 'ArrowDown');
    expect(opened).toEqual([U2, U3]);
    const cursor = [...table.querySelectorAll('.eigen-list-item-cursor .truncate.font-medium')];
    expect(cursor.map((cell) => cell.textContent)).toEqual(['Linus']);
});

const selectedNames = (container: HTMLElement) =>
    [...container.querySelectorAll('.eigen-list-item-selected .truncate.font-medium')].map((cell) => cell.textContent);

test('after a right-click, the arrows go on from that user', async () => {
    const opened: string[] = [];
    const table = await renderTable({
        users: [ada, grace, { ...linus, role: 'member' }],
        activeUserId: U1,
        onRowClick: (id) => opened.push(id),
    });
    await act(async () => {
        table.querySelectorAll('button.eigen-list-item')[1].dispatchEvent(contextMenuEvent('right-click'));
    });
    await pressListKey(table, 'ArrowDown');
    expect(opened).toEqual([U3]);
});

test('Shift and the arrows select across an account outside the organization, which stays out', async () => {
    const zed = user({ id: 'u4'.padEnd(32, '0'), name: 'Zed', email: 'zed@test.eigen.is' });
    const table = await renderTable({ users: [grace, linus, zed] });
    await pressListKey(table, 'ArrowDown');
    await pressListKey(table, 'ArrowDown', { shiftKey: true });
    expect(selectedNames(table)).toEqual(['Grace Hopper']);
    await pressListKey(table, 'ArrowDown', { shiftKey: true });
    expect(selectedNames(table)).toEqual(['Grace Hopper', 'Zed']);
});

test('a click on an account outside the organization moves the cursor there', async () => {
    const opened: string[] = [];
    const table = await renderTable({ onRowClick: (id) => opened.push(id) });
    await pressListKey(table, 'ArrowDown');
    await act(async () => table.querySelectorAll<HTMLElement>('button.eigen-list-item')[2].click());
    await pressListKey(table, 'ArrowUp');
    expect(opened).toEqual([U1, U3, U2]);
});

test('a Cmd-click on an account outside the organization opens nothing and leaves the cursor', async () => {
    const opened: string[] = [];
    const table = await renderTable({ onRowClick: (id) => opened.push(id) });
    const rows = table.querySelectorAll('button.eigen-list-item');
    for (const row of [rows[0], rows[2]]) {
        await act(async () => row.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })));
    }
    await pressListKey(table, 'Enter');
    expect(opened).toEqual([U1]);
});

test('Enter and Space on the row Cmd-clicked off open the user still selected, and a column header keeps them', async () => {
    const opened: string[] = [];
    const table = await renderTable({ onRowClick: (id) => opened.push(id) });
    const [adaRow, graceRow] = table.querySelectorAll('button.eigen-list-item');
    for (const row of [adaRow, graceRow, graceRow]) {
        await act(async () => row.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })));
    }
    // Returns whether the list took the key, so the browser doesn't click the button that has the focus.
    const taken = async (target: Element | null | undefined, key: string) => {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
        await act(async () => void target?.dispatchEvent(event));
        return event.defaultPrevented;
    };
    expect([await taken(graceRow, 'Enter'), await taken(graceRow, ' ')]).toEqual([true, true]);
    expect(opened).toEqual([U1, U1]);
    const header = [...table.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Email');
    expect([await taken(header, 'Enter'), await taken(header, ' ')]).toEqual([false, false]);
    expect(opened).toEqual([U1, U1]);
});

test('an account a link opens takes the cursor from the members selected before it', async () => {
    const opened: string[] = [];
    let openAccount = (_id: string) => {};
    function Page() {
        const [activeUserId, setActiveUserId] = useState<string>();
        openAccount = setActiveUserId;
        return createElement(AdminUsersTable, {
            users: [ada, grace, linus],
            usage,
            searchQuery: '',
            activeUserId,
            onRowClick: (id) => opened.push(id),
        });
    }
    const rendered = await renderInDocument(createElement(AuthProvider, null, createElement(Page)));
    unmount = rendered.unmount;
    const table = rendered.container;
    await act(async () =>
        table
            .querySelectorAll('button.eigen-list-item')[0]
            .dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })),
    );
    for (const [id, selected] of [
        [U2, ['Grace Hopper']],
        [U3, []],
    ] as const) {
        await act(async () => openAccount(id));
        expect(selectedNames(table)).toEqual([...selected]);
        await pressListKey(table, 'Enter');
        expect(opened.at(-1)).toBe(id);
    }
});

test('the menu key opens the menu of a member, and none for an account outside the organization', async () => {
    const outside = await renderTable({ activeUserId: U3 });
    await pressListKey(outside, 'ContextMenu');
    expect(document.querySelector('[role="menu"]')).toBeNull();
    await unmount();
    await pressListKey(await renderTable({ activeUserId: U2 }), 'ContextMenu');
    expect(menuRows()).toEqual(['Add to team…']);
});

test('an empty list says whether the search or the server left it empty', async () => {
    expect((await renderTable({ searchQuery: 'nobody' })).textContent).toContain('No users match your search.');
    await unmount();
    expect((await renderTable({ users: [] })).textContent).toContain('No users found');
    await unmount();
    expect((await renderTable({ users: [], guests: true })).textContent).toContain('No guest users');
    await unmount();
    expect((await renderTable({ searchQuery: 'nobody', guests: true })).textContent).toContain(
        'No guests match your search.',
    );
});

test('only a member who signs in with SSO has a badge beside the role', async () => {
    const table = await renderTable({
        users: [
            { ...grace, sso: 'linked' },
            { ...ada, role: 'member', sso: 'allowed' },
            { ...linus, role: 'member', sso: 'eligible' },
        ],
    });
    const roleCells = [...table.querySelectorAll('button.eigen-list-item')].map((row) =>
        [...row.querySelectorAll('[data-slot="badge"]')].map((badge) => badge.textContent),
    );
    expect(roleCells).toEqual([['Member'], ['Member', 'SSO'], ['Member']]);
});

// Each row's name as the eye sees it, struck through or not, and what a screen reader hears beside it.
const nameStates = (container: HTMLElement) =>
    [...container.querySelectorAll('button.eigen-list-item')].map((row) => ({
        struck: !!row.querySelector('.truncate.font-medium.line-through'),
        spoken: row.children[0]?.querySelector('.sr-only')?.textContent ?? null,
    }));

test("a deactivated account's name is struck through, and a screen reader hears Deactivated", async () => {
    const table = await renderTable({
        users: [{ ...grace, sso: 'linked', deactivatedAt: new Date('2026-11-20') }, ada],
    });
    expect(nameStates(table)).toEqual([
        { struck: false, spoken: null },
        { struck: true, spoken: 'Deactivated' },
    ]);
    expect(names(table)).toEqual(['Ada Lovelace', 'Grace Hopper']);
});

test('the guests page strikes a deactivated guest through too', async () => {
    const table = await renderTable({
        users: [{ ...linus, deactivatedAt: new Date('2026-11-20') }],
        guests: true,
    });
    expect(nameStates(table)).toEqual([{ struck: true, spoken: 'Deactivated' }]);
});

// Each row's 2FA cell, the third, as the eye sees it (a check, or its text) and as a screen reader hears it.
const twoFactorCells = (container: HTMLElement) =>
    [...container.querySelectorAll('button.eigen-list-item')].map((row) => {
        const shown = row.children[2]?.querySelector('[aria-hidden="true"]');
        return shown?.tagName.toLowerCase() === 'svg' ? 'check' : shown?.textContent;
    });
const twoFactorSpoken = (container: HTMLElement) =>
    [...container.querySelectorAll('button.eigen-list-item')].map(
        (row) => row.children[2]?.querySelector('.sr-only')?.textContent,
    );
const twoFactorHeader = (container: HTMLElement) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === '2FA');
const withTwoFactor = [grace, { ...ada, twoFactor: 'on' as const }, { ...linus, twoFactor: 'sso' as const }];

test('2FA shows a check for on, a dash for off, and SSO for an account without a password', async () => {
    const table = await renderTable({ users: withTwoFactor });
    expect(twoFactorCells(table)).toEqual(['check', '—', 'SSO']);
});

test('a screen reader hears the 2FA cell in words', async () => {
    const table = await renderTable({ users: withTwoFactor });
    expect(twoFactorSpoken(table)).toEqual(['2FA on', '2FA off', '2FA through SSO']);
});

test('the 2FA header says it covers password sign-in', async () => {
    const table = await renderTable({ users: withTwoFactor });
    // The tooltip opens a task after the pointer moves onto its header.
    await act(async () => {
        twoFactorHeader(table)?.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }));
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('2FA for password sign-in');
});

test('2FA sorts everyone without it first, and a second click those with it', async () => {
    const table = await renderTable({ users: withTwoFactor });
    await sortBy(table, '2FA');
    expect(names(table)).toEqual(['Grace Hopper', 'Linus', 'Ada Lovelace']);
    await sortBy(table, '2FA');
    expect(names(table)).toEqual(['Ada Lovelace', 'Linus', 'Grace Hopper']);
});

test('the guests page has no 2FA column', async () => {
    const table = await renderTable({ users: [linus], guests: true });
    expect(twoFactorHeader(table)?.classList.contains('hidden')).toBe(true);
    expect([...(twoFactorHeader(table)?.classList ?? [])].some((name) => name.endsWith(':flex'))).toBe(false);
});

async function renderToolbar(users: AdminUserRow[]) {
    let container: HTMLElement;
    ({ container, unmount } = await renderInDocument(
        createElement(AdminUsersToolbar, { searchQuery: '', onSearchChange: () => {}, users }),
    ));
    return container;
}
const allowButton = (scope: ParentNode) => scope.querySelector('button[aria-label="Allow SSO for everyone"]');

test('Allow SSO for everyone shows only while a member may be allowed', async () => {
    expect(allowButton(await renderToolbar([grace, { ...ada, sso: 'linked' }]))).toBeNull();
});

test('Allow SSO for everyone asks first, naming how many and what to check, and allows exactly those members', async () => {
    const toolbar = await renderToolbar([
        { ...grace, sso: 'eligible' },
        { ...ada, role: 'member', sso: 'allowed' },
        { ...linus, sso: 'eligible' },
    ]);
    await act(async () => allowButton(toolbar)?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(allowSso).not.toHaveBeenCalled();
    const question = document.querySelector('[role="dialog"]');
    expect(question?.querySelector('h2')?.textContent).toBe('Allow SSO for everyone');
    expect(question?.textContent).toContain('2 members');
    expect(question?.textContent).toContain('reset it first');
    await act(async () =>
        [...(question?.querySelectorAll('button') ?? [])].find((b) => b.textContent === 'Allow')?.click(),
    );
    expect(allowSso.mock.calls).toEqual([[[U2, U3]]]);
});
