// The users list sorts by name until a header is clicked: a text column then sorts A to Z, a size or date
// column largest or newest first, and a second click flips it. A search matches a name or an email. An
// account outside the organization says so, and an empty list says whether the search or the server
// left it empty, naming guests on the guests page. The arrow keys open the next row as the list shows them, and the
// menu key opens a member's menu. Only a member of the organization joins the selection. A member who
// signs in with SSO has a badge beside the role, and a deactivated account's name is struck through, on both pages. The
// toolbar offers Allow SSO for everyone only while a member may be allowed, and it asks first, naming how many and
// what to do with an account that may not be its member's, then allows exactly those. The 2FA column shows a check for on, a dash for off and SSO for
// an account without a password, while a screen reader, which reads the whole row as one button, hears it in words. Its
// tooltip says it covers password sign-in, it sorts those without 2FA first, and the guests page leaves it out.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import type { HomeSizeResponse } from '@workspace/lib/types/settings';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { menuRows } from '@workspace/ui/test/menu-rows';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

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

const { act, createElement } = await import('react');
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
    total: { used: bytes, max: 0 },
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

const press = (container: HTMLElement, key: string) =>
    act(async () => {
        container
            .querySelector('[tabindex="0"]')
            ?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        // The menu waits for the next frame.
        await new Promise((resolve) => requestAnimationFrame(resolve));
    });

test('the arrow keys open the rows in the order the list shows them', async () => {
    const opened: string[] = [];
    const table = await renderTable({ onRowClick: (id) => opened.push(id) });
    await sortBy(table, 'Disk');
    await press(table, 'ArrowDown');
    await press(table, 'ArrowDown');
    expect(opened).toEqual([U2, U3]);
    const cursor = [...table.querySelectorAll('.eigen-list-item-cursor .truncate.font-medium')];
    expect(cursor.map((cell) => cell.textContent)).toEqual(['Linus']);
});

test('the menu key opens the menu of a member, and none for an account outside the organization', async () => {
    const outside = await renderTable({ activeUserId: U3 });
    await press(outside, 'ContextMenu');
    expect(document.querySelector('[role="menu"]')).toBeNull();
    await unmount();
    await press(await renderTable({ activeUserId: U2 }), 'ContextMenu');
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

// The badges in each row's name cell, the first, which every page and width shows.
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
