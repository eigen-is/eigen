// The Signed-in devices list: each device with its browser, address and the days it signed in and was last used, this
// device marked and without a sign-out. Another device signs out at once, since signing in again brings it back, and
// its button can't be pressed twice; all the others ask first, with a red yes, since that ends access on devices that
// may be in use. The note says what else a lost device needs: its app passwords deleted, then a password change for an
// account that has a password, the login system for one without.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

type Device = {
    token: string;
    browser: string;
    ipAddress: string | null;
    signedInAt: Date;
    lastActiveAt: Date;
    current: boolean;
};

const HERE: Device = {
    token: 'token-here',
    browser: 'Firefox on macOS',
    ipAddress: '203.0.113.7',
    signedInAt: new Date('2026-12-01T10:00:00Z'),
    lastActiveAt: new Date('2026-12-09T10:00:00Z'),
    current: true,
};
const PHONE: Device = {
    token: 'token-phone',
    browser: 'Safari on iOS',
    ipAddress: null,
    signedInAt: new Date('2026-11-20T10:00:00Z'),
    lastActiveAt: new Date('2026-12-05T10:00:00Z'),
    current: false,
};

let devices: { data?: Device[]; isError: boolean } = { data: [HERE, PHONE], isError: false };
let hasPassword: boolean | undefined = true;
const signOutDevice = mock((_token: string) => {});
const signOut: { mutate: typeof signOutDevice; isPending: boolean; variables?: string } = {
    mutate: signOutDevice,
    isPending: false,
};
const signOutOthers = { mutateAsync: mock(async () => ({ status: true })) };
afterEach(() => {
    devices = { data: [HERE, PHONE], isError: false };
    hasPassword = true;
    signOut.mutate.mockClear();
    signOut.isPending = false;
    signOut.variables = undefined;
    signOutOthers.mutateAsync.mockClear();
});

// A copy, because mock.module rewrites a loaded module's exports in place, and afterAll puts the original back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useSignedInDevices: () => devices,
    useSignOutDevice: () => signOut,
    useSignOutOtherDevices: () => signOutOthers,
    useHasPassword: () => ({ data: hasPassword }),
}));
afterAll(() => mock.module('@workspace/lib/auth', () => realAuth));

const { act, createElement } = await import('react');
const router = await import('@tanstack/react-router');
const { SignedInDevices } = await import('../../../components/space/signed-in-devices');

let unmount = async () => {};
afterEach(() => unmount());

// In a memory router, since the note links to other pages of Space.
async function renderList() {
    const root = router.createRootRoute({ component: router.Outlet });
    const page = router.createRoute({ getParentRoute: () => root, path: '/', component: SignedInDevices });
    const memory = router.createRouter({
        routeTree: root.addChildren([page]),
        history: router.createMemoryHistory({ initialEntries: ['/'] }),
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

test('each row shows its browser, address and days, and this device is marked with no sign-out', async () => {
    const list = await renderList();
    const [here, phone] = rows(list);
    expect(here && cells(here)).toEqual(['Firefox on macOSThis device203.0.113.7', '1 Dec 2026', '9 Dec 2026', '']);
    expect(phone && cells(phone)).toEqual(['Safari on iOS', '20 Nov 2026', '5 Dec 2026', '']);
    expect(here && button(here, 'Sign out')).toBeUndefined();
    expect(phone && button(phone, 'Sign out')).toBeDefined();
    expect(list.textContent).not.toContain('token-');
});

test("another device's Sign out sends its token without asking", async () => {
    const list = await renderList();
    const phone = rows(list)[1];
    await act(async () => (phone && button(phone, 'Sign out'))?.click());
    expect(signOut.mutate.mock.calls).toEqual([['token-phone']]);
    expect(prompt()).toBeNull();
});

test("a device's Sign out spins and ignores a second press while it signs that device out", async () => {
    devices = { data: [HERE, PHONE, { ...PHONE, token: 'token-desk', browser: 'Chrome on Linux' }], isError: false };
    signOut.isPending = true;
    signOut.variables = 'token-phone';
    const [, phone, desk] = rows(await renderList());
    expect(phone && button(phone, 'Sign out')?.getAttribute('aria-busy')).toBe('true');
    expect(desk && button(desk, 'Sign out')?.getAttribute('aria-busy')).toBeNull();
    await act(async () => (phone && button(phone, 'Sign out'))?.click());
    expect(signOut.mutate.mock.calls).toEqual([]);
});

test('Sign out all other devices asks first, in red, and Cancel sends nothing', async () => {
    const list = await renderList();
    await act(async () => button(list, 'Sign out all other devices')?.click());
    expect(prompt()?.querySelector('h2')?.textContent).toBe('Sign out all other devices');
    expect(prompt()?.textContent).toContain(
        'Every other browser is signed out. Apps that use an app password stay signed in.',
    );
    expect(button(prompt() ?? document, 'Sign out')?.getAttribute('data-variant')).toBe('destructive');
    await act(async () => button(prompt() ?? document, 'Cancel')?.click());
    expect(signOutOthers.mutateAsync).not.toHaveBeenCalled();
    expect(prompt()).toBeNull();
});

test('Sign out in the question sends once and closes it', async () => {
    const list = await renderList();
    await act(async () => button(list, 'Sign out all other devices')?.click());
    await act(async () => button(prompt() ?? document, 'Sign out')?.click());
    expect(signOutOthers.mutateAsync).toHaveBeenCalledTimes(1);
    expect(prompt()).toBeNull();
});

test('with only this device there is nothing else to sign out', async () => {
    devices = { data: [HERE], isError: false };
    const list = await renderList();
    expect(button(list, 'Sign out all other devices')).toBeUndefined();
});

test('the note says to delete its app passwords, then change the password, or sign out of the login system without one', async () => {
    const note = (scope: ParentNode) => scope.querySelector('[role="alert"]');
    const links = (scope: ParentNode) =>
        [...(note(scope)?.querySelectorAll('a') ?? [])].map((a) => [a.textContent, a.getAttribute('href')]);
    const withPassword = await renderList();
    expect(note(withPassword)?.textContent).toBe(
        'Lost a device? Sign it out here, delete any app password it used under Integrations, then change your password.',
    );
    expect(links(withPassword)).toEqual([
        ['Integrations', '/services'],
        ['change your password', '/security/password'],
    ]);
    await unmount();
    hasPassword = false;
    const without = await renderList();
    expect(note(without)?.textContent).toBe(
        "Lost a device? Sign it out here, delete any app password it used under Integrations, then sign out of your organization's login system, or ask your admin to.",
    );
    expect(links(without)).toEqual([['Integrations', '/services']]);
});

test('no note shows while it is still unknown whether the account has a password', async () => {
    hasPassword = undefined;
    const list = await renderList();
    expect(list.querySelector('[role="alert"]')).toBeNull();
});

test('a failed load says so', async () => {
    devices = { data: undefined, isError: true };
    const list = await renderList();
    expect(list.textContent).toContain('Failed to load your signed-in devices.');
});
