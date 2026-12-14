// A confirm with SSO comes back to the Integrations page, with the code of its failure when it failed.
// The App passwords card shows that code's fixed words, and the code leaves the URL with its description, so a reload
// doesn't show it again. Mail's card shows to anyone with a mailbox to read, their own or a team's, and names the
// address each one signs in with.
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
const teams: { data: { id: string; name: string; mailAddress: string | null; mounts: [] }[] | undefined } = {
    data: undefined,
};
mock.module('@workspace/lib/home', () => ({ ...realHome, useMyTeams: () => ({ ...teams, isLoading: false }) }));
const config = { data: { mailEnabled: true, mailDomain: 'elsewhere.example' }, isPending: false };
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePublicConfig: () => config,
    useHasMailbox: () => config.data.mailDomain === 'test.eigen.is',
}));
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
    teams.data = undefined;
    config.data.mailDomain = 'elsewhere.example';
    await unmount();
});

async function open(url: string) {
    const router = createRouter({
        routeTree,
        history: createMemoryHistory({ initialEntries: [url] }),
        context: { auth },
    });
    await router.load();
    const rendered = await renderInDocument(createElement(RouterProvider, { router }));
    unmount = rendered.unmount;
    return { router, container: rendered.container };
}

test("a failed confirm's code shows in the App passwords card, in fixed words, and leaves the URL", async () => {
    const { router, container } = await open('/services?error=access_denied&error_description=Call%20555-0100');

    expect(container.textContent).toContain('Sign-in was cancelled.');
    expect(container.textContent).toContain('Confirm with SSO');
    expect(container.textContent).not.toContain('555-0100');
    expect(router.state.location.searchStr).toBe('');
});

// The labels and values of Mail's card, or null without one.
function mailCard(container: HTMLElement): string[] | null {
    const card = [...container.querySelectorAll('[data-slot="card"]')].find((c) => c.textContent?.includes('IMAP ('));
    if (!card) return null;
    const labels = [...card.querySelectorAll('label')].map((label) => label.textContent);
    return [...card.querySelectorAll('input')].map((input, i) => `${labels[i]} ${input.value}`);
}

const sales = { id: '5a1e'.repeat(8), name: 'Sales', mailAddress: 'sales@test.eigen.is', mounts: [] satisfies [] };

test("Mail's card shows the own address, and names each account once a team has a mailbox", async () => {
    config.data.mailDomain = 'test.eigen.is';
    expect(mailCard((await open('/services')).container)).toContain('Username me@test.eigen.is');
    await unmount();
    teams.data = [sales, { ...sales, id: 'b0a4'.repeat(8), name: 'Board', mailAddress: null }];
    const { container } = await open('/services');
    expect(mailCard(container)?.filter((row) => row.startsWith('Username'))).toEqual([
        'Username — Me me@test.eigen.is',
        'Username — Sales sales@test.eigen.is',
    ]);
});

test("Mail's card shows to someone with only a team's mailbox, and to nobody without one", async () => {
    expect(mailCard((await open('/services')).container)).toBeNull();
    await unmount();
    teams.data = [sales];
    expect(mailCard((await open('/services')).container)).toContain('Username sales@test.eigen.is');
});
