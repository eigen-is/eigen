// A confirm with the company account comes back to the Integrations page, with the code of its failure when it failed.
// The App passwords card shows that code's fixed words, and the code leaves the URL, so a reload doesn't show it again.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const session = { user: { id: 'u1'.padEnd(32, '0'), email: 'me@test.eigen.is', name: 'Me' } };
const none = { data: undefined };
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realDrive = { ...(await import('@workspace/lib/drive')) };
const realCalendar = { ...(await import('@workspace/lib/calendar')) };
const realHome = { ...(await import('@workspace/lib/home')) };
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => session,
    useAppPasswords: () => none,
}));
mock.module('@workspace/lib/drive', () => ({ ...realDrive, useMounts: () => none }));
mock.module('@workspace/lib/calendar', () => ({ ...realCalendar, useCalendars: () => none }));
mock.module('@workspace/lib/home', () => ({ ...realHome, useMyTeams: () => none }));
mock.module('@workspace/lib/public', () => ({ ...realPublic, useMailEnabled: () => false }));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/drive', () => realDrive);
    mock.module('@workspace/lib/calendar', () => realCalendar);
    mock.module('@workspace/lib/home', () => realHome);
    mock.module('@workspace/lib/public', () => realPublic);
});

const { createElement } = await import('react');
const { createMemoryHistory, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { routeTree } = await import('../../routeTree.gen');

const auth = {
    isAuthenticated: true,
    isLoading: false,
    user: { ...session.user, emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
    login: async () => ({ success: true }),
    logout: async () => {},
};

let unmount = async () => {};
afterEach(() => unmount());

test("a failed confirm's code shows in the App passwords card, in fixed words, and leaves the URL", async () => {
    const router = createRouter({
        routeTree,
        history: createMemoryHistory({ initialEntries: ['/services?error=access_denied'] }),
        context: { auth },
    });
    await router.load();
    const rendered = await renderInDocument(createElement(RouterProvider, { router }));
    unmount = rendered.unmount;

    expect(rendered.container.textContent).toContain('Sign-in was cancelled.');
    expect(rendered.container.textContent).toContain('Confirm with your company account');
    expect(router.state.location.searchStr).toBe('');
});
