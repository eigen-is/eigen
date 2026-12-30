// The accounts in the Mail app, over the real hooks and a server of our own. The URL names the account: the start page
// opens the first one's inbox, a link of before goes to the user's own mailbox, both with their search, and an owner id
// that is no account of the user's shows not found and asks for none of its mail. The sidebar's column stands from the
// start, empty until the account is known. The switcher shows for two accounts or more, with each inbox's unread count
// and a dot while another account's inbox has unread mail, and switches to an inbox. A team's account writes, replies
// and forwards as the team. Nothing of one account goes along to the next: a draft saves into its own account's Drafts
// even when the switch falls during a save, and the search, the selection, the open message, the undo and a send on its
// way stay behind. A reload of the composer waits for its saved draft, or says it is gone, and the id an auto-save
// assigns leaves the composer as it is. The command palette finds and writes mail in the account on screen. The storage
// warning, which is about the person's own, shows with their mail.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import type { QueryClient } from '@tanstack/react-query';
import type { HistoryState } from '@tanstack/react-router';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { SSEventType } from '@workspace/lib/types/sse';
import { drivePath } from '@workspace/ui/test/drive-path';
import { type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

const { happyDOM } = installHappyDom();
const DESKTOP = { width: 1440, height: 900 };

// happy-dom lays nothing out, and the virtualizer draws no row in a scroller 0 px tall.
const elementPrototype = HTMLElement.prototype;
const clientHeight = Object.getOwnPropertyDescriptor(elementPrototype, 'clientHeight');
Object.defineProperty(elementPrototype, 'clientHeight', { configurable: true, get: () => 600 });

const ME = 'a1b2'.repeat(8);
const SALES_ID = '5a1e'.repeat(8);
const SALES = `team_${SALES_ID}`;
const OTHER = `team_${'0000'.repeat(8)}`;
const SALES_TEAM = {
    id: SALES_ID,
    name: 'Sales',
    mailAddress: 'sales@example.org',
    mailAliases: [],
    members: [],
    mounts: [],
};

const session = { isAuthenticated: true, user: { id: ME, email: 'jan@example.org', name: 'Jan' } };
// A signed-out visitor in place of the session.
let signedOut = false;
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => (signedOut ? { isAuthenticated: false, user: null } : session),
}));

const message = (id: string, subject: string) => ({
    id,
    subject,
    fromShort: 'Ada',
    fromAddress: 'ada@example.com',
    toShort: '',
    toAddress: '',
    recipientsAll: '',
    textShort: '',
    date: '2026-01-05T14:30:00.000Z',
    receivedAt: '2026-01-05T14:30:00.000Z',
    isRead: true,
    isFlagged: false,
    isDraft: false,
    isReplied: false,
    hasAttachments: false,
    mailbox: 'INBOX',
    size: 1,
});

// Each inbox's unread count. An account without one fails to list its mailboxes.
const UNREAD: Record<string, number | undefined> = { [ME]: 2, [SALES]: 5 };

// What the server answers, and every request it got as `METHOD path`. A test may hold one path's answers.
const server = {
    teams: [SALES_TEAM],
    asked: [] as string[],
    saved: [] as { ownerId: string; subject: string; from: string }[],
    // The id each save named, none for a new draft.
    savedIds: [] as (string | undefined)[],
    held: new Map<string, (() => void)[]>(),
    unread: UNREAD,
    // The saved draft `draft-1`, whose message 404s without one.
    draft: undefined as object | undefined,
};
const savedDraft = (subject: string, parts: string[] = []) => ({
    ...message('draft-1', subject),
    isDraft: true,
    mailbox: 'Drafts',
    to: { value: [{ name: '', address: 'ada@example.com' }], text: 'ada@example.com' },
    attachments: parts.map((filename, index) => ({ filename, contentType: 'application/pdf', size: 1, index })),
    html: '<p>saved text</p>',
    text: 'saved text',
});
const INBOX: Record<string, { id: string; subject: string }> = {
    [ME]: { id: 'mine', subject: 'My plans' },
    [SALES]: { id: 'ours', subject: 'A quote' },
};

// Only the limit that mail, contacts and calendar share is nearly full; Drive is nearly empty.
const NEARLY_FULL = {
    homeData: { used: 9, max: 10 },
    drive: { default: { used: 1, max: 90 } },
    total: { used: 10 },
};

async function answer(method: string, path: string, query: URLSearchParams, body: string): Promise<unknown> {
    if (path === '/p/config') return { mailEnabled: true, mailDomain: 'example.org', ssoDomains: [] };
    if (path === `/home/${ME}/my-teams`) return server.teams;
    if (path === `/home/${ME}/size`) return NEARLY_FULL;
    const [, area, ownerId, ...rest] = path.split('/');
    const route = rest.join('/');
    const inbox = INBOX[ownerId];
    if (area === 'search' && inbox) {
        return { file: [], mail: query.get('sources') === 'mail' ? [message(inbox.id, `Found ${inbox.subject}`)] : [] };
    }
    if (area === 'contacts' || route === 'recent') return [];
    if (area === 'drive') return drivePath({ name: 'quote.pdf', mimeType: 'application/pdf' });
    if (area !== 'mail' || !inbox) return undefined;
    if (route === 'mailboxes') {
        const unread = server.unread[ownerId];
        if (unread === undefined) return undefined;
        // A real list always holds Sent beside the inbox, and a tab on a folder the list lacks goes to the inbox.
        return [
            { path: 'INBOX', flags: ['\\HasNoChildren', '\\Inbox'], total: 9, unread },
            { path: 'Sent', flags: ['\\HasNoChildren', '\\Sent'], total: 0, unread: 0 },
        ];
    }
    if (route.startsWith('mailbox/')) return { emails: [message(inbox.id, inbox.subject)], nextCursor: null };
    if (route === 'message/move') return { failed: [] };
    if (route === 'message/flags') return { failed: [] };
    if (route === 'message/send') return { failedRecipients: [] };
    if (method === 'PUT' && route === 'message/draft') {
        const { mail } = JSON.parse(body);
        server.saved.push({ ownerId, subject: mail.subject, from: mail.from.value[0].address });
        server.savedIds.push(mail.id);
        return { ...message('draft-1', mail.subject), isDraft: true, mailbox: 'Drafts', attachments: [] };
    }
    if (method === 'POST' && route.startsWith('message/draft/')) {
        return { tempId: 't1', filename: 'quote.pdf', size: 1, contentType: 'application/pdf' };
    }
    if (route === 'message/draft-1') return server.draft;
    if (route.startsWith('message/')) {
        return {
            ...message(route.slice(8), inbox.subject),
            from: { value: [{ name: 'Ada', address: 'ada@example.com' }], text: '' },
            to: {
                value: [
                    { name: 'Sales', address: 'Sales@example.org' },
                    { name: 'Jan', address: 'jan@example.org' },
                ],
                text: '',
            },
            attachments: [{ filename: 'quote.pdf', contentType: 'application/pdf', size: 1, index: 0, content: {} }],
            html: null,
            text: 'Hello',
        };
    }
    return undefined;
}

const realFetch = globalThis.fetch;
globalThis.fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
        const { pathname: path, searchParams } = new URL(input instanceof Request ? input.url : String(input));
        const method = init?.method ?? 'GET';
        const answered = await answer(method, path, searchParams, String(init?.body ?? ''));
        server.asked.push(`${method} ${path}`);
        const held = server.held.get(path);
        if (held) await new Promise<void>((resolve) => held.push(resolve));
        if (path === DRAFT && answered === undefined) return new Response('Not found', { status: 404 });
        return answered === undefined ? Response.json({ message: 'No' }, { status: 403 }) : Response.json(answered);
    },
    { preconnect: () => {} },
);

afterAll(() => {
    globalThis.fetch = realFetch;
    if (clientHeight) Object.defineProperty(elementPrototype, 'clientHeight', clientHeight);
    mock.module('@workspace/lib/auth', () => realAuth);
});

const { subjectFromMailAttachment } = await import('@workspace/lib/file-subject');
const { act, createElement } = await import('react');
const { toast } = await import('sonner');
const { useQueryClient } = await import('@tanstack/react-query');
const { handleMailSSEvent } = await import('@workspace/lib/mail');
const { createMemoryHistory, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { CommandPaletteProvider } = await import('@workspace/ui/components/layout/app');
const { PreviewProvider } = await import('@workspace/ui/components/preview-provider');
const { Toaster } = await import('@workspace/ui/components/sonner');
const { routeTree } = await import('../../routeTree.gen');

let unmount = async () => {};
beforeEach(() => {
    session.user = { id: ME, email: 'jan@example.org', name: 'Jan' };
    server.teams = [SALES_TEAM];
    server.asked.length = 0;
    server.saved.length = 0;
    server.savedIds.length = 0;
    server.draft = undefined;
    server.held.clear();
    server.unread = { ...UNREAD };
    signedOut = false;
    happyDOM.setViewport(DESKTOP);
});
afterEach(async () => {
    await unmount();
    // Sonner keeps a toast past its Toaster and shows it in the next one, such as a move's Undo.
    toast.dismiss();
});

// The app's query client, which an event from the server writes to.
let queryClient: QueryClient | undefined;
function KeepQueryClient() {
    queryClient = useQueryClient();
    return null;
}

async function open(url: string, state?: HistoryState) {
    const auth = {
        isAuthenticated: true,
        isLoading: false,
        user: { ...session.user, emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
        login: async () => ({ success: true }),
        logout: async () => {},
    };
    const history = createMemoryHistory({ initialEntries: [url] });
    // As a reload finds it: the browser keeps an entry's state with its URL.
    if (state) history.replace(url, state);
    const router = createRouter({ routeTree, history, context: { auth } });
    await router.load();
    ({ unmount } = await renderInDocument(
        createElement(
            PreviewProvider,
            null,
            createElement(KeepQueryClient),
            createElement(Toaster),
            createElement(CommandPaletteProvider, null, createElement(RouterProvider, { router })),
        ),
    ));
    return {
        href: () => router.state.location.href,
        goTo: (ownerId: string) =>
            act(async () => {
                await router.navigate({ to: '/$ownerId/$mailbox', params: { ownerId, mailbox: 'inbox' } });
            }),
        back: () =>
            act(async () => {
                history.back();
                await new Promise((resolve) => setTimeout(resolve, 20));
            }),
    };
}

const shows = (text: string) => document.body.textContent?.includes(text) === true;
const showing = (text: string) => waitUntil(() => shows(text), `"${text}" on screen`);
// The message's text is in a closed shadow root, so its pane stands for it.
const isReading = () => document.querySelector('[data-document="email-detail"]') !== null;
const mailAskedOf = (ownerId: string) => server.asked.filter((request) => request.includes(`/mail/${ownerId}/`));
const release = (path: string) =>
    act(async () => {
        const held = server.held.get(path) ?? [];
        server.held.delete(path);
        for (const resolve of held) resolve();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
const hold = (path: string) => server.held.set(path, []);

const switcher = () => document.querySelector<HTMLButtonElement>('button[aria-label^="Account: "]');
const options = () => [...document.querySelectorAll('[role="menuitemradio"]')];
async function openSwitcher() {
    await waitUntil(() => switcher() !== null, 'the account switcher');
    await act(async () => {
        switcher()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
}
const click = (target: Element | null | undefined) =>
    act(async () => {
        target?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
const button = (label: string) =>
    [...document.querySelectorAll('button')].find(
        (b) => b.textContent === label || b.getAttribute('aria-label') === label,
    );
function field(id: string): HTMLInputElement {
    const element = document.getElementById(id);
    if (!(element instanceof HTMLInputElement)) throw new Error(`no ${id} field`);
    return element;
}

test('the start page opens the inbox of the own account and keeps its search', async () => {
    const page = await open('/?mailId=mine&q=plans');
    await waitUntil(() => page.href() === `/${ME}/inbox?mailId=mine&q=plans`, 'the own inbox');
    await waitUntil(isReading, 'the open message');
});

test.each([
    ['/box/sent?mailId=mine&q=plans', `/${ME}/sent?mailId=mine&q=plans`],
    ['/box/inbox?mode=compose&to=ada%40example.com', `/${ME}/inbox?mode=compose&to=ada%40example.com`],
    ['/box/Clients.Acme', `/${ME}/Clients.Acme`],
])('a link of before, %s, goes to the own mailbox with its search', async (before, after) => {
    const page = await open(before);
    expect(page.href()).toBe(after);
});

test("someone with only a team's mailbox opens on it", async () => {
    session.user = { ...session.user, email: 'jan@elsewhere.example' };
    const page = await open('/');
    await waitUntil(() => page.href() === `/${SALES}/inbox`, "the team's inbox");
    await showing('A quote');
    expect(switcher()).toBeNull();
    expect(mailAskedOf(ME)).toEqual([]);
});

test("an address in a team's message opens the team's composer, also for someone with only that mailbox", async () => {
    session.user = { ...session.user, email: 'jan@elsewhere.example' };
    await open(`/${SALES}/inbox?mailId=ours`);
    await waitUntil(isReading, 'the open message');
    await click([...document.querySelectorAll('button')].find((b) => b.textContent?.startsWith('To: ')));
    const from = document.querySelector('[data-slot="popover-content"] a');
    expect(from?.getAttribute('href')).toEndWith(`/${SALES}/inbox?mode=compose&to=ada%40example.com`);
});

test('an owner id that is no account of the user shows not found and asks for none of its mail', async () => {
    await open(`/${OTHER}/inbox?mailId=mine`);
    await showing('This page could not be found.');
    expect(mailAskedOf(OTHER)).toEqual([]);
    expect(shows('My plans')).toBe(false);
});

test("a team's page waits for the teams, and shows no notice and no own mail meanwhile", async () => {
    hold(`/home/${ME}/my-teams`);
    await open(`/${SALES}/inbox`);
    await waitUntil(() => document.querySelector('[aria-label="Loading"]') !== null, 'the loading state');
    expect(shows('could not be found')).toBe(false);
    expect(mailAskedOf(ME)).toEqual([]);
    await release(`/home/${ME}/my-teams`);
    await showing('A quote');
});

const sidebar = () => document.querySelector('.app-sidebar');

test.each([
    ['their own mailbox', `/${ME}/inbox`, 'jan@example.org', 'My plans'],
    ["a team's mailbox", `/${SALES}/inbox`, 'jan@elsewhere.example', 'A quote'],
])("while the accounts load, the sidebar's column already stands beside %s", async (_which, url, email, mail) => {
    session.user = { ...session.user, email };
    hold('/p/config');
    hold(`/home/${ME}/my-teams`);
    await open(url);
    expect(sidebar()?.childElementCount).toBe(0);
    const column = sidebar();
    await release('/p/config');
    await release(`/home/${ME}/my-teams`);
    await showing(mail);
    expect(sidebar()).toBe(column);
    expect(column?.textContent).toContain('Inbox');
});

test('someone without a mailbox has no sidebar once that is known', async () => {
    session.user = { ...session.user, email: 'jan@elsewhere.example' };
    server.teams = [];
    await open('/');
    await showing('keeps no mailbox');
    expect(sidebar()).toBeNull();
});

test('a signed-out visitor gets no column while the config loads', async () => {
    signedOut = true;
    hold('/p/config');
    await open('/');
    expect(document.querySelector('[aria-label="Loading"]')).not.toBeNull();
    expect(sidebar()).toBeNull();
    await release('/p/config');
});

test('on a phone the waiting column stays out of sight', async () => {
    happyDOM.setViewport({ width: 390, height: 844 });
    hold(`/home/${ME}/my-teams`);
    await open(`/${SALES}/inbox`);
    expect(sidebar()?.classList.contains('hidden')).toBe(true);
    expect(document.querySelector('main')?.classList.contains('hidden')).toBe(false);
    await release(`/home/${ME}/my-teams`);
});

test('one account shows no switcher', async () => {
    server.teams = [];
    await open(`/${ME}/inbox`);
    await showing('My plans');
    expect(switcher()).toBeNull();
    expect(server.asked.filter((request) => request.endsWith('/mailboxes'))).toEqual([`GET /mail/${ME}/mailboxes`]);
});

const dot = () => switcher()?.querySelector('.bg-destructive') ?? null;
const UNREAD_ELSEWHERE = 'unread mail in another mailbox';

test.each([
    ['full', DESKTOP],
    ['condensed', { width: 900, height: 900 }],
])('the %s switcher has a dot, and says so, while another account has unread mail', async (_sidebar, viewport) => {
    happyDOM.setViewport(viewport);
    await open(`/${ME}/inbox`);
    await waitUntil(() => dot() !== null, 'the dot');
    expect(switcher()?.getAttribute('aria-label')).toBe(`Account: Jan, jan@example.org, ${UNREAD_ELSEWHERE}`);
});

test("the dot leaves out the account on screen, and follows the other's events", async () => {
    server.unread[SALES] = 0;
    await open(`/${ME}/inbox`);
    await waitUntil(() => shows('Inbox (2)') && server.asked.includes(`GET /mail/${SALES}/mailboxes`), 'the counts');
    expect(dot()).toBeNull();
    expect(switcher()?.getAttribute('aria-label')).toBe('Account: Jan, jan@example.org');

    server.unread[SALES] = 1;
    await act(async () => {
        if (!queryClient) throw new Error('no query client');
        handleMailSSEvent({ type: SSEventType.MAIL_ACCOUNT_CHANGED, ownerId: SALES }, queryClient);
    });
    await waitUntil(() => dot() !== null, 'the dot');
});

test("another account's count that fails to load shows no dot and no error", async () => {
    server.unread[SALES] = undefined;
    await open(`/${ME}/inbox`);
    const asked = () => server.asked.filter((request) => request === `GET /mail/${SALES}/mailboxes`).length;
    // The second try comes after a second.
    await waitUntil(() => asked() === 2, 'the count to fail twice');
    await showing('My plans');
    expect(dot()).toBeNull();
    expect(document.querySelector('[data-sonner-toast]')?.textContent).toBeUndefined();
});

test('the switcher lists each account with its address and unread count, and opens its inbox', async () => {
    const page = await open(`/${ME}/sent?q=plans`);
    await openSwitcher();
    await waitUntil(() => options().some((o) => o.textContent?.includes('5 unread')), "the team's count");
    expect(options().map((option) => option.textContent)).toEqual([
        'Jan2 unreadjan@example.org',
        'Sales5 unreadsales@example.org',
    ]);
    expect(options().map((option) => option.getAttribute('aria-checked'))).toEqual(['true', 'false']);

    await click(options()[1]);
    await waitUntil(() => page.href() === `/${SALES}/inbox`, "the team's inbox");
    expect(switcher()?.textContent).toContain('sales@example.org');
    await showing('A quote');
    await page.back();
    expect(page.href()).toBe(`/${ME}/sent?q=plans`);
    expect(switcher()?.textContent).toContain('jan@example.org');
});

test("the storage warning shows with the own mailbox, and not with a team's", async () => {
    const page = await open(`/${ME}/inbox`);
    await showing('Storage');
    await page.goTo(SALES);
    await showing('A quote');
    expect(shows('Storage')).toBe(false);
});

test('after a switch the keyboard is in the message list, not lost with the old sidebar', async () => {
    await open(`/${ME}/inbox`);
    await showing('My plans');
    await act(async () => switcher()?.focus());
    await openSwitcher();
    await waitUntil(() => options().length === 2, 'the accounts');
    // Longer than the list waits before it takes the focus.
    hold(`/mail/${SALES}/mailbox/inbox`);
    await click(options()[1]);
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
    await release(`/mail/${SALES}/mailbox/inbox`);
    await showing('A quote');
    const list = () => document.querySelector('.eigen-list-item')?.closest('[tabindex="0"]');
    await waitUntil(() => document.activeElement === list(), 'the list to take the focus');
});

test("the composer writes from the team's name and address", async () => {
    await open(`/${SALES}/inbox?mode=compose`);
    await waitUntil(() => document.getElementById('from') !== null, 'the composer');
    expect(field('from').value).toBe('Sales <sales@example.org>');
    await type(field('subject'), 'Our offer');
    await unmount();
    await waitUntil(() => server.saved.length === 1, 'the closing save');
    expect(server.saved).toEqual([{ ownerId: SALES, subject: 'Our offer', from: 'sales@example.org' }]);
});

test("reply all leaves out the team's address and keeps the person's", async () => {
    await open(`/${SALES}/inbox?mailId=ours`);
    await waitUntil(isReading, 'the open message');
    await click(button('Reply all'));
    await waitUntil(() => document.getElementById('to') !== null, 'the composer');
    expect(field('to').value).toBe('Ada <ada@example.com>, Jan <jan@example.org>');
    expect(field('from').value).toBe('Sales <sales@example.org>');
});

test("a forward and a chip read the attachment from the team's mailbox", async () => {
    await open(`/${SALES}/inbox?mailId=ours`);
    await showing('quote.pdf');
    const chip = document.querySelector(`[href*="/mail/${SALES}/message/ours/attachment/0/"]`);
    expect(chip).not.toBeNull();
    await click(button('Forward'));
    const part = `GET /mail/${SALES}/message/ours/attachment/0/quote.pdf`;
    await waitUntil(() => server.asked.includes(part), 'the forward to fetch the attachment');
    await waitUntil(() => document.getElementById('from') !== null && shows('quote.pdf'), 'the forwarded chip');
    // The count behind the switcher's dot is all the own mailbox is asked for.
    expect(mailAskedOf(ME)).toEqual([`GET /mail/${ME}/mailboxes`]);
});

test('Send is disabled while a forward still fetches its attachment, and a closed composer leaves the next one free', async () => {
    const page = await open(`/${ME}/inbox?mailId=mine`);
    await showing('quote.pdf');
    const part = `/mail/${ME}/message/mine/attachment/0/quote.pdf`;
    hold(part);
    await click(button('Forward'));
    await showing('Attaching...');
    expect(button('Send')?.disabled).toBe(true);

    await click(button('Compose'));
    await waitUntil(() => document.getElementById('subject') !== null && !shows('Attaching...'), 'the new mail');
    expect(button('Send')?.disabled).toBe(false);
    await page.back();
    await release(part);
});

test('Send is disabled until the Drive file that opened the composer is attached', async () => {
    const file = `/drive/${ME}/default/path/menu`;
    hold(file);
    const page = await open(`/${ME}/inbox?mode=compose&to=ada%40example.com&attach=${ME}/default/menu`);
    await showing('Attaching...');
    expect(button('Send')?.disabled).toBe(true);
    await release(file);
    await waitUntil(() => button('Send')?.disabled === false, 'Send to be free');
    expect(shows('quote.pdf')).toBe(true);
    expect(page.href()).not.toContain('attach=');
});

test("a draft typed on while a save runs lands in its own account's Drafts after a switch", async () => {
    const page = await open(`/${ME}/inbox?mode=compose`);
    await waitUntil(() => document.getElementById('subject') !== null, 'the composer');
    hold(`/mail/${ME}/message/draft`);
    await type(field('subject'), 'Private');
    await waitUntilSlow(() => server.saved.length === 1, 'the auto-save');
    await type(field('subject'), 'Private salary');
    await page.goTo(SALES);
    await showing('A quote');
    await release(`/mail/${ME}/message/draft`);
    await waitUntil(() => server.saved.length === 2, 'the closing save');
    expect(server.saved).toEqual([
        { ownerId: ME, subject: 'Private', from: 'jan@example.org' },
        { ownerId: ME, subject: 'Private salary', from: 'jan@example.org' },
    ]);
    // The answer's id must not bring the composer back.
    expect(page.href()).toBe(`/${SALES}/inbox`);
});

const DRAFT = `/mail/${ME}/message/draft-1`;
const reloadOnDraft = (state?: HistoryState) => open(`/${ME}/inbox?mode=compose&mailId=draft-1`, state);

test('a reload of the composer waits for its draft, shows its text and files, and saves on into it', async () => {
    server.draft = savedDraft('Our offer', ['quote.pdf']);
    hold(DRAFT);
    await reloadOnDraft();
    await waitUntil(() => document.querySelector('[aria-label="Loading"]') !== null, 'the loading state');
    expect(document.getElementById('subject')).toBeNull();
    expect(button('Send')).toBeUndefined();

    await release(DRAFT);
    await waitUntil(() => document.getElementById('subject') !== null, 'the composer');
    expect(field('subject').value).toBe('Our offer');
    expect(field('to').value).toBe('ada@example.com');
    await showing('saved text');
    expect(shows('quote.pdf')).toBe(true);
    await type(field('subject'), 'Our best offer');
    await unmount();
    await waitUntil(() => server.saved.length === 1, 'the closing save');
    expect(server.savedIds).toEqual(['draft-1']);
});

test('a reload of a reply shows what was saved, not the quote it opened with', async () => {
    server.draft = savedDraft('RE: Plans, edited');
    await reloadOnDraft({ prefillDraft: { subject: 'RE: Plans', html: '<p>the quote</p>' }, composeSessionKey: 'k1' });
    await waitUntil(() => document.getElementById('subject') !== null, 'the composer');
    expect(field('subject').value).toBe('RE: Plans, edited');
    await showing('saved text');
    expect(shows('the quote')).toBe(false);
});

// The first save of a forward can run while its parts still upload, so the saved draft may hold none of them yet.
test.each([
    ['lacks the part attaches it', [], 1],
    ['holds the part fetches nothing', ['quote.pdf'], 0],
])('a reload of a forward whose draft %s', async (_what, parts, fetches) => {
    server.draft = savedDraft('FW: Plans', parts);
    const part = { filename: 'quote.pdf', contentType: 'application/pdf', size: 1 };
    await reloadOnDraft({ forwardedParts: [subjectFromMailAttachment(ME, 'mine', 0, part)], composeSessionKey: 'k1' });
    await showing('quote.pdf');
    const fetched = server.asked.filter((r) => r === `GET /mail/${ME}/message/mine/attachment/0/quote.pdf`);
    expect(fetched).toHaveLength(fetches);
});

test('a reload keeps the Drive file that opened the composer until the draft is there to take it', async () => {
    server.draft = savedDraft('Our offer');
    hold(DRAFT);
    await open(`/${ME}/inbox?mode=compose&mailId=draft-1&attach=${ME}/default/quote`);
    await waitUntil(() => server.asked.includes(`GET /drive/${ME}/default/path/quote`), 'the file to be asked for');
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    await release(DRAFT);
    await showing('quote.pdf');
});

test('a reload of a composer whose draft is gone says so, instead of opening an empty one', async () => {
    await reloadOnDraft();
    await waitUntilSlow(() => shows('Email not found'), 'the notice');
    expect(document.getElementById('subject')).toBeNull();
    expect(button('Send')).toBeUndefined();
});

test('the id the first auto-save assigns keeps the composer as it is, with no loading state', async () => {
    const page = await open(`/${ME}/inbox?mode=compose`);
    await waitUntil(() => document.getElementById('subject') !== null, 'the composer');
    const subject = field('subject');
    await type(subject, 'Hi');
    hold(DRAFT);
    await waitUntilSlow(() => page.href().includes('mailId=draft-1'), 'the id in the URL');
    expect(document.getElementById('subject')).toBe(subject);
    expect(document.querySelector('[aria-label="Loading"]')).toBeNull();
});

test('the search, the selection, the open message and the undo stay behind in their account', async () => {
    const page = await open(`/${ME}/inbox`);
    await showing('My plans');
    const row = () => document.querySelector('.eigen-list-item');
    await click(row());
    await waitUntil(isReading, 'the open message');
    await click(button('Archive'));
    await waitUntil(() => server.asked.includes(`PUT /mail/${ME}/message/move`), 'the move');
    const search = document.querySelector('input[placeholder="Search emails..."]');
    if (!(search instanceof HTMLInputElement)) throw new Error('no search field');
    await type(search, 'plans');
    await showing('Found My plans');

    await page.goTo(SALES);
    await showing('A quote');
    expect(document.querySelector<HTMLInputElement>('input[placeholder="Search emails..."]')?.value).toBe('');
    expect(shows('Found')).toBe(false);
    expect(isReading()).toBe(false);
    expect(document.querySelector('[aria-selected="true"]')).toBeNull();
    expect(server.asked.some((request) => request.includes(`/search/${SALES}`))).toBe(false);

    const moves = () => server.asked.filter((request) => request.endsWith('/message/move'));
    await act(async () => {
        row()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
        row()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(moves()).toEqual([`PUT /mail/${ME}/message/move`]);
});

test('a send that ends after a switch leaves the account on screen alone', async () => {
    const page = await open(`/${ME}/inbox?mode=compose&to=ada%40example.com`);
    await waitUntil(() => document.getElementById('subject') !== null, 'the composer');
    await type(field('subject'), 'Hi');
    hold(`/mail/${ME}/message/send`);
    await act(async () => {
        document.querySelector('#draft-form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await waitUntil(() => server.asked.includes(`POST /mail/${ME}/message/send`), 'the send');
    await page.goTo(SALES);
    await release(`/mail/${ME}/message/send`);
    await showing('A quote');
    expect(page.href()).toBe(`/${SALES}/inbox`);
});

test.each(['Reply', 'Reply all', 'Forward'])('a %s whose message loads after a switch opens nothing', async (label) => {
    const page = await open(`/${ME}/inbox`);
    await showing('My plans');
    hold(`/mail/${ME}/message/mine`);
    await act(async () => {
        document
            .querySelector('.eigen-list-item')
            ?.dispatchEvent(
                new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
            );
    });
    const item = () => [...document.querySelectorAll('[role="menuitem"]')].find((i) => i.textContent === label);
    await waitUntil(() => item() !== undefined, `the menu to offer ${label}`);
    await click(item());
    await waitUntil(() => server.asked.includes(`GET /mail/${ME}/message/mine`), 'the message to be asked for');
    await page.goTo(SALES);
    await showing('A quote');
    await release(`/mail/${ME}/message/mine`);
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(page.href()).toBe(`/${SALES}/inbox`);
});

const paletteRows = () => [...document.querySelectorAll('[cmdk-item]')].map((row) => row.textContent ?? '');
const paletteShows = (text: string) => paletteRows().some((row) => row.includes(text));
async function typeInPalette(text: string) {
    await act(async () => {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true, ctrlKey: true }));
    });
    const input = document.querySelector('[cmdk-input]');
    if (!(input instanceof HTMLInputElement)) throw new Error('no palette');
    await type(input, text);
}

test("the palette finds the mail of the account on screen, for someone with only a team's mailbox too", async () => {
    session.user = { ...session.user, email: 'jan@elsewhere.example' };
    await open(`/${SALES}/inbox`);
    await showing('A quote');
    await typeInPalette('found');
    await waitUntil(() => paletteShows('Found A quote'), "the team's mail in the palette");
    expect(paletteShows('Found My plans')).toBe(false);
});

test("the palette's Mail to opens the composer of the account on screen", async () => {
    await open(`/${SALES}/inbox`);
    await showing('A quote');
    await typeInPalette('ada@example.com');
    await waitUntil(() => paletteShows('Mail to ada@example.com'), 'the Mail to row');
    await click(document.querySelector('[cmdk-item]'));
    expect(window.location.href).toEndWith(`/${SALES}/inbox?mode=compose&to=ada%40example.com`);
});

test.each([
    ['uses the own mailbox', 'jan@example.org', true],
    ['offers no mail to someone without one', 'jan@elsewhere.example', false],
])('with no account on screen the palette %s', async (_what, email, offered) => {
    session.user = { ...session.user, email };
    await open(`/${OTHER}/inbox`);
    await showing('This page could not be found.');
    await typeInPalette('ada@example.com');
    expect(paletteShows('Mail to ada@example.com')).toBe(offered);
    await click(document.querySelector('[cmdk-item]'));
    if (offered) expect(window.location.href).toEndWith(`/${ME}/inbox?mode=compose&to=ada%40example.com`);
});

test('a switch under the open palette drops the hits of the account left behind', async () => {
    const page = await open(`/${SALES}/inbox`);
    await showing('A quote');
    await typeInPalette('found');
    await waitUntil(() => paletteShows('Found A quote'), "the team's mail in the palette");
    hold(`/search/${ME}`);
    await page.goTo(ME);
    expect(paletteShows('Found A quote')).toBe(false);
    await release(`/search/${ME}`);
    await waitUntil(() => paletteShows('Found My plans'), 'the own mail in the palette');
});

// The auto-save waits 2.5 seconds, longer than waitUntil does.
async function waitUntilSlow(holds: () => boolean, what: string): Promise<void> {
    await act(() => new Promise((resolve) => setTimeout(resolve, 2_600)));
    await waitUntil(holds, what);
}
