// The Signed-in browsers list: each browser with its address and the days it signed in and was last used, this
// browser marked. The intro points apps with an app password to Integrations. A browser signs out at once, since
// signing in again brings it back, and its button can't be pressed twice; this one signs out as the top bar's Sign out
// does and goes home. All the others ask first, with a plain yes, since signing out loses nothing.
// The note says what else a lost device needs: its app passwords deleted, then a password change for an account that
// has a password, the login system for one without.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

type Browser = {
    token: string;
    browser: string;
    ipAddress: string | null;
    signedInAt: Date;
    lastActiveAt: Date;
    current: boolean;
};

const HERE: Browser = {
    token: 'token-here',
    browser: 'Firefox on macOS',
    ipAddress: '203.0.113.7',
    signedInAt: new Date('2026-12-01T10:00:00Z'),
    lastActiveAt: new Date('2026-12-09T10:00:00Z'),
    current: true,
};
const PHONE: Browser = {
    token: 'token-phone',
    browser: 'Safari on iOS',
    ipAddress: null,
    signedInAt: new Date('2026-11-20T10:00:00Z'),
    lastActiveAt: new Date('2026-12-05T10:00:00Z'),
    current: false,
};

let browsers: { data?: Browser[]; error: Error | null } = { data: [HERE, PHONE], error: null };
let hasPassword: boolean | undefined = true;
const signOutBrowser = mock((_token: string) => {});
const signOut: { mutate: typeof signOutBrowser; isPending: boolean; variables?: string } = {
    mutate: signOutBrowser,
    isPending: false,
};
const signOutOthers = { mutateAsync: mock(async () => ({ status: true })) };
let finishLogout = () => {};
const logout = mock(() => new Promise<void>((resolve) => (finishLogout = resolve)));
afterEach(() => {
    browsers = { data: [HERE, PHONE], error: null };
    hasPassword = true;
    signOut.mutate.mockClear();
    signOut.isPending = false;
    signOut.variables = undefined;
    signOutOthers.mutateAsync.mockClear();
    logout.mockClear();
});

// A copy, because mock.module rewrites a loaded module's exports in place, and afterAll puts the original back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useSignedInBrowsers: () => browsers,
    useSignOutBrowser: () => signOut,
    useSignOutOtherBrowsers: () => signOutOthers,
    useAuth: () => ({ logout }),
    useHasPassword: () => ({ data: hasPassword }),
}));
afterAll(() => mock.module('@workspace/lib/auth', () => realAuth));

const { act, createElement } = await import('react');
const router = await import('@tanstack/react-router');
const { SignedInBrowsers } = await import('../../../components/space/signed-in-browsers');

let unmount = async () => {};
afterEach(() => unmount());

// In a memory router at the page's own path, since the intro and the note link to other pages of Space, and signing
// this browser out goes home.
let memory: ReturnType<typeof router.createRouter>;
async function renderList() {
    const root = router.createRootRoute({ component: router.Outlet });
    const home = router.createRoute({ getParentRoute: () => root, path: '/', component: () => null });
    const page = router.createRoute({
        getParentRoute: () => root,
        path: '/security/browsers',
        component: SignedInBrowsers,
    });
    memory = router.createRouter({
        routeTree: root.addChildren([home, page]),
        history: router.createMemoryHistory({ initialEntries: ['/security/browsers'] }),
    });
    await memory.load();
    let container: HTMLElement;
    ({ container, unmount } = await renderInDocument(createElement(router.RouterProvider, { router: memory })));
    return container;
}

const rows = (scope: ParentNode) => [...scope.querySelectorAll('tbody tr')];
const cells = (row: Element) => [...row.querySelectorAll('td')].map((cell) => cell.textContent);
const button = (scope: ParentNode, label: string) =>
    [...scope.querySelectorAll('button')].find(
        (b) => b.textContent === label || b.getAttribute('aria-label') === label,
    );
const prompt = () => document.querySelector('[role="dialog"]');
const noteIn = (scope: ParentNode) =>
    [...scope.querySelectorAll('p')].find((p) => p.textContent?.startsWith('Lost a device?'));

test('each row shows its browser, address, days and a sign-out, and this browser is marked', async () => {
    const list = await renderList();
    const [here, phone] = rows(list);
    expect(here && cells(here)).toEqual(['Firefox on macOSThis browser203.0.113.7', '1 Dec 2026', '9 Dec 2026', '']);
    expect(phone && cells(phone)).toEqual(['Safari on iOS', '20 Nov 2026', '5 Dec 2026', '']);
    expect(here && button(here, 'Sign out')).toBeDefined();
    expect(phone && button(phone, 'Sign out')).toBeDefined();
    expect(list.textContent).not.toContain('token-');
});

test("another browser's Sign out sends its token without asking", async () => {
    const list = await renderList();
    const phone = rows(list)[1];
    await act(async () => (phone && button(phone, 'Sign out'))?.click());
    expect(signOut.mutate.mock.calls).toEqual([['token-phone']]);
    expect(prompt()).toBeNull();
});

test("a browser's Sign out spins and ignores a second press while it signs that browser out", async () => {
    browsers = { data: [HERE, PHONE, { ...PHONE, token: 'token-desk', browser: 'Chrome on Linux' }], error: null };
    signOut.isPending = true;
    signOut.variables = 'token-phone';
    const [, phone, desk] = rows(await renderList());
    expect(phone && button(phone, 'Sign out')?.getAttribute('aria-busy')).toBe('true');
    expect(desk && button(desk, 'Sign out')?.getAttribute('aria-busy')).toBeNull();
    await act(async () => (phone && button(phone, 'Sign out'))?.click());
    expect(signOut.mutate.mock.calls).toEqual([]);
});

test('Sign out all other browsers asks first, with a plain yes, and Cancel sends nothing', async () => {
    const list = await renderList();
    await act(async () => button(list, 'Sign out all other browsers')?.click());
    expect(prompt()?.querySelector('h2')?.textContent).toBe('Sign out all other browsers');
    expect(prompt()?.textContent).toContain(
        'Every other browser is signed out. Your mail, calendar and file apps stay signed in.',
    );
    expect(button(prompt() ?? document, 'Sign out')?.getAttribute('data-variant')).toBe('default');
    await act(async () => button(prompt() ?? document, 'Cancel')?.click());
    expect(signOutOthers.mutateAsync).not.toHaveBeenCalled();
    expect(prompt()).toBeNull();
});

test('Sign out in the question sends once and closes it', async () => {
    const list = await renderList();
    await act(async () => button(list, 'Sign out all other browsers')?.click());
    await act(async () => button(prompt() ?? document, 'Sign out')?.click());
    expect(signOutOthers.mutateAsync).toHaveBeenCalledTimes(1);
    expect(prompt()).toBeNull();
});

test('with only this browser there is nothing else to sign out', async () => {
    browsers = { data: [HERE], error: null };
    const list = await renderList();
    expect(button(list, 'Sign out all other browsers')).toBeUndefined();
});

test("this browser's Sign out spins without asking, then signs out as the top bar does and goes home", async () => {
    const here = rows(await renderList())[0];
    await act(async () => (here && button(here, 'Sign out'))?.click());
    expect(prompt()).toBeNull();
    expect(logout).toHaveBeenCalledTimes(1);
    expect(here && button(here, 'Sign out')?.getAttribute('aria-busy')).toBe('true');
    expect(signOut.mutate).not.toHaveBeenCalled();
    await act(async () => finishLogout());
    expect(memory.state.location.pathname).toBe('/');
});

test('Sign out all other browsers sits under the list, above the note', async () => {
    const list = await renderList();
    const shown = [...list.querySelectorAll('table, button, p')];
    const table = shown.findIndex((node) => node.tagName === 'TABLE');
    const bulk = shown.findIndex((node) => node.textContent === 'Sign out all other browsers');
    const note = shown.findIndex((node) => node.textContent?.startsWith('Lost a device?'));
    expect(table).toBeLessThan(bulk);
    expect(bulk).toBeLessThan(note);
});

test('the intro sends apps with an app password to Integrations', async () => {
    const intro = (await renderList()).querySelector('p');
    expect(intro?.textContent).toBe(
        "These browsers are signed in to your account. Mail, calendar and file apps aren't listed: they sign in with an app password, which you manage under Integrations.",
    );
    expect(intro?.querySelector('a')?.getAttribute('href')).toBe('/services');
});

test('the note, a plain paragraph, says to delete its app passwords, then change the password, or sign out of the login system without one', async () => {
    const links = (scope: ParentNode) =>
        [...(noteIn(scope)?.querySelectorAll('a') ?? [])].map((a) => [a.textContent, a.getAttribute('href')]);
    const withPassword = await renderList();
    expect(noteIn(withPassword)?.textContent).toBe(
        'Lost a device? Sign it out here and delete any app password it used, then change your password.',
    );
    expect(links(withPassword)).toEqual([
        ['app password', '/services'],
        ['change your password', '/security/password'],
    ]);
    expect(withPassword.querySelector('[role="alert"]')).toBeNull();
    await unmount();
    hasPassword = false;
    const without = await renderList();
    expect(noteIn(without)?.textContent).toBe(
        "Lost a device? Sign it out here and delete any app password it used, then sign out of your organization's login system, or ask your admin to.",
    );
    expect(links(without)).toEqual([['app password', '/services']]);
});

test('no note shows while it is still unknown whether the account has a password', async () => {
    hasPassword = undefined;
    const list = await renderList();
    expect(noteIn(list)).toBeUndefined();
});

test('a failed load says so', async () => {
    browsers = { data: undefined, error: new Error('Disabled in demo mode') };
    const list = await renderList();
    expect(list.textContent).toContain('Could not load your signed-in browsers. Disabled in demo mode');
});
