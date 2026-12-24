// The /login route every app builds: its `redirect` param is the page a sign-in goes on to, the full URL the `_auth`
// guard wrote, so a script URL or another site in it becomes the start page, and a visitor who already has a session
// lands on a page of Eigen's own. A failed SSO sign-in's code is read once and leaves the URL with its description, so
// a reload doesn't show it again. A session that must set up 2FA goes to Space's setup instead.
import { afterAll, expect, mock, test } from 'bun:test';
import {
    createMemoryHistory,
    createRootRouteWithContext,
    createRoute,
    createRouter,
    isRedirect,
    RouterProvider,
} from '@tanstack/react-router';
import { createElement } from 'react';
import { installHappyDom } from '../../../happy-dom';
import { renderInDocument } from '../../../render-in-document';

installHappyDom();

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => ({ isAuthenticated: false }),
    usePasswordSignIn: () => ({ mutateAsync: async () => {} }),
    useSsoSignIn: () => ({ mutateAsync: async () => {}, mutate: () => {}, isPending: false }),
}));
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePublicConfig: () => ({
        data: { mailDomain: 'tuimel.example', demoMode: false, ssoDomains: [] },
        isPending: false,
    }),
    useDemoMode: () => false,
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/public', () => realPublic);
});

const { createLoginRouteOptions } = await import('../../../../components/layout/pages/login-route');

const options = createLoginRouteOptions('/box/inbox');
const search = (redirect?: string, error?: string) => options.validateSearch({ redirect, error });

const signedInRedirect = (redirect?: string, error?: string) =>
    options
        .beforeLoad({ context: { auth: { isAuthenticated: true } }, search: search(redirect, error) })
        .catch((caught: unknown) => caught);

test('a signed-in visitor goes back to the full URL by a page load, basepath and all', async () => {
    const back = await signedInRedirect('http://localhost:3000/mail/box/inbox');
    expect(isRedirect(back) && back.options).toMatchObject({
        href: 'http://localhost:3000/mail/box/inbox',
        reloadDocument: true,
    });
});

test('a signed-in visitor goes on to a path in the app, or with none to the app start page', async () => {
    const back = await signedInRedirect('/box/sent');
    expect(isRedirect(back) && back.options.to).toBe('/box/sent');
    const start = await signedInRedirect();
    expect(isRedirect(start) && start.options.to).toBe('/box/inbox');
    const refused = await signedInRedirect('https://evil.example');
    expect(isRedirect(refused) && refused.options.to).toBe('/');
});

test("a signed-in visitor goes on without a failed sign-in's code", async () => {
    const back = await signedInRedirect('http://localhost:3000/space/services?tab=1', 'access_denied');
    expect(isRedirect(back) && back.options.href).toBe('http://localhost:3000/space/services?tab=1');
    const inApp = await signedInRedirect('/box/sent', 'access_denied');
    expect(isRedirect(inApp) && inApp.options).toMatchObject({ to: '/box/sent' });
    expect(isRedirect(inApp) && inApp.options.search).toBeUndefined();
});

test("a session that must set up 2FA goes to Space's setup, with the full way back", async () => {
    const context = { auth: { isAuthenticated: false, mustSetUpTwoFactor: true } };
    const setupFrom = async (redirect?: string) => {
        const caught = await options.beforeLoad({ context, search: search(redirect) }).catch((error: unknown) => error);
        if (!isRedirect(caught) || !caught.options.href) throw new Error('no redirect to a page');
        return new URL(caught.options.href, window.location.href);
    };
    const inbox = 'http://localhost:3000/mail/box/inbox';
    const setup = await setupFrom(inbox);
    expect(setup.pathname).toEndWith('/setup-2fa');
    expect(setup.searchParams.get('redirect')).toBe(inbox);
    expect((await setupFrom()).search).toBe('');
});

async function loadLogin(url: string) {
    const root = createRootRouteWithContext<{ auth: { isAuthenticated: boolean } }>()();
    const login = createRoute({ getParentRoute: () => root, path: '/login', ...createLoginRouteOptions() });
    const router = createRouter({
        routeTree: root.addChildren([login]),
        history: createMemoryHistory({ initialEntries: [url] }),
        context: { auth: { isAuthenticated: false } },
    });
    await router.load();
    return router;
}

// Through the router, which puts what the check returns over the raw params: one it left out would keep its raw value.
test.each([
    ['none', '/login', undefined],
    ['one given twice', '/login?redirect=https%3A%2F%2Fevil.example&redirect=%2Fbox', undefined],
    ['another site', '/login?redirect=https%3A%2F%2Fevil.example', '/'],
    ['a path on this origin', '/login?redirect=%2Fbox%2Fsent', '/box/sent'],
])('the login page reads %s as the page to go back to', async (_, url, redirect) => {
    const router = await loadLogin(url);
    expect(router.state.matches.at(-1)?.search).toEqual({ redirect, email: undefined });
});

async function openLogin(url: string) {
    const router = await loadLogin(url);
    const { unmount } = await renderInDocument(createElement(RouterProvider, { router }));
    return { router, unmount };
}

test.each([
    '/login?email=Zoe%40xn--mnchen-3ya.de',
    `/login?redirect=${encodeURIComponent('/box/sent?email=Zoe%40xn--mnchen-3ya.de')}`,
])("%s fills in the guest's address with the letters of its domain", async (url) => {
    const { unmount } = await openLogin(url);
    expect(document.querySelector<HTMLInputElement>('input[name="email"]')?.value).toBe('zoe@münchen.de');
    await unmount();
});

test('an address that is no text fills in nothing', async () => {
    const { unmount } = await openLogin('/login?email=5');
    expect(document.querySelector<HTMLInputElement>('input[name="email"]')?.value ?? '').toBe('');
    await unmount();
});

test("a failed sign-in's code shows its sentence and leaves the URL with its description, the rest kept", async () => {
    const { router, unmount } = await openLogin(
        '/login?redirect=%2Fbox%2Fsent&error=access_denied&error_description=Call%20555-0100',
    );
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('Sign-in was cancelled.');
    expect(router.state.location.searchStr).toBe('?redirect=%2Fbox%2Fsent');
    await unmount();
});

test('a description without a code leaves the URL too, and shows nothing', async () => {
    const { router, unmount } = await openLogin('/login?error_description=access_denied');
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(router.state.location.searchStr).toBe('');
    await unmount();
});
