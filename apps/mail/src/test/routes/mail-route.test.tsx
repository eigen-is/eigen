import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { AppError } from '@workspace/lib/api-error';
import { present } from '@workspace/lib/test/present';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { Email, MaildirMailbox } from '@workspace/lib/types/mail';
import type { PublicConfig } from '@workspace/lib/types/public';
import type { EmailSettings } from '@workspace/lib/types/settings';
import { type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { click } from '@workspace/ui/test/pointer-press';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

// A desktop window, where the list and the detail sit side by side.
const { happyDOM } = installHappyDom();
happyDOM.setViewport({ width: 1440, height: 900 });

// happy-dom lays nothing out, and the virtualizer draws no row in a scroller 0 px tall. The prototype is held here, as
// the window's globals are gone by the time afterAll runs.
const elementPrototype = HTMLElement.prototype;
const clientHeight = Object.getOwnPropertyDescriptor(elementPrototype, 'clientHeight');
Object.defineProperty(elementPrototype, 'clientHeight', { configurable: true, get: () => 600 });

const email = (id: string, subject: string, receivedAt: Date, mailbox = 'INBOX'): Email => ({
    id,
    subject,
    fromShort: 'Ada',
    fromAddress: 'ada@example.com',
    toShort: 'Grace',
    toAddress: 'grace@example.com',
    recipientsAll: 'grace@example.com',
    textShort: '',
    date: new Date('2026-01-05T14:30:00Z'),
    receivedAt,
    isRead: true,
    isFlagged: false,
    isDraft: false,
    isReplied: false,
    hasAttachments: false,
    mailbox,
    size: 1,
    attachments: [],
    html: null,
    text: 'Hello',
});
// Newest first, the order the list sorts them in.
const EMAILS = [
    email('m1', 'Plans', new Date('2026-01-05T14:30:00Z')),
    email('m2', 'Budget', new Date('2026-01-05T14:00:00Z')),
];
const SPAM = [email('s1', 'Prize', new Date('2026-01-05T13:00:00Z'), 'Junk')];
const ARCHIVED = [email('a1', 'Old', new Date('2026-01-05T12:00:00Z'), 'Archive')];
const SENT = [email('t1', 'Reply', new Date('2026-01-05T11:00:00Z'), 'Sent')];
const TRASH = [email('b1', 'Binned', new Date('2026-01-05T10:30:00Z'), 'Trash')];
const DRAFTS = [email('d1', 'Unsent', new Date('2026-01-05T10:00:00Z'), 'Drafts')];
// A message the list holds as unread, as it does after Shift+U on the open message.
const UNREAD = [{ ...email('u1', 'Later', new Date('2026-01-05T09:00:00Z'), 'Later'), isRead: false }];
// A read, an unread and a starred message, for the keys that select by state.
const MIXED = [
    email('x1', 'Read', new Date('2026-01-05T08:00:00Z'), 'Mixed'),
    { ...email('x2', 'Unread', new Date('2026-01-05T07:00:00Z'), 'Mixed'), isRead: false },
    { ...email('x3', 'Starred', new Date('2026-01-05T06:00:00Z'), 'Mixed'), isFlagged: true },
];
const ALL = [...EMAILS, ...SPAM, ...ARCHIVED, ...SENT, ...TRASH, ...DRAFTS, ...UNREAD, ...MIXED];
const LISTS: Record<string, Email[]> = {
    junk: SPAM,
    archive: ARCHIVED,
    sent: SENT,
    trash: TRASH,
    drafts: DRAFTS,
    later: UNREAD,
    mixed: MIXED,
};
const mailboxRow = (path: string, flags: string[] = []): MaildirMailbox => ({ path, flags, total: 1, unread: 0 });
// Every mailbox a test opens, as a real list has it.
const MAILBOXES: MaildirMailbox[] = [
    mailboxRow('INBOX'),
    mailboxRow('Junk', ['\\Junk']),
    mailboxRow('Sent', ['\\Sent']),
    mailboxRow('Drafts', ['\\Drafts']),
    mailboxRow('Trash', ['\\Trash']),
    mailboxRow('Archive', ['\\Archive']),
    mailboxRow('later'),
    mailboxRow('mixed'),
    mailboxRow('Projects'),
    mailboxRow('Projects.Acme'),
];
// The folder list as it last arrived, which a test can replace as a refetch would.
const folderList = { current: MAILBOXES, listeners: new Set<() => void>() };
const subscribeFolderList = (listener: () => void) => {
    folderList.listeners.add(listener);
    return () => folderList.listeners.delete(listener);
};
const folderWrites: { create: string[]; rename: [string, string][]; delete: string[] } = {
    create: [],
    rename: [],
    delete: [],
};
// The folders whose delete runs, which a test sets before it opens the page.
const deleting: { current: ReadonlySet<string> } = { current: new Set() };
const mutation = { mutate: () => {}, mutateAsync: async () => ({ failed: [] }), isPending: false };
// Each mailbox the route asks a move to, and the messages each move takes.
type Move = { ids: readonly string[]; mailbox: string };
const moves: string[] = [];
const movedIds: (readonly string[])[] = [];
const recordMove = ({ ids, mailbox }: Move) => {
    moves.push(mailbox);
    movedIds.push(ids);
};
const moveMutation = {
    ...mutation,
    mutate: recordMove,
    mutateAsync: async (move: Move) => {
        recordMove(move);
        return { failed: [] };
    },
};
// Each read flag the route asks for, by message id.
type FlagChange = { ids: readonly string[]; read?: boolean };
const readChanges: string[] = [];
const recordFlags = ({ ids, read }: FlagChange) => {
    for (const id of ids) readChanges.push(`${id} ${read}`);
};
const flagsMutation = {
    ...mutation,
    mutate: recordFlags,
    mutateAsync: async (change: FlagChange) => {
        recordFlags(change);
        return { failed: [] };
    },
};
const ME = 'u1'.padEnd(32, '0');
const session = { user: { id: ME, email: 'me@test.eigen.is', name: 'Me' } };
const CONFIG: PublicConfig = {
    domain: 'test.eigen.is',
    mailDomain: 'test.eigen.is',
    orgName: 'Test',
    orgId: 'org',
    version: '0.0.0',
    waitlistEnabled: false,
    landingLinks: [],
    showInstall: false,
    demoMode: false,
    mailEnabled: true,
    publicLinks: false,
    ssoDomains: [],
};
// The config the app sees, which a test can hold back or point at another mail domain, and each mail query it reads.
const publicConfig: { data: PublicConfig | undefined } = { data: CONFIG };
const mailReads: string[] = [];
// Why the folder's list doesn't load, which a test can set.
const listError: { current: Error | null } = { current: null };
// Why a message doesn't open, which a test can set.
const openError: { answer: Error | null; refetch: () => void } = { answer: null, refetch: () => {} };
// The open message's body is still on its way, while the list has its row.
const bodyLoads = { current: false };

const { useSyncExternalStore } = await import('react');

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realMail = { ...(await import('@workspace/lib/mail')) };
const realPublic = { ...(await import('@workspace/lib/public')) };
const realSpace = { ...(await import('@workspace/lib/space')) };
const realHome = { ...(await import('@workspace/lib/home')) };
const realSearch = { ...(await import('@workspace/lib/search')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session }));
mock.module('@workspace/lib/mail', () => ({
    ...realMail,
    useEmails: (mailbox: string) => {
        mailReads.push(`list ${mailbox}`);
        return {
            emails: listError.current ? [] : (LISTS[mailbox] ?? EMAILS),
            fetchNextPage: () => {},
            hasNextPage: false,
            isFetchingNextPage: false,
            isLoading: false,
            error: listError.current,
        };
    },
    useEmail: (id: string | undefined) => {
        mailReads.push(`message ${id}`);
        const failed = { data: undefined, isPending: false, error: openError.answer, refetch: openError.refetch };
        if (bodyLoads.current) return { data: undefined, isPending: true };
        return openError.answer ? failed : { data: ALL.find((e) => e.id === id), isPending: false };
    },
    useMailboxes: () => {
        mailReads.push('mailboxes');
        const data = useSyncExternalStore(subscribeFolderList, () => folderList.current);
        return { data, isLoading: false, error: null };
    },
    useCreateMailbox: () => ({
        mutateAsync: async ({ name }: { name: string }) => {
            folderWrites.create.push(name);
            return mailboxRow(name);
        },
        error: null,
        reset: () => {},
    }),
    useRenameMailbox: () => ({
        mutateAsync: async ({ mailbox, name }: { mailbox: string; name: string }) => {
            folderWrites.rename.push([mailbox, name]);
            return mailboxRow(name);
        },
        error: null,
        reset: () => {},
    }),
    useDeleteMailbox: () => ({
        mutate: ({ mailbox }: { mailbox: string }) => {
            folderWrites.delete.push(mailbox);
        },
    }),
    useMailboxesBeingDeleted: () => deleting.current,
    useMoveEmails: () => moveMutation,
    useDeleteEmails: () => mutation,
    useSetEmailFlags: () => flagsMutation,
}));
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePublicConfig: () => ({ data: publicConfig.data, isPending: !publicConfig.data }),
    useHasMailbox: () => !publicConfig.data || session.user.email.endsWith(`@${publicConfig.data.mailDomain}`),
}));
// The user's teams, which a test can have fail to load.
const NO_TEAMS = { data: [], isLoading: false, error: null, refetch: () => {} };
const myTeams: { answer: { data?: object[]; isLoading: boolean; error: Error | null; refetch: () => void } } = {
    answer: NO_TEAMS,
};
mock.module('@workspace/lib/home', () => ({ ...realHome, useMyTeams: () => myTeams.answer }));
// The keyboard shortcuts are off, as by default, unless a test turns them on, and so is the away reply.
const settings: EmailSettings = { keyboardShortcuts: false };
mock.module('@workspace/lib/space', () => ({
    ...realSpace,
    useSpaceSettings: () => ({ data: { email: settings } }),
}));
// What the search box asked the server for last.
let lastSearch: Parameters<typeof realSearch.useSearchQuery>[0] | undefined;
// Any search finds the message in Spam, and a test can have it refetch, find nothing or fail.
const searchState: { isFetching: boolean; hits: Email[]; error: Error | null } = {
    isFetching: false,
    hits: SPAM,
    error: null,
};
mock.module('@workspace/lib/search', () => ({
    ...realSearch,
    useSearchQuery: (options: Parameters<typeof realSearch.useSearchQuery>[0]) => {
        const enabled = realSearch.isSearchQueryEnabled(options);
        if (enabled) lastSearch = options;
        return {
            data: enabled && !searchState.error ? { mail: searchState.hits } : undefined,
            error: enabled ? searchState.error : null,
            isLoading: false,
            isFetching: enabled && searchState.isFetching,
        };
    },
}));
afterAll(() => {
    if (clientHeight) Object.defineProperty(elementPrototype, 'clientHeight', clientHeight);
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/mail', () => realMail);
    mock.module('@workspace/lib/public', () => realPublic);
    mock.module('@workspace/lib/home', () => realHome);
    mock.module('@workspace/lib/space', () => realSpace);
    mock.module('@workspace/lib/search', () => realSearch);
});

const { act, createElement } = await import('react');
const { detectPlatform } = await import('@tanstack/react-hotkeys');
const { createMemoryHistory, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { PreviewProvider } = await import('@workspace/ui/components/preview-provider');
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
    settings.keyboardShortcuts = false;
    settings.awayReply = undefined;
    publicConfig.data = CONFIG;
    myTeams.answer = NO_TEAMS;
    searchState.isFetching = false;
    searchState.hits = SPAM;
    searchState.error = null;
    listError.current = null;
    openError.answer = null;
    bodyLoads.current = false;
    folderList.current = MAILBOXES;
    delete LISTS.full;
    folderWrites.create.length = 0;
    folderWrites.rename.length = 0;
    folderWrites.delete.length = 0;
    deleting.current = new Set();
    await unmount();
});

// More than one URL starts the history at the last, as a link opened after the others.
async function open(...urls: string[]) {
    const history = createMemoryHistory({ initialEntries: urls, initialIndex: urls.length - 1 });
    const router = createRouter({ routeTree, history, context: { auth } });
    await router.load();
    const rendered = await renderInDocument(
        createElement(PreviewProvider, null, createElement(RouterProvider, { router })),
    );
    unmount = rendered.unmount;
    return {
        router,
        search: () => router.state.location.search,
        state: () => history.location.state,
        index: () => history.location.state.__TSR_index,
        back: () => settle(() => history.back()),
    };
}

// A back settles on the history's next tick, then the router loads the entry it lands on.
const settle = (action: () => void) =>
    act(async () => {
        action();
        await new Promise((resolve) => setTimeout(resolve, 20));
    });

const row = (index: number) => document.querySelectorAll('.eigen-list-item')[index];
const clickRow = (index: number) => settle(() => row(index)?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
const closeButton = () => document.querySelector<HTMLButtonElement>('button[aria-label="Close"]');

test('the app asks for no mailbox, list or message until the config says the user has a mailbox here', async () => {
    mailReads.length = 0;
    publicConfig.data = undefined;
    await open(`/${ME}/inbox?mailId=m1`);
    expect(document.querySelector('[aria-label="Loading"]')).not.toBeNull();
    await unmount();
    publicConfig.data = { ...CONFIG, mailDomain: 'elsewhere.example' };
    await open(`/${ME}/inbox?mailId=m1`);
    expect(document.body.textContent).toContain('This server keeps no mailbox for your address');
    expect(mailReads).toEqual([]);
    await unmount();
    publicConfig.data = CONFIG;
    await open(`/${ME}/inbox?mailId=m1`);
    expect(mailReads).toEqual(expect.arrayContaining(['mailboxes', 'list inbox', 'message m1']));
});

test.each([
    ['the start page of someone with only a team mailbox', '/', 'elsewhere.example'],
    ["a link into a team's mailbox", `/team_${'5a1e'.repeat(8)}/inbox`, 'test.eigen.is'],
])('%s says the teams failed to load, and offers to try again', async (_page, url, mailDomain) => {
    const refetch = mock(() => {});
    publicConfig.data = { ...CONFIG, mailDomain };
    myTeams.answer = { isLoading: false, error: new Error('Boom'), refetch };
    await open(url);
    expect(document.body.textContent).toContain('Could not load your mailboxes. Boom');
    expect(document.body.textContent).not.toContain('keeps no mailbox');
    expect(document.body.textContent).not.toContain('could not be found');
    await settle(() => button('Try again')?.click());
    expect(refetch).toHaveBeenCalledTimes(1);
});

const refusal = (status: number, value: string) => new AppError({ status, error: { status, value } });

test("a message that doesn't open says why, and offers another try only when that can help", async () => {
    openError.refetch = mock(() => {});
    openError.answer = refusal(503, 'The server is busy');
    await open(`/${ME}/inbox?mailId=m1`);
    expect(document.body.textContent).toContain('The server is busy');
    await settle(() => button('Try again')?.click());
    expect(openError.refetch).toHaveBeenCalledTimes(1);
    await unmount();

    openError.answer = refusal(422, 'This draft is too large');
    await open(`/${ME}/drafts?mailId=d1`);
    expect(document.body.textContent).toContain('This draft is too large');
    expect(document.querySelector('[contenteditable]')).toBeNull();
    expect(button('Try again')).toBeUndefined();
    await unmount();

    openError.answer = refusal(404, "Message 'm1' not found");
    await open(`/${ME}/inbox?mailId=m1`);
    expect(document.body.textContent).toContain('Email not found');
});

test('a row opens its message on a new entry, another row replaces it, and X goes back keeping ?q=', async () => {
    const page = await open(`/${ME}/inbox?q=plans`);
    await clickRow(0);
    expect(page.search()).toEqual({ q: 'plans', mailId: 'm1' });
    expect(page.index()).toBe(1);
    await clickRow(1);
    expect(page.search()).toEqual({ q: 'plans', mailId: 'm2' });
    expect(page.index()).toBe(1);
    await settle(() => closeButton()?.click());
    expect(page.search()).toEqual({ q: 'plans' });
    expect(page.index()).toBe(0);
});

test('X on a message a link opened replaces it, so back after it does not reopen the message', async () => {
    const page = await open(`/${ME}/inbox`, `/${ME}/inbox?mailId=m1&q=plans`);
    await settle(() => closeButton()?.click());
    expect(page.search()).toEqual({ q: 'plans' });
    expect(page.index()).toBe(1);
    await page.back();
    expect(page.index()).toBe(0);
    expect(page.search()).toEqual({});
});

test('Esc closes the message a click opened, though its row is selected', async () => {
    const page = await open(`/${ME}/inbox`);
    await clickRow(0);
    expect(page.search()).toEqual({ mailId: 'm1' });
    const list = document.querySelector('[tabindex="0"]');
    await settle(() =>
        list?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })),
    );
    expect(page.search()).toEqual({});
    expect(page.index()).toBe(0);
});

test('a message opened from the composer leaves the compose session behind', async () => {
    const page = await open(`/${ME}/inbox`);
    await settle(() =>
        page.router.navigate({
            to: '/$ownerId/$mailbox',
            params: { ownerId: ME, mailbox: 'inbox' },
            search: { mode: 'compose' },
            state: { composeSessionKey: 'k1', prefillDraft: { subject: 'RE: Plans' } },
        }),
    );
    await clickRow(0);
    expect(page.search()).toEqual({ mailId: 'm1' });
    expect(page.state().composeSessionKey).toBeUndefined();
    expect(page.state().prefillDraft).toBeUndefined();
    await settle(() => closeButton()?.click());
    expect(page.search()).toEqual({});
});

const button = (label: string) =>
    [...document.querySelectorAll('button')].find(
        (b) => b.textContent === label || b.getAttribute('aria-label') === label,
    );

test('a search for a number keeps its ?q=', async () => {
    const page = await open(`/${ME}/inbox?q=2026`);
    expect(page.search()).toEqual({ q: '2026' });
});

test('Compose from the list opens on a new entry, and X goes back to the list keeping ?q=', async () => {
    const page = await open(`/${ME}/inbox?q=plans`);
    await settle(() => button('Compose')?.click());
    expect(page.search()).toEqual({ q: 'plans', mode: 'compose' });
    expect(page.index()).toBe(1);
    expect(page.state().composeSessionKey).toBeDefined();
    await settle(() => closeButton()?.click());
    expect(page.search()).toEqual({ q: 'plans' });
    expect(page.index()).toBe(0);
});

test('Compose over an open message replaces it, so X goes back to the list and not to the message', async () => {
    const page = await open(`/${ME}/inbox`);
    await clickRow(0);
    await settle(() => button('Compose')?.click());
    expect(page.search()).toEqual({ mode: 'compose' });
    expect(page.index()).toBe(1);
    await settle(() => closeButton()?.click());
    expect(page.search()).toEqual({});
    expect(page.index()).toBe(0);
});

test('archiving or deleting the open message closes it by going back', async () => {
    const page = await open(`/${ME}/inbox`);
    // The last row, so there is no next message to move on to.
    await clickRow(1);
    expect(page.index()).toBe(1);
    await settle(() => button('Archive')?.click());
    expect(page.search()).toEqual({});
    expect(page.index()).toBe(0);
    await clickRow(1);
    await settle(() => button('Delete')?.click());
    expect(page.search()).toEqual({});
    expect(page.index()).toBe(0);
});

test("# on a message in Trash asks first, also before the message's body has loaded", async () => {
    settings.keyboardShortcuts = true;
    bodyLoads.current = true;
    const page = await open(`/${ME}/trash?mailId=b1`);
    await press('#', true);
    expect(document.querySelector('[role="alertdialog"], [role="dialog"]')?.textContent).toContain('Delete Binned?');
    expect(page.search()).toEqual({ mailId: 'b1' });
});

// The row's menu, as a right-click opens it, then its item by label.
const menuItem = async (index: number, label: string) => {
    await settle(() =>
        row(index)?.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
        ),
    );
    return [...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent === label);
};

test("archiving another row from the list leaves the open message open, and the open message's own row closes it", async () => {
    const page = await open(`/${ME}/inbox`);
    await clickRow(0);
    expect(page.search()).toEqual({ mailId: 'm1' });
    const archiveOther = await menuItem(1, 'Archive');
    expect(archiveOther).toBeDefined();
    await settle(() => archiveOther?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(page.search()).toEqual({ mailId: 'm1' });
    expect(page.index()).toBe(1);
    const archiveOpen = await menuItem(0, 'Archive');
    await settle(() => archiveOpen?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(page.search()).toEqual({});
    expect(page.index()).toBe(0);
});

const clickMenuItem = (item: Element | undefined) =>
    settle(() => item?.dispatchEvent(new MouseEvent('click', { bubbles: true })));

// The open message's ⋮ menu, the last after the list's, then its item by label. Radix opens it on a pointer press.
const kebabItem = async (label: string) => {
    const kebab = [...document.querySelectorAll('button[aria-label="More actions"]')].at(-1);
    await settle(() => kebab?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })));
    const item = () => [...document.querySelectorAll('[role="menuitem"]')].find((i) => i.textContent === label);
    await waitUntil(() => item() !== undefined, `the open message's menu to offer ${label}`);
    return item();
};

test("Report spam moves to Junk from the toolbar, its menu and the list's menu, and Not spam is not offered", async () => {
    await open(`/${ME}/inbox`);
    moves.length = 0;
    await clickRow(0);
    expect(button('Not spam')).toBeUndefined();
    await settle(() => button('Report spam')?.click());
    await clickRow(1);
    const fromKebab = await kebabItem('Report spam');
    expect(fromKebab).toBeDefined();
    await clickMenuItem(fromKebab);
    expect(await menuItem(0, 'Not spam')).toBeUndefined();
    await clickMenuItem(await menuItem(0, 'Report spam'));
    expect(moves).toEqual(['Junk', 'Junk', 'Junk']);
});

test('in Spam, Not spam takes the place of Report spam and moves to the inbox', async () => {
    await open(`/${ME}/junk`);
    moves.length = 0;
    await clickRow(0);
    expect(button('Report spam')).toBeUndefined();
    await settle(() => button('Not spam')?.click());
    await clickRow(0);
    await clickMenuItem(await kebabItem('Not spam'));
    expect(await menuItem(0, 'Report spam')).toBeUndefined();
    await clickMenuItem(await menuItem(0, 'Not spam'));
    expect(moves).toEqual(['INBOX', 'INBOX', 'INBOX']);
});

// Delete stands between the two icons that look alike.
test.each([
    ['inbox', ['Archive', 'Delete', 'Report spam']],
    ['junk', ['Archive', 'Delete', 'Not spam']],
])('in %s, the bar of an open message starts with %p', async (box, labels) => {
    await open(`/${ME}/${box}`);
    await clickRow(0);
    const bar = [...(button('Archive')?.parentElement?.querySelectorAll('button') ?? [])];
    expect(bar.map((item) => item.getAttribute('aria-label'))).toEqual(labels);
});

const offeredItems = () => [...document.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent);

test.each(['sent', 'drafts'])("in %s, the toolbar and the open message's menu offer no Report spam", async (box) => {
    await open(`/${ME}/${box}`);
    await clickRow(0);
    expect(button('Report spam')).toBeUndefined();
    expect(button('Not spam')).toBeUndefined();
    expect(await kebabItem('Archive')).toBeDefined();
    expect(offeredItems()).not.toContain('Report spam');
    expect(offeredItems()).not.toContain('Not spam');
});

test.each(['sent', 'drafts'])("in %s, the list's menu offers no Report spam", async (box) => {
    await open(`/${ME}/${box}`);
    expect(await menuItem(0, 'Archive')).toBeDefined();
    expect(offeredItems()).not.toContain('Report spam');
    expect(offeredItems()).not.toContain('Not spam');
});

test('Spam says how long it keeps a message, and the inbox does not', async () => {
    const notice = () => document.body.textContent?.includes('in Spam for more than 30 days are deleted');
    const page = await open(`/${ME}/junk`);
    expect(notice()).toBe(true);
    await settle(() => page.router.navigate({ to: '/$ownerId/$mailbox', params: { ownerId: ME, mailbox: 'inbox' } }));
    expect(notice()).toBe(false);
});

test("the own mailbox says while the away reply is on, an ended one says nothing, and a team's mailbox neither", async () => {
    const away = () => document.body.textContent?.includes('Your away reply is on');
    settings.awayReply = { on: true, html: '<p>Away</p>' };
    await open(`/${ME}/inbox`);
    expect(away()).toBe(true);
    await unmount();

    const team = `team_${'7e4a'.repeat(8)}`;
    myTeams.answer = {
        ...NO_TEAMS,
        data: [{ id: '7e4a'.repeat(8), name: 'Support', mailAddress: 'support@test.eigen.is', mailAliases: [] }],
    };
    await open(`/${team}/inbox`);
    expect(document.body.textContent).toContain('Plans');
    expect(away()).toBe(false);
    await unmount();

    settings.awayReply = { on: true, end: Date.now() - 1000, html: '<p>Away</p>' };
    await open(`/${ME}/inbox`);
    expect(away()).toBe(false);
});

test('the folder picker moves to Spam', async () => {
    await open(`/${ME}/inbox`);
    // The list takes the focus a moment after it mounts, and a submenu closes when the focus leaves it.
    await waitUntil(() => row(0)?.closest('[tabindex="0"]') === document.activeElement, 'the list to take the focus');
    moves.length = 0;
    const folder = await menuItem(0, 'Move to folder');
    await settle(() => folder?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    const spam = () => [...document.querySelectorAll('[role="menuitem"]')].find((i) => i.textContent === 'Spam');
    await waitUntil(() => spam() !== undefined, 'the Move to folder submenu to show Spam');
    await clickMenuItem(spam());
    expect(moves).toEqual(['Junk']);
});

// A folder list arriving as a refetch brings it.
const arrive = (list: MaildirMailbox[]) =>
    settle(() => {
        folderList.current = list;
        for (const listener of folderList.listeners) listener();
    });
const pathname = (page: Awaited<ReturnType<typeof open>>) => page.router.state.location.pathname;

test.each([
    ['deleted', MAILBOXES.filter((m) => !m.path.startsWith('Projects'))],
    ['renamed elsewhere', MAILBOXES.map((m) => (m.path === 'Projects' ? mailboxRow('Work') : m))],
])('a tab on a folder the arriving list no longer has, %s, goes to the Inbox with its search', async (_, list) => {
    const page = await open(`/${ME}/Projects?mailId=m1&q=plans`);
    await arrive(MAILBOXES.slice());
    expect(pathname(page)).toBe(`/${ME}/Projects`);
    await arrive(list);
    expect(pathname(page)).toBe(`/${ME}/inbox`);
    expect(page.search()).toEqual({ mailId: 'm1', q: 'plans' });
});

const editProjects = () => settle(() => button('Edit folder Projects')?.click());

test.each([
    ['the folder', 'Projects', 'Work'],
    ['a folder inside it', 'Projects.Acme', 'Work.Acme'],
])('the tab that renames the folder on screen follows it, from %s', async (_, shown, followed) => {
    const page = await open(`/${ME}/${shown}`);
    await editProjects();
    await type('Folder name', 'Work');
    await settle(() => button('Save')?.click());
    expect(folderWrites.rename).toEqual([['Projects', 'Work']]);
    expect(pathname(page)).toBe(`/${ME}/${followed}`);

    await arrive(MAILBOXES.map((m) => ({ ...m, path: m.path.replace(/^Projects/, 'Work') })));
    expect(pathname(page)).toBe(`/${ME}/${followed}`);
});

test.each([
    ['the folder', 'Projects'],
    ['a folder inside it', 'Projects.Acme'],
])('the tab that deletes the folder on screen goes to the Inbox at once, from %s', async (_, shown) => {
    const page = await open(`/${ME}/${shown}?q=plans`);
    await editProjects();
    await settle(() => button('Delete folder')?.click());
    const confirm = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find(
        (dialog) => dialog.querySelector('h2')?.textContent === 'Delete folder',
    );
    const confirmDelete = [...(confirm?.querySelectorAll('button') ?? [])].find((b) => b.textContent === 'Delete');
    await settle(() => confirmDelete?.click());
    expect(folderWrites.delete).toEqual(['Projects']);
    expect(pathname(page)).toBe(`/${ME}/inbox`);
    expect(page.search()).toEqual({ q: 'plans' });
});

test('New folder in Move to folder makes the folder and moves the message into it', async () => {
    await open(`/${ME}/inbox`);
    await waitUntil(() => row(0)?.closest('[tabindex="0"]') === document.activeElement, 'the list to take the focus');
    moves.length = 0;
    const folder = await menuItem(0, 'Move to folder');
    await settle(() => folder?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    const newFolder = () =>
        [...document.querySelectorAll('[role="menuitem"]')].find((i) => i.textContent === 'New folder');
    await waitUntil(() => newFolder() !== undefined, 'the Move to folder submenu to offer New folder');
    await clickMenuItem(newFolder());
    await type('Folder name', 'Clients');
    await settle(() => button('Create')?.click());
    expect(folderWrites.create).toEqual(['Clients']);
    expect(moves).toEqual(['Clients']);
});

test('Move to folder offers no folder whose delete runs, nor one inside it', async () => {
    deleting.current = new Set(['Projects']);
    await open(`/${ME}/inbox`);
    await waitUntil(() => row(0)?.closest('[tabindex="0"]') === document.activeElement, 'the list to take the focus');
    const folder = await menuItem(0, 'Move to folder');
    await settle(() => folder?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    const offered = () => [...document.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent);
    await waitUntil(() => offered().includes('New folder'), 'the Move to folder submenu to open');
    expect(offered()).toContain('later');
    expect(offered()).not.toContain('Projects');
    expect(offered()).not.toContain('Projects/Acme');
});

const typeSearch = (text: string) =>
    act(async () => {
        const input = document.querySelector<HTMLInputElement>('input[placeholder="Search emails..."]');
        if (input) Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, text);
        input?.dispatchEvent(new Event('input', { bubbles: true }));
    });

test("a search row in Spam offers Not spam, though the list is the inbox's", async () => {
    await open(`/${ME}/inbox`);
    await typeSearch('prize');
    await waitUntil(() => row(0)?.textContent?.includes('Prize') === true, 'the search to list the message in Spam');
    expect(await menuItem(0, 'Report spam')).toBeUndefined();
    moves.length = 0;
    await clickMenuItem(await menuItem(0, 'Not spam'));
    expect(moves).toEqual(['INBOX']);
});

test('the search box reads the filters, and takes a palette prefix as a word', async () => {
    await open(`/${ME}/inbox`);
    await typeSearch('from:ada has:attachment mail: plans');
    await waitUntil(() => row(0)?.textContent?.includes('Prize') === true, 'the search to replace the list');
    expect(lastSearch).toMatchObject({
        from: 'ada',
        hasAttachment: true,
        q: 'mail: plans',
        mailbox: 'inbox',
        limit: 50,
    });
});

test('a filter without a word searches too', async () => {
    await open(`/${ME}/inbox`);
    await typeSearch('has:attachment');
    await waitUntil(() => row(0)?.textContent?.includes('Prize') === true, 'the search to replace the list');
    expect(lastSearch).toMatchObject({ hasAttachment: true, q: '' });
});

test('a search keeps its rows on screen while it refetches', async () => {
    searchState.isFetching = true;
    await open(`/${ME}/inbox`);
    await typeSearch('prize');
    await waitUntil(() => row(0)?.textContent?.includes('Prize') === true, 'the search to list the message in Spam');
});

test('a search that fills the list says it shows the newest 50, and a shorter one does not', async () => {
    const hits = Array.from({ length: 50 }, (_, i) => email(`h${i}`, 'Prize', new Date('2026-01-05T13:00:00Z')));
    const listed = () => document.body.textContent?.includes('Showing the newest 50 results');
    searchState.hits = hits;
    // A folder that happens to hold as many is no search.
    LISTS.full = hits;
    folderList.current = [...MAILBOXES, mailboxRow('full')];
    await open(`/${ME}/full`);
    expect(row(0)?.textContent).toContain('Prize');
    expect(listed()).toBe(false);
    await typeSearch('prize');
    await waitUntil(() => listed() === true, 'the line above a full list');
    await unmount();

    searchState.hits = hits.slice(1);
    await open(`/${ME}/inbox`);
    await typeSearch('prize');
    await waitUntil(() => row(0)?.textContent?.includes('Prize') === true, 'the search to replace the list');
    expect(listed()).toBe(false);
});

test('a search that fails says so, and not that it found nothing', async () => {
    searchState.error = new Error('The search is busy');
    await open(`/${ME}/inbox`);
    await typeSearch('prize');
    await waitUntil(() => row(0) === undefined, 'the search to replace the list');
    expect(document.body.textContent).toContain('The search is busy');
    expect(document.body.textContent).not.toContain('No emails found');
});

test("a search that finds nothing says so, whatever became of the folder's list", async () => {
    listError.current = new Error('The folder is busy');
    searchState.hits = [];
    await open(`/${ME}/inbox`);
    expect(document.body.textContent).toContain('The folder is busy');
    await typeSearch('prize');
    await waitUntil(
        () => document.body.textContent?.includes('No emails found') === true,
        'the search to say it found nothing',
    );
    expect(document.body.textContent).not.toContain('The folder is busy');
});

// Mod+Z, the platform's undo key, works without the opt-in, like Delete, and never in a text field, whose own undo wins.
const pressUndo = (target: Element | null) => {
    const mod = detectPlatform() === 'mac' ? { metaKey: true } : { ctrlKey: true };
    return settle(() => target?.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ...mod, bubbles: true })));
};

test('Mod+Z in the list undoes the last move', async () => {
    await open(`/${ME}/inbox`);
    moves.length = 0;
    await clickMenuItem(await menuItem(0, 'Report spam'));
    await pressUndo(row(0));
    await waitUntil(() => moves.length === 2, 'the undo to move the message back');
    expect(moves).toEqual(['Junk', 'INBOX']);
});

test('Mod+Z in the search field leaves the last move alone', async () => {
    await open(`/${ME}/inbox`);
    moves.length = 0;
    await clickMenuItem(await menuItem(0, 'Report spam'));
    await pressUndo(document.querySelector('input[placeholder="Search emails..."]'));
    expect(moves).toEqual(['Junk']);
});

const press = (key: string, shiftKey = false, target: Element = document.body) =>
    settle(() => target.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true })));
const cursorRow = () => document.querySelector('.eigen-list-item-cursor');

test.each([
    ['!', true, 'junk', 's1'],
    ['!', true, 'sent', 't1'],
    ['!', true, 'drafts', 'd1'],
    ['e', false, 'archive', 'a1'],
    [']', false, 'archive', 'a1'],
    ['[', false, 'archive', 'a1'],
])('%s where the message already is keeps it open, keeps the cursor and sends nothing', async (key, shift, box, id) => {
    settings.keyboardShortcuts = true;
    moves.length = 0;
    const page = await open(`/${ME}/${box}?mailId=${id}`);
    await press(key, shift);
    expect(page.search()).toEqual({ mailId: id });
    await settle(() => closeButton()?.click());
    await waitUntil(() => !('mailId' in page.search()), 'the message to close');
    await press('j');
    expect(cursorRow()).toBe(row(0));
    await press(key, shift);
    expect(cursorRow()).toBe(row(0));
    expect(moves).toEqual([]);
});

test('the open message shows unread in the list when the list says so, and Shift+I marks it read', async () => {
    settings.keyboardShortcuts = true;
    await open(`/${ME}/later?mailId=u1`);
    const unreadDot = () => row(0)?.querySelector('[class*="bg-(--app-current-color)"]');
    expect(unreadDot()).not.toBeNull();
    readChanges.length = 0;
    await press('I', true);
    expect(readChanges).toEqual(['u1 true']);
});

// A US keyboard types `*` with Shift, so the Shift press comes first.
const pressStar = async (target?: Element) => {
    await press('Shift', true, target);
    await press('*', true, target);
};
const selectedSubjects = () =>
    MIXED.filter((_, index) => row(index)?.classList.contains('eigen-list-item-selected')).map((e) => e.subject);

test.each([
    ['i', 'inbox'],
    ['t', 'sent'],
    ['d', 'drafts'],
])('g then %s goes to %s', async (key, box) => {
    settings.keyboardShortcuts = true;
    const page = await open(`/${ME}/mixed`);
    await press('g');
    await press(key);
    expect(page.router.state.location.pathname).toBe(`/${ME}/${box}`);
});

test.each([
    ['a', ['Read', 'Unread', 'Starred']],
    ['r', ['Read', 'Starred']],
    ['u', ['Unread']],
    ['s', ['Starred']],
    ['t', ['Read', 'Unread']],
])('* then %s selects %j, and the open message stays open, unanswered and unstarred', async (key, subjects) => {
    settings.keyboardShortcuts = true;
    readChanges.length = 0;
    const page = await open(`/${ME}/mixed?mailId=x1`);
    await pressStar();
    await press(key);
    expect(selectedSubjects()).toEqual(subjects);
    expect(page.search()).toEqual({ mailId: 'x1' });
    expect(readChanges).toEqual([]);
    await pressStar();
    await press('n');
    expect(selectedSubjects()).toEqual([]);
    // On its own the key after it is an ordinary one again.
    await press('u');
    expect(page.search()).toEqual({});
});

// Shift, held for `*`, is often still down for the letter after it.
test.each([
    ['A', ['Read', 'Unread', 'Starred']],
    ['N', []],
    ['R', ['Read', 'Starred']],
    ['U', ['Unread']],
    ['S', ['Starred']],
    ['T', ['Read', 'Unread']],
])('* then %s with Shift still down selects %j and does nothing else', async (key, subjects) => {
    settings.keyboardShortcuts = true;
    readChanges.length = 0;
    const page = await open(`/${ME}/mixed?mailId=x1`);
    // Starts from a selection none of the keys makes, so a key that does nothing shows.
    await press('k');
    await press('x');
    expect(selectedSubjects()).toEqual(['Read']);
    await pressStar();
    await press(key, true);
    expect(selectedSubjects()).toEqual(subjects);
    expect(page.search()).toEqual({ mailId: 'x1' });
    expect(readChanges).toEqual([]);
});

test('Shift+U with no * before it marks the open message unread and selects nothing', async () => {
    settings.keyboardShortcuts = true;
    readChanges.length = 0;
    await open(`/${ME}/mixed?mailId=x1`);
    await press('U', true);
    expect(readChanges).toEqual(['x1 false']);
    expect(selectedSubjects()).toEqual([]);
});

test('g i and * a typed in the search field go nowhere and select nothing', async () => {
    settings.keyboardShortcuts = true;
    const page = await open(`/${ME}/mixed`);
    const field = document.querySelector<HTMLInputElement>('input[placeholder="Search emails..."]');
    if (!field) throw new Error('no search field');
    await settle(() => field.focus());
    await press('g', false, field);
    await press('i', false, field);
    await pressStar(field);
    await press('a', false, field);
    expect(page.router.state.location.pathname).toBe(`/${ME}/mixed`);
    expect(selectedSubjects()).toEqual([]);
    // The same keys outside the field work, so it was the field that kept them.
    await settle(() => field.blur());
    await pressStar();
    await press('a');
    expect(selectedSubjects()).toEqual(['Read', 'Unread', 'Starred']);
});

// A German keyboard types `#` with a key of its own and `?` with Shift on another.
test.each([
    ['Shift', true],
    ['no Shift', false],
])('# with %s moves the row under the cursor to Trash, once', async (_, shift) => {
    settings.keyboardShortcuts = true;
    moves.length = 0;
    movedIds.length = 0;
    await open(`/${ME}/mixed`);
    // The middle row, so a key that takes a neighbor shows.
    await press('j');
    await press('j');
    await press('#', shift);
    expect(moves).toEqual(['Trash']);
    expect(movedIds).toEqual([['x2']]);
});

test('Delete on the focused list moves its row to Trash, once, with the shortcuts off', async () => {
    moves.length = 0;
    movedIds.length = 0;
    await open(`/${ME}/mixed`);
    await clickRow(1);
    const list = document.querySelector('[tabindex="0"]');
    if (!list) throw new Error('no list');
    await press('Delete', false, list);
    expect(moves).toEqual(['Trash']);
    expect(movedIds).toEqual([['x2']]);
});

test.each([
    ['#', true],
    ['Delete', false],
])('%s with two of three rows selected moves those two to Trash in one go', async (key, shift) => {
    settings.keyboardShortcuts = true;
    moves.length = 0;
    movedIds.length = 0;
    await open(`/${ME}/mixed`);
    await press('j');
    await press('x');
    await press('j');
    await press('j');
    await press('x');
    expect(selectedSubjects()).toEqual(['Read', 'Starred']);
    await press(key, shift, row(0));
    expect(moves).toEqual(['Trash']);
    expect(movedIds).toEqual([['x1', 'x3']]);
});

const messageList = () => present(document.querySelector('[tabindex="0"]'), 'the list');
const metaClickRow = (index: number) =>
    settle(() => row(index)?.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })));

test.each([
    ['Cmd-clicked on and off', () => metaClickRow(1)],
    [
        'selected with another and cleared with Esc',
        async () => {
            await metaClickRow(2);
            await press('Escape', false, messageList());
        },
    ],
])('Delete leaves a message %s alone', async (_, letGo) => {
    movedIds.length = 0;
    await open(`/${ME}/mixed`);
    await metaClickRow(1);
    expect(selectedSubjects()).toEqual(['Unread']);
    await letGo();
    expect(selectedSubjects()).toEqual([]);
    await press('Delete', false, messageList());
    expect(movedIds).toEqual([]);
    // The key works once a message is selected again.
    await metaClickRow(0);
    await press('Delete', false, messageList());
    expect(movedIds).toEqual([['x1']]);
});

test('Delete takes the message the back button opened, not the one selected before it', async () => {
    movedIds.length = 0;
    const page = await open(`/${ME}/mixed?mailId=x1`, `/${ME}/mixed`);
    await clickRow(1);
    await page.back();
    await page.back();
    expect(page.search()).toEqual({ mailId: 'x1' });
    expect(selectedSubjects()).toEqual([]);
    await press('Delete', false, messageList());
    expect(movedIds).toEqual([['x1']]);
});

// The URL as a new draft's first auto-save leaves it.
const saveNewDraft = (page: Awaited<ReturnType<typeof open>>) =>
    settle(() =>
        page.router.navigate({ to: '.', search: { mailId: 'd1', mode: 'compose' }, state: true, replace: true }),
    );

// The folder's list as a refetch or the next page brings it.
const listFull = (emails: Email[]) => {
    LISTS.full = emails;
    return arrive([...MAILBOXES, mailboxRow('full')]);
};

test.each([
    ['the next page brings', () => listFull(MIXED.slice(0, 2)), () => listFull(MIXED)],
    [
        'a cleared search brings back',
        async () => {
            searchState.hits = MIXED.slice(0, 2);
            await typeSearch('read');
            await waitUntil(() => row(2) === undefined, 'the search to hide the open message');
        },
        async () => {
            await typeSearch('');
            await waitUntil(() => row(2) !== undefined, 'the list to come back');
        },
    ],
])('a selection stays when %s the open message, and Delete takes the selection', async (_, hide, show) => {
    movedIds.length = 0;
    await listFull(MIXED);
    await open(`/${ME}/full?mailId=x3`);
    await hide();
    await metaClickRow(0);
    await metaClickRow(1);
    await show();
    expect(selectedSubjects()).toEqual(['Read', 'Unread']);
    await press('Delete', false, messageList());
    expect(movedIds).toEqual([['x1', 'x2']]);
});

test('Delete takes a message a link opened that the list lacks, not the one selected before it', async () => {
    movedIds.length = 0;
    const page = await open(`/${ME}/mixed`);
    await rightClickRow(2);
    await settle(() => page.router.navigate({ to: '.', search: { mailId: 'a1' } }));
    expect(selectedSubjects()).toEqual([]);
    await press('Delete', false, messageList());
    expect(movedIds).toEqual([['a1']]);
    // It closed, and the row selected before it was let go, so only a new selection gives the key a row.
    await press('Delete', false, messageList());
    await metaClickRow(0);
    await press('Delete', false, messageList());
    expect(movedIds).toEqual([['a1'], ['x1']]);
});

test("a new draft's first save keeps the rows selected while composing, and the menu open on them", async () => {
    const page = await open(`/${ME}/mixed`);
    await settle(() => button('Compose')?.click());
    await metaClickRow(0);
    await metaClickRow(1);
    expect(await menuItem(1, 'Archive 2 emails')).toBeDefined();
    await saveNewDraft(page);
    expect(selectedSubjects()).toEqual(['Read', 'Unread']);
    expect(offeredItems()).toContain('Archive 2 emails');
});

test('j goes on from a message a link opened before its folder loaded, not from the folder before it', async () => {
    settings.keyboardShortcuts = true;
    await listFull([]);
    const page = await open(`/${ME}/inbox`);
    await press('j');
    await settle(() => page.router.navigate({ to: `/${ME}/full`, search: { mailId: 'x2' } }));
    await listFull(MIXED);
    await settle(() => page.router.navigate({ to: '.', search: {} }));
    await press('j');
    expect(cursorSubject()).toBe('Starred');
});

const cursorSubject = () => MIXED.find(({ subject }) => cursorRow()?.textContent?.includes(subject))?.subject;
// Esc closes the menu the right-click opened, and the row stays selected.
const rightClickRow = async (index: number) => {
    await menuItem(index, 'Archive');
    await press('Escape', false, present(document.querySelector('[role="menu"]'), 'the row’s menu'));
};

test('after a right-click, [ archives that message and not the one j went to', async () => {
    settings.keyboardShortcuts = true;
    movedIds.length = 0;
    await open(`/${ME}/mixed`);
    await press('j');
    await rightClickRow(2);
    expect(cursorSubject()).toBe('Starred');
    await press('[');
    expect(movedIds).toEqual([['x3']]);
});

test('after a right-click, Enter opens that message', async () => {
    const page = await open(`/${ME}/mixed`);
    await clickRow(0);
    await rightClickRow(2);
    await press('Enter', false, present(document.querySelector('[tabindex="0"]'), 'the list'));
    expect(page.search()).toEqual({ mailId: 'x3' });
});

test('with every message selected and no cursor, the top one has the stripe and o opens it', async () => {
    settings.keyboardShortcuts = true;
    const page = await open(`/${ME}/mixed`);
    await pressStar();
    await press('a');
    expect(cursorSubject()).toBe('Read');
    await press('o');
    expect(page.search()).toEqual({ mailId: 'x1' });
});

test('x twice selects the message under the cursor and lets it go again', async () => {
    settings.keyboardShortcuts = true;
    await open(`/${ME}/mixed`);
    await press('j');
    await press('j');
    await press('x');
    expect(selectedSubjects()).toEqual(['Unread']);
    await press('x');
    expect(selectedSubjects()).toEqual([]);
    expect(cursorSubject()).toBe('Unread');
    await press('j');
    expect(cursorSubject()).toBe('Starred');
});

test('once the right-clicked message is archived, j goes on from the open one', async () => {
    settings.keyboardShortcuts = true;
    LISTS.full = MIXED;
    folderList.current = [...MAILBOXES, mailboxRow('full')];
    await open(`/${ME}/full`);
    await clickRow(1);
    await clickMenuItem(await menuItem(0, 'Archive'));
    // The page draws anew without the message, as after a refetch.
    LISTS.full = MIXED.slice(1);
    await arrive([...folderList.current]);
    await press('j');
    expect(cursorSubject()).toBe('Starred');
});

test("a new draft's first save leaves the cursor, so j goes on once it closes", async () => {
    settings.keyboardShortcuts = true;
    const page = await open(`/${ME}/mixed`);
    await press('j');
    await press('j');
    await saveNewDraft(page);
    await settle(() => page.router.navigate({ to: '.', search: {} }));
    await press('j');
    expect(cursorSubject()).toBe('Starred');
});

test.each([
    ['j and Delete take the next one', ['j', 'Delete'], 'x3'],
    ['j and # take the next one', ['j', '#'], 'x3'],
    ['j and e take the next one', ['j', 'e'], 'x3'],
    ['j and ! take the next one', ['j', '!'], 'x3'],
    ['Delete takes that message', ['Delete'], 'x2'],
    ['# takes that message', ['#'], 'x2'],
])('once a message closes, %s', async (_, keys, id) => {
    settings.keyboardShortcuts = true;
    movedIds.length = 0;
    const page = await open(`/${ME}/mixed`);
    await clickRow(1);
    await press('u');
    expect(page.search()).toEqual({});
    expect(selectedSubjects()).toEqual([]);
    expect(cursorSubject()).toBe('Unread');
    for (const key of keys) await press(key, key === '#' || key === '!', messageList());
    expect(movedIds).toEqual([[id]]);
});

test('j pressed while a message is open keeps its place once that message closes', async () => {
    settings.keyboardShortcuts = true;
    await open(`/${ME}/mixed`);
    await clickRow(0);
    await press('j');
    await settle(() => closeButton()?.click());
    expect(selectedSubjects()).toEqual([]);
    expect(cursorSubject()).toBe('Unread');
});

test('a selection made around the open message stays once it closes, and Delete takes it', async () => {
    movedIds.length = 0;
    const page = await open(`/${ME}/mixed`);
    await clickRow(0);
    await metaClickRow(2);
    await settle(() => closeButton()?.click());
    expect(page.search()).toEqual({});
    expect(selectedSubjects()).toEqual(['Read', 'Starred']);
    await press('Delete', false, messageList());
    expect(movedIds).toEqual([['x1', 'x3']]);
});

test('deleting the open message opens the next one, selected, so a second Delete takes that', async () => {
    movedIds.length = 0;
    const page = await open(`/${ME}/mixed`);
    await clickRow(0);
    await press('Delete', false, messageList());
    expect(page.search()).toEqual({ mailId: 'x2' });
    expect(selectedSubjects()).toEqual(['Unread']);
    await press('Delete', false, messageList());
    expect(movedIds).toEqual([['x1'], ['x2']]);
});

test.each([
    ['its own row, which stays', ['j', 'x', 'j', 'j'], 'Starred'],
    ['the next row, when its own goes', ['j', 'j', 'x'], 'Starred'],
    ['the row before, when its own goes and was the last', ['j', 'j', 'j', 'x'], 'Unread'],
])('after e on a selection the cursor is on %s', async (_, keys, subject) => {
    settings.keyboardShortcuts = true;
    moves.length = 0;
    await open(`/${ME}/mixed`);
    for (const key of keys) await press(key);
    await press('e');
    expect(moves).toEqual(['Archive']);
    expect(selectedSubjects()).toEqual([]);
    expect(cursorSubject()).toBe(subject);
});

test('? opens the list of shortcuts, and a second ? closes it', async () => {
    settings.keyboardShortcuts = true;
    await open(`/${ME}/inbox`);
    const title = () => document.querySelector('[role="dialog"] h2')?.textContent;
    await press('?', true);
    expect(title()).toBe('Keyboard shortcuts');
    await press('?', true);
    expect(title()).toBeUndefined();
});

test("Mark as unread and Mark as read, from the list's menu and the open message's, change just that message", async () => {
    await open(`/${ME}/inbox`);
    readChanges.length = 0;
    await clickMenuItem(await menuItem(1, 'Mark as unread'));
    await clickRow(0);
    await clickMenuItem(await kebabItem('Mark as unread'));
    expect(readChanges).toEqual(['m2 false', 'm1 false']);
    await unmount();

    await open(`/${ME}/later`);
    readChanges.length = 0;
    await clickMenuItem(await menuItem(0, 'Mark as read'));
    expect(readChanges).toEqual(['u1 true']);
});

// A colleague can mark the message unread while it is open here, and only the list hears of it.
test("the open message's menu goes by the list's row", async () => {
    LISTS.inbox = [{ ...EMAILS[0], isRead: false }, EMAILS[1]];
    try {
        await open(`/${ME}/inbox?mailId=m1`);
        expect(await kebabItem('Mark as read')).toBeDefined();
        expect(offeredItems()).not.toContain('Mark as unread');
    } finally {
        delete LISTS.inbox;
    }
});

test("on a phone the list's bar has a + that opens the composer, and on a computer the sidebar has Compose", async () => {
    const compose = () => document.querySelector('button[aria-label="Compose"]');
    await open(`/${ME}/inbox`);
    expect(compose()).toBeNull();
    await unmount();
    happyDOM.setViewport({ width: 390, height: 844 });
    try {
        const page = await open(`/${ME}/inbox`);
        await click(compose());
        expect(page.search()).toEqual({ mode: 'compose' });
    } finally {
        happyDOM.setViewport({ width: 1440, height: 900 });
    }
});
