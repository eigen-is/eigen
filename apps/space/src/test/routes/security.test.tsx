// Change password and Two-factor authentication both ask for the current password, which a member who signs in only
// by SSO doesn't have. So for such an account the nav leaves them out and a visit to either goes to Integrations.
// While the account's logins are still loading, nothing is hidden.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

// A desktop window, where the nav shows its labels beside the icons.
installHappyDom().happyDOM.setViewport({ width: 1440, height: 900 });

const session = { user: { id: 'u1'.padEnd(32, '0'), email: 'me@test.eigen.is', name: 'Me' } };
const none = { data: undefined };
let hasPassword: boolean | undefined;
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realDrive = { ...(await import('@workspace/lib/drive')) };
const realCalendar = { ...(await import('@workspace/lib/calendar')) };
const realHome = { ...(await import('@workspace/lib/home')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => session,
    useAppPasswords: () => none,
    useHasPassword: () => ({ data: hasPassword }),
}));
mock.module('@workspace/lib/drive', () => ({ ...realDrive, useMounts: () => none }));
mock.module('@workspace/lib/calendar', () => ({ ...realCalendar, useCalendars: () => none }));
mock.module('@workspace/lib/home', () => ({ ...realHome, useMyTeams: () => none }));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/drive', () => realDrive);
    mock.module('@workspace/lib/calendar', () => realCalendar);
    mock.module('@workspace/lib/home', () => realHome);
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

// Opens the page at `url` and answers where the visit ended and which of the two links the nav shows.
async function open(url: string): Promise<{ path: string; links: string[] }> {
    const router = createRouter({
        routeTree,
        history: createMemoryHistory({ initialEntries: [url] }),
        context: { auth },
    });
    await router.load();
    const rendered = await renderInDocument(createElement(RouterProvider, { router }));
    unmount = rendered.unmount;
    const links = [...document.querySelectorAll('a')]
        .map((a) => a.textContent ?? '')
        .filter((label) => label === 'Change password' || label === 'Two-factor authentication');
    return { path: router.state.location.pathname, links };
}

const BOTH = ['Change password', 'Two-factor authentication'];

test('an account without a password has neither page in the nav, and a visit goes to Integrations', async () => {
    hasPassword = false;
    for (const url of ['/security/password', '/security/2fa']) {
        expect(await open(url)).toEqual({ path: '/services', links: [] });
        await unmount();
    }
});

test('an account with a password, or one whose logins are still loading, keeps both', async () => {
    for (const known of [true, undefined]) {
        hasPassword = known;
        for (const url of ['/security/password', '/security/2fa']) {
            expect({ known, ...(await open(url)) }).toEqual({ known, path: url, links: BOTH });
            await unmount();
        }
    }
});
