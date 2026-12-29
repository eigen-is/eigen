// A user's dialogs belong to that user: one left open while the page moves to another user, such as with the browser's
// back, closes, so its confirm can't act on the user the page shows now. A list that failed to load says so, and never
// that the user a link names is gone.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back. The
// sections load data of their own, so they render as their names.
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => ({ user: { id: 'admin-1' } }) }));
const realAdmin = { ...(await import('@workspace/lib/admin')) };
mock.module('@workspace/lib/admin', () => ({
    ...realAdmin,
    useAllowSso: () => ({ mutateAsync: async () => {}, isPending: false }),
    useRemoveTwoFactor: () => ({ mutateAsync: async () => {}, isPending: false }),
    useResetUserPassword: () => ({ mutateAsync: async () => {}, isPending: false }),
}));
const sections = {
    '../../../components/admin/backup-section': 'BackupSection',
    '../../../components/admin/user-teams-section': 'UserTeamsSection',
};
const realSections = new Map<string, Record<string, unknown>>();
for (const [path, name] of Object.entries(sections)) {
    realSections.set(path, { ...(await import(path)) });
    mock.module(path, () => ({ [name]: () => name }));
}
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/admin', () => realAdmin);
    for (const [path, real] of realSections) mock.module(path, () => real);
});

const { act, createElement } = await import('react');
const router = await import('@tanstack/react-router');
const { AdminUsersPage } = await import('../../../components/admin/users-page');

let unmount = async () => {};
afterEach(() => unmount());

// User ids as the server makes them, since each row asks who its user is by reference.
const account = (id: string, name: string): AdminUserRow => ({
    id: id.padEnd(32, '0'),
    name,
    email: `${id}@test.eigen.is`,
    role: 'member',
    createdAt: new Date('2026-10-01'),
    lastActiveAt: null,
    teams: [],
    promotionNeedsPassword: false,
    twoFactor: 'on',
    sso: 'eligible',
});
const ada = account('ada', 'Ada');
const bob = account('bob', 'Bob');

// The page on Ada, with Bob one entry back.
async function renderPage(users: AdminUserRow[] | null = [ada, bob], error: Error | null = null, guests = false) {
    const root = router.createRootRoute({ component: router.Outlet });
    const page = router.createRoute({
        getParentRoute: () => root,
        path: '/users',
        validateSearch: (search: Record<string, unknown>) => ({
            userId: typeof search.userId === 'string' ? search.userId : undefined,
        }),
        component: function UsersRoute() {
            const { userId } = page.useSearch();
            return createElement(AdminUsersPage, { users: users ?? undefined, error, userId, guests });
        },
    });
    const memory = router.createRouter({
        routeTree: root.addChildren([page]),
        history: router.createMemoryHistory({
            initialEntries: [`/users?userId=${bob.id}`, `/users?userId=${ada.id}`],
        }),
    });
    await memory.load();
    let container: HTMLElement;
    ({ container, unmount } = await renderInDocument(createElement(router.RouterProvider, { router: memory })));
    return { container, memory };
}

const dialog = () => document.querySelector('[role="dialog"]');

const button = (container: HTMLElement, label: string) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent === label);

test.each([
    { what: 'users', guests: false, wrong: 'User not found' },
    { what: 'guests', guests: true, wrong: 'Guest not found' },
])('$what that fail to load say so with the reason, not "$wrong"', async ({ what, guests, wrong }) => {
    const { container } = await renderPage(null, new Error('Server error (500)'), guests);
    expect(container.textContent).toContain(`Could not load ${what}. Server error (500)`);
    expect(container.textContent).not.toContain(wrong);
});

test("a user's dialog closes when the page goes back to another user", async () => {
    // Remove 2FA and Allow SSO sit in the form Edit opens.
    for (const [action, title, inForm] of [
        ['Reset password', 'Reset password for Ada', false],
        ['Remove 2FA', 'Remove 2FA for Ada', true],
        ['Allow SSO', 'Allow SSO for Ada', true],
    ] as const) {
        const { container, memory } = await renderPage();
        if (inForm) await act(async () => button(container, 'Edit')?.click());
        await act(async () => button(container, action)?.click());
        expect(dialog()?.querySelector('h2')?.textContent).toBe(title);
        await act(async () => {
            memory.history.back();
            await memory.load();
        });
        expect(container.textContent).toContain(bob.email);
        expect(dialog()?.querySelector('h2')?.textContent).toBeUndefined();
        await unmount();
    }
});
