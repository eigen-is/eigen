// The waitlist lists its entries alone until one is opened, which then shows beside the list as a detail column. X
// closes it, back on the entry the row pushed, and never rejects the entry: Reject is its own button in the bar. A
// member who is no admin gets no waitlist, only word that the page needs an admin, and a role read that failed says
// that instead. The waitlist, the teams and the sign-in providers say why they failed to load, and never that there are
// none or that the one a link names is not found.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { WaitlistEntry } from '@workspace/lib/types/waitlist';
import { type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

// A desktop window, where the list and the detail sit side by side.
installHappyDom().happyDOM.setViewport({ width: 1440, height: 900 });

const ME = 'u1'.padEnd(32, '0');
const session = { user: { id: ME, email: 'me@test.eigen.is', name: 'Me' } };
const entry: WaitlistEntry = {
    id: 'w1',
    email: 'ada@example.com',
    notes: 'Keen to try it',
    status: 'pending',
    inviteToken: null,
    inviteExpiresAt: null,
    invitedAt: null,
    registeredAt: null,
    userId: null,
    createdAt: new Date('2026-01-05T14:30:00Z'),
    updatedAt: new Date('2026-01-05T14:30:00Z'),
};
const mutation = () => ({
    mutate: mock((_id: string) => {}),
    mutateAsync: mock(async (_id: string) => {}),
    isPending: false,
});
const reject = mutation();
const waitlist: { data: WaitlistEntry[] | undefined; error: Error | null } = { data: [entry], error: null };
const failed = { data: undefined, error: new Error('Server error (500)') };
// The signed-in user's role in the organization, which the Admin app's guard reads, and whether that read still runs
// or failed.
let myRole = 'owner';
let roleRead: 'done' | 'loading' | 'failed' | 'refetchFailed' = 'done';
const refetchRole = mock(async () => {});
// Only the owner may read the server settings, so the app shell must not ask for them.
const readServerSettings = mock(() => ({ data: undefined }));

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realAdmin = { ...(await import('@workspace/lib/admin')) };
const realPublic = { ...(await import('@workspace/lib/public')) };
const realSettings = { ...(await import('@workspace/lib/settings')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => session,
    authClient: { organization: { setActive: async () => {} } },
}));
mock.module('@workspace/lib/admin', () => ({
    ...realAdmin,
    useSetupStatus: () => ({ data: { setupRequired: false }, isLoading: false, error: null }),
    useOrgRole: () => ({
        data: roleRead === 'done' || roleRead === 'refetchFailed' ? myRole : undefined,
        isLoading: roleRead === 'loading',
        error: roleRead === 'failed' || roleRead === 'refetchFailed' ? new Error('Network error') : null,
        refetch: refetchRole,
    }),
    useIsOrgOwner: () => true,
    useWaitlistEntries: () => waitlist,
    useTeams: () => failed,
    useAcceptWaitlistEntry: mutation,
    useRejectWaitlistEntry: () => reject,
    useResendWaitlistInvite: mutation,
    useDeleteWaitlistEntry: mutation,
}));
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePublicConfig: () => ({ data: { orgId: 'o1', waitlistEnabled: true }, isLoading: false }),
}));
mock.module('@workspace/lib/settings', () => ({
    ...realSettings,
    useServerSettings: readServerSettings,
    useSsoProviders: () => failed,
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/admin', () => realAdmin);
    mock.module('@workspace/lib/public', () => realPublic);
    mock.module('@workspace/lib/settings', () => realSettings);
});

const { act, createElement } = await import('react');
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
beforeEach(() => {
    reject.mutate.mockClear();
    readServerSettings.mockClear();
    refetchRole.mockClear();
    myRole = 'owner';
    roleRead = 'done';
    Object.assign(waitlist, { data: [entry], error: null });
});

async function open(url: string) {
    const history = createMemoryHistory({ initialEntries: [url] });
    const router = createRouter({ routeTree, history, context: { auth } });
    await router.load();
    const rendered = await renderInDocument(createElement(RouterProvider, { router }));
    unmount = rendered.unmount;
    return {
        search: () => router.state.location.search,
        index: () => history.location.state.__TSR_index,
    };
}

// A row names its person by the account its email resolves to, which no server answers here, so it is found by its
// notes. A click settles once the router has loaded the entry it navigated to.
const click = (element: Element | null | undefined) =>
    act(async () => {
        if (!element) throw new Error('nothing to click');
        element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 20));
    });

const detailColumn = () => document.querySelector('[data-slot="detail-column"]');
const button = (label: string) => document.querySelector(`button[aria-label="${label}"]`);
const entryRow = () => [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Keen to try it'));

test('with nothing opened the list stands alone, with no detail column', async () => {
    await open('/waitlist');
    expect(entryRow()).toBeDefined();
    expect(detailColumn()).toBeNull();
    expect(document.body.textContent).not.toContain('Select an entry');
});

test('a search finds an entry by its notes, typed without their accents', async () => {
    const zoe = { ...entry, id: 'w2', notes: 'Friend of Zoë' };
    Object.assign(waitlist, { data: [entry, zoe] });
    await open('/waitlist');
    const search = document.querySelector('input[placeholder="Search waitlist..."]');
    if (!(search instanceof HTMLInputElement)) throw new Error('no search');
    await type(search, 'zoe');
    // The field tells the page after a short pause.
    await waitUntil(() => entryRow() === undefined, 'the other entry to go');
    expect(document.body.textContent).toContain('Friend of Zoë');
});

test('a row opens its entry on a new entry, and X goes back to the list without rejecting it', async () => {
    const page = await open('/waitlist?tab=pending');
    await click(entryRow());
    expect(page.search()).toEqual({ tab: 'pending', entryId: 'w1' });
    expect(page.index()).toBe(1);
    expect(detailColumn()).not.toBeNull();
    await click(button('Close'));
    expect(page.search()).toEqual({ tab: 'pending' });
    expect(page.index()).toBe(0);
    expect(reject.mutate).not.toHaveBeenCalled();
});

test('Reject is its own button, not an X', async () => {
    await open('/waitlist?entryId=w1');
    const rejectButton = button('Reject');
    expect(rejectButton?.querySelector('.lucide-x')).toBeNull();
    await click(rejectButton);
    expect(reject.mutate.mock.calls.map(([id]) => id)).toEqual(['w1']);
});

test("the sidebar's Waitlist comes from the public config, with no read of the server settings", async () => {
    await open('/waitlist');
    expect(document.querySelector('a[href="/waitlist"]')).not.toBeNull();
    expect(readServerSettings).not.toHaveBeenCalled();
});

test('a member who is no admin gets no waitlist, only word that the page needs an admin', async () => {
    myRole = 'member';
    await open('/waitlist');
    expect(entryRow()).toBeUndefined();
    expect(document.body.textContent).toContain('You need admin access to view this page.');
    expect(document.querySelector('a[href="/waitlist"]')).toBeNull();
});

test('while the role is read the page shows it loads, and the sidebar stays', async () => {
    roleRead = 'loading';
    await open('/waitlist');
    expect(entryRow()).toBeUndefined();
    expect(document.querySelector('[aria-label="Loading"]')).not.toBeNull();
    expect(document.querySelector('a[href="/waitlist"]')).not.toBeNull();
});

test('a failed role read says so with a way to try again, not that the page needs an admin', async () => {
    roleRead = 'failed';
    await open('/waitlist');
    expect(entryRow()).toBeUndefined();
    expect(document.body.textContent).toContain('Could not load your role. Network error');
    expect(document.body.textContent).not.toContain('You need admin access');
    await click([...document.querySelectorAll('button')].find((b) => b.textContent === 'Try again'));
    expect(refetchRole).toHaveBeenCalledTimes(1);
});

test('a failed background read keeps the page of an admin whose role is already known', async () => {
    roleRead = 'refetchFailed';
    await open('/waitlist');
    expect(entryRow()).toBeDefined();
    expect(document.body.textContent).not.toContain('Could not load your role.');
});

test.each([
    { url: '/waitlist?entryId=w1', what: 'the waitlist', wrong: ['Entry not found', 'No pending entries'] },
    { url: '/teams?teamId=t1', what: 'teams', wrong: ['Team not found', 'No teams yet.'] },
    { url: '/sso?providerId=p1', what: 'sign-in providers', wrong: ['Provider not found'] },
])('$what: a failed load says why, and calls nothing missing', async ({ url, what, wrong }) => {
    Object.assign(waitlist, failed);
    await open(url);
    expect(document.body.textContent).toContain(`Could not load ${what}. Server error (500)`);
    for (const words of wrong) expect(document.body.textContent).not.toContain(words);
    expect(document.querySelectorAll('[aria-label="Loading"]').length).toBe(0);
});

test('while a tab of the waitlist loads the tabs stay, so another can be opened', async () => {
    waitlist.data = undefined;
    await open('/waitlist');
    expect(document.querySelectorAll('[role="tab"]')).toHaveLength(4);
});
