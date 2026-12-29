// A confirm with SSO comes back to the Integrations page, with the code of its failure when it failed.
// The Sign-in section shows that code's fixed words, and the code leaves the URL with its description, so a reload
// doesn't show it again. That section has the user's own username once, for every app. Mail's section shows to anyone
// with a mailbox to read, their own or a team's, and names the address of each team's. A list that fails to load says
// so, since the addresses it would add are missing.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { DEFAULT_APPEARANCE } from '@workspace/lib/constants/appearance';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const session = { user: { id: 'u1'.padEnd(32, '0'), email: 'me@test.eigen.is', name: 'Me' } };
const none = { data: undefined };
type Read = { data: undefined | []; error: Error | null };
const mounts: Read = { data: undefined, error: null };
const calendars: Read = { data: undefined, error: null };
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
mock.module('@workspace/lib/drive', () => ({ ...realDrive, useMounts: () => mounts }));
mock.module('@workspace/lib/calendar', () => ({ ...realCalendar, useCalendars: () => calendars }));
const teams: {
    data: { id: string; name: string; mailAddress: string | null; mounts: [] }[] | undefined;
    error: Error | null;
} = { data: undefined, error: null };
mock.module('@workspace/lib/home', () => ({ ...realHome, useMyTeams: () => ({ ...teams, isLoading: false }) }));
const config = {
    data: { mailEnabled: true, mailDomain: 'elsewhere.example', appearance: DEFAULT_APPEARANCE },
    isPending: false,
};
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
    for (const read of [mounts, calendars, teams]) Object.assign(read, { data: undefined, error: null });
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

test("a failed confirm's code shows in the Sign-in section, in fixed words, and leaves the URL", async () => {
    const { router, container } = await open('/services?error=access_denied&error_description=Call%20555-0100');

    expect(container.textContent).toContain('Sign-in was cancelled.');
    expect(container.textContent).toContain('Confirm with SSO');
    expect(container.textContent).not.toContain('555-0100');
    expect(router.state.location.searchStr).toBe('');
});

// The labels and values of a section's rows, or null without that section.
function rows(container: HTMLElement, title: string): string[] | null {
    const section = [...container.querySelectorAll('h3')].find((h) => h.textContent === title)?.closest('section');
    if (!section) return null;
    return [...section.querySelectorAll('label')].map((label) => {
        const input = document.getElementById(label.htmlFor);
        return `${label.textContent} ${input instanceof HTMLInputElement ? input.value : ''}`;
    });
}

const sales = { id: '5a1e'.repeat(8), name: 'Sales', mailAddress: 'sales@test.eigen.is', mounts: [] satisfies [] };
const usernames = (container: HTMLElement) =>
    [...container.querySelectorAll('label')].filter((label) => label.textContent?.startsWith('Username')).length;

test("the own username shows once, and Mail's section adds each team with a mailbox", async () => {
    config.data.mailDomain = 'test.eigen.is';
    const own = (await open('/services')).container;
    expect(rows(own, 'Sign-in')).toContain('Username me@test.eigen.is');
    expect(rows(own, 'Mail (IMAP)')).toEqual(['IMAP server localhost', 'SMTP server localhost']);
    expect(usernames(own)).toBe(1);
    await unmount();
    teams.data = [sales, { ...sales, id: 'b0a4'.repeat(8), name: 'Board', mailAddress: null }];
    const { container } = await open('/services');
    expect(rows(container, 'Mail (IMAP)')).toContain('Username — Sales sales@test.eigen.is');
    expect(usernames(container)).toBe(2);
});

test("Mail's section shows to someone with only a team's mailbox, and to nobody without one", async () => {
    expect(rows((await open('/services')).container, 'Mail (IMAP)')).toBeNull();
    await unmount();
    teams.data = [sales];
    expect(rows((await open('/services')).container, 'Mail (IMAP)')).toContain('Username — Sales sales@test.eigen.is');
});

test.each([
    { what: 'calendars', section: 'Calendar (CalDAV)', read: calendars },
    { what: 'drives', section: 'Drive (WebDAV)', read: mounts },
    { what: 'team drives', section: 'Drive (WebDAV)', read: teams },
])(
    '$what that fail to load say so in $section, and a failed refetch of loaded ones does not',
    async ({ what, section, read }) => {
        const failures = (container: HTMLElement) =>
            [...container.querySelectorAll('section')].flatMap((element) =>
                (element.textContent?.match(/Could not load [^.]*\./g) ?? []).map(
                    (line) => `${element.querySelector('h3')?.textContent}: ${line}`,
                ),
            );
        read.error = new Error('Server error (500)');
        expect(failures((await open('/services')).container)).toEqual([`${section}: Could not load your ${what}.`]);
        await unmount();
        read.data = [];
        expect(failures((await open('/services')).container)).toEqual([]);
    },
);
