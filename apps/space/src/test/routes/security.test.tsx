// Change password and Two-factor authentication both ask for the current password, which a member who signs in only
// by SSO doesn't have. So the nav shows them only once the account's logins say it has a password, and a visit to
// either goes to Integrations only once they say it has none. While they load, or when they fail, each page shows.
// Signed-in browsers asks for no password, so every account has it and keeps its page, but the nav's security section
// waits for the logins too, so nothing shifts as they land. A demo server refuses the list, so its nav leaves it out.
// The nav ends with Drive's storage bar.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { present } from '@workspace/lib/test/present';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { HomeSizeResponse } from '@workspace/lib/types/settings';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

// A desktop window, where the nav shows its labels beside the icons.
installHappyDom().happyDOM.setViewport({ width: 1440, height: 900 });

const session = { user: { id: 'u1'.padEnd(32, '0'), email: 'me@test.eigen.is', name: 'Me' } };
const none = { data: undefined };
let hasPassword: boolean | undefined;
let demoMode = false;
// Drive is nearly full and home data nearly empty.
const MB = 1024 * 1024;
const homeSize: { data: HomeSizeResponse; isLoading: boolean } = {
    data: {
        homeData: { used: 10 * MB, max: 100 * MB },
        drive: { default: { used: 450 * MB, max: 500 * MB } },
        total: { used: 460 * MB },
    },
    isLoading: false,
};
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
    useSignedInBrowsers: () => ({ data: [], isError: false }),
    useHasPassword: () => ({ data: hasPassword }),
    useTwoFactorEnabled: () => ({ data: false, isPending: false }),
}));
mock.module('@workspace/lib/drive', () => ({ ...realDrive, useMounts: () => none }));
mock.module('@workspace/lib/calendar', () => ({ ...realCalendar, useCalendars: () => none }));
mock.module('@workspace/lib/home', () => ({ ...realHome, useMyTeams: () => none, useHomeSize: () => homeSize }));
mock.module('@workspace/lib/public', () => ({ ...realPublic, useDemoMode: () => demoMode }));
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
afterEach(async () => {
    demoMode = false;
    await unmount();
});

// Opens the page at `url` and answers where the visit ended, which of the security links the nav shows and whether
// the page asks for a password, once it went to Integrations or shows its form.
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
        .filter((label) => SECURITY.includes(label));
    return { path: router.state.location.pathname, links, form: form() };
}

const SECURITY = ['Change password', 'Two-factor authentication', 'Signed-in browsers'];

test('an account without a password has neither page in the nav, and a visit goes to Integrations', async () => {
    hasPassword = false;
    for (const url of ['/security/password', '/security/2fa']) {
        expect(await open(url)).toEqual({ path: '/services', links: ['Signed-in browsers'], form: false });
        await unmount();
    }
});

test('an account with a password keeps both, and each page asks for it', async () => {
    hasPassword = true;
    for (const url of ['/security/password', '/security/2fa']) {
        expect({ url, ...(await open(url)) }).toEqual({ url, path: url, links: SECURITY, form: true });
        await unmount();
    }
});

test('while the logins load, or when they fail, the nav shows no security link and each page shows its form', async () => {
    hasPassword = undefined;
    for (const url of ['/security/password', '/security/2fa']) {
        expect({ url, ...(await open(url)) }).toEqual({ url, path: url, links: [], form: true });
        await unmount();
    }
});

test('every account has Signed-in browsers in the nav, and its page stays', async () => {
    for (const value of [true, false]) {
        hasPassword = value;
        const router = createRouter({
            routeTree,
            history: createMemoryHistory({ initialEntries: ['/security/browsers'] }),
            context: { auth },
        });
        await router.load();
        const rendered = await renderInDocument(createElement(RouterProvider, { router }));
        unmount = rendered.unmount;
        const labels = () => [...document.querySelectorAll('a')].map((a) => a.textContent);
        await waitUntil(() => labels().includes('Signed-in browsers'), 'the nav to show Signed-in browsers');
        expect(router.state.location.pathname).toBe('/security/browsers');
        expect(document.body.textContent).toContain('These browsers are signed in to your account.');
        await unmount();
    }
});

test('a demo server has no Signed-in browsers in the nav', async () => {
    hasPassword = true;
    demoMode = true;
    expect((await open('/security/password')).links).toEqual(['Change password', 'Two-factor authentication']);
});

test("the nav's storage bar shows how full Drive is", async () => {
    hasPassword = true;
    await open('/security/password');
    const bar = present(document.querySelector('[role="progressbar"]'), 'the storage bar');
    expect(bar.closest('button')?.textContent).toBe('Storage450.00 MB / 500.00 MB');
});
