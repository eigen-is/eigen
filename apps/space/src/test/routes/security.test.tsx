// Change password and Two-factor authentication both ask for the current password, which a member who signs in only
// by SSO doesn't have. So the nav shows them only once the account's logins say it has a password, and a visit to
// either goes to Integrations only once they say it has none. While they load, or when they fail, each page shows.
// Signed-in devices asks for no password, so every account has it in the nav and keeps its page.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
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
    useSignedInDevices: () => ({ data: [], isError: false }),
    useHasPassword: () => ({ data: hasPassword }),
    useTwoFactorEnabled: () => ({ data: false, isPending: false }),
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

// Opens the page at `url` and answers where the visit ended, which of the two links the nav shows and whether the page
// asks for a password, once it went to Integrations or shows its form.
async function open(url: string): Promise<{ path: string; links: string[]; form: boolean }> {
    const router = createRouter({
        routeTree,
        history: createMemoryHistory({ initialEntries: [url] }),
        context: { auth },
    });
    await router.load();
    const rendered = await renderInDocument(createElement(RouterProvider, { router }));
    unmount = rendered.unmount;
    const form = () => document.querySelector('input[type="password"]') !== null;
    await waitUntil(() => router.state.location.pathname === '/services' || form(), 'the page to settle');
    const links = [...document.querySelectorAll('a')]
        .map((a) => a.textContent ?? '')
        .filter((label) => label === 'Change password' || label === 'Two-factor authentication');
    return { path: router.state.location.pathname, links, form: form() };
}

const BOTH = ['Change password', 'Two-factor authentication'];

test('an account without a password has neither page in the nav, and a visit goes to Integrations', async () => {
    hasPassword = false;
    for (const url of ['/security/password', '/security/2fa']) {
        expect(await open(url)).toEqual({ path: '/services', links: [], form: false });
        await unmount();
    }
});

test('an account with a password keeps both, and each page asks for it', async () => {
    hasPassword = true;
    for (const url of ['/security/password', '/security/2fa']) {
        expect({ url, ...(await open(url)) }).toEqual({ url, path: url, links: BOTH, form: true });
        await unmount();
    }
});

test('while the logins load, or when they fail, the nav shows neither and each page shows its form', async () => {
    hasPassword = undefined;
    for (const url of ['/security/password', '/security/2fa']) {
        expect({ url, ...(await open(url)) }).toEqual({ url, path: url, links: [], form: true });
        await unmount();
    }
});

test('every account has Signed-in devices in the nav, and its page stays', async () => {
    for (const value of [true, false]) {
        hasPassword = value;
        const router = createRouter({
            routeTree,
            history: createMemoryHistory({ initialEntries: ['/security/devices'] }),
            context: { auth },
        });
        await router.load();
        const rendered = await renderInDocument(createElement(RouterProvider, { router }));
        unmount = rendered.unmount;
        const labels = () => [...document.querySelectorAll('a')].map((a) => a.textContent);
        await waitUntil(() => labels().includes('Signed-in devices'), 'the nav to show Signed-in devices');
        expect(router.state.location.pathname).toBe('/security/devices');
        expect(document.body.textContent).toContain('These browsers are signed in to your account.');
        await unmount();
    }
});
