// A draft from its list row to the server and back, over the real hooks and a server of our own that keeps drafts as
// Eigen's does: a save writes the whole draft into Drafts, wherever it was. A draft opens on what the server has, so
// nothing a colleague or another tab saved since is written over, whether or not this tab heard of it. So it waits for
// a closing save on its way, and only after one that failed does it open on what this tab typed. A draft moved or deleted while
// its composer is open takes the last edit along and stays where it went, and one dropped on its own folder keeps its
// row. A send closes its own composer, and no mail the user opened meanwhile.
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import type { QueryClient } from '@tanstack/react-query';
import { DEFAULT_APPEARANCE } from '@workspace/lib/constants/appearance';
import { mailRow } from '@workspace/lib/test/mail-row';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { DraftUpdateOptions, EmailDraft, NewDraft } from '@workspace/lib/types/mail';
import { SSEventType } from '@workspace/lib/types/sse';
import { contextMenuEvent } from '@workspace/ui/test/context-menu-event';
import { type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

// A desktop window, where the list and the composer sit side by side.
installHappyDom().happyDOM.setViewport({ width: 1440, height: 900 });

// happy-dom lays nothing out, and the virtualizer draws no row in a scroller 0 px tall.
const elementPrototype = HTMLElement.prototype;
const clientHeight = Object.getOwnPropertyDescriptor(elementPrototype, 'clientHeight');
Object.defineProperty(elementPrototype, 'clientHeight', { configurable: true, get: () => 600 });

const ME = 'a1b2'.repeat(8);
const session = { isAuthenticated: true, user: { id: ME, email: 'jan@example.org', name: 'Jan' } };
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session }));

const addressed = (address: string) => ({ value: [{ name: '', address }], text: address });

function draft(id: string, subject: string, body: string, fields: Partial<EmailDraft> = {}): EmailDraft {
    return {
        ...mailRow(id, { subject, textShort: body, isRead: true, isDraft: true, mailbox: 'Drafts' }),
        from: addressed('jan@example.org'),
        to: addressed('ada@example.com'),
        attachments: [],
        html: `<p>${body}</p>`,
        text: body,
        ...fields,
    };
}

const STAGED = { filename: 'menu.pdf', size: 1, contentType: 'application/pdf' };

// What the server holds and every request it got as `METHOD route`. A test may hold a request's answers, or have the
// server refuse it.
const server = {
    mail: new Map<string, EmailDraft>(),
    asked: [] as string[],
    held: new Map<string, (() => void)[]>(),
    refuses: new Set<string>(),
};

function put(id: string, change: Partial<EmailDraft>) {
    const email = server.mail.get(id);
    if (email) server.mail.set(id, { ...email, ...change });
}

function answer(method: string, route: string, body: string): unknown {
    if (route === 'mailboxes') {
        return [
            { path: 'INBOX', flags: ['\\Inbox'], total: 0, unread: 0 },
            { path: 'Drafts', flags: ['\\Drafts'], total: 2, unread: 0 },
            { path: 'Trash', flags: ['\\Trash'], total: 0, unread: 0 },
            { path: 'Projects', flags: [], total: 0, unread: 0 },
        ];
    }
    if (route.startsWith('mailbox/')) {
        const mailbox = route.slice('mailbox/'.length);
        const emails = [...server.mail.values()].filter((email) => email.mailbox.toLowerCase() === mailbox);
        return { emails, nextCursor: null };
    }
    // A pasted file waits under its name until a save embeds it.
    if (route === 'message/draft/attachment') return { tempId: STAGED.filename, ...STAGED };
    if (method === 'PUT' && route === 'message/draft') {
        const {
            mail,
            keepAttachments = [],
            tempAttachmentIds = [],
        }: { mail: NewDraft } & DraftUpdateOptions = JSON.parse(body);
        const id = mail.id ?? 'new-1';
        const kept = (server.mail.get(id)?.attachments ?? []).filter((part) =>
            keepAttachments.some((keep) => keep.filename === part.filename && keep.size === part.size),
        );
        const embedded = tempAttachmentIds.map(() => ({ ...STAGED, content: new Uint8Array(), index: kept.length }));
        const attachments = [...kept, ...embedded];
        const { subject = '', html = '', text = '', from, to } = mail;
        server.mail.set(id, draft(id, subject, text, { html, from, to, attachments }));
        return server.mail.get(id);
    }
    if (route === 'message/move') {
        const { ids, mailbox }: { ids: string[]; mailbox: string } = JSON.parse(body);
        for (const id of ids) put(id, { mailbox });
        return { failed: [] };
    }
    if (route === 'message/delete') {
        const { ids }: { ids: string[] } = JSON.parse(body);
        for (const id of ids) server.mail.delete(id);
        return { failed: [] };
    }
    if (route === 'message/send') {
        const { mail }: { mail: NewDraft } = JSON.parse(body);
        if (mail.id) put(mail.id, { mailbox: 'Sent', isDraft: false });
        return { failedRecipients: [] };
    }
    if (route.startsWith('message/')) return server.mail.get(route.slice('message/'.length));
    return undefined;
}

const realFetch = globalThis.fetch;
globalThis.fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
        const { pathname } = new URL(input instanceof Request ? input.url : String(input));
        if (pathname === '/p/config')
            return Response.json({ mailEnabled: true, mailDomain: 'example.org', appearance: DEFAULT_APPEARANCE });
        if (pathname === `/home/${ME}/my-teams`) return Response.json([]);
        const method = init?.method ?? 'GET';
        const route = pathname.replace(`/mail/${ME}/`, '');
        const request = `${method} ${route}`;
        server.asked.push(request);
        if (server.refuses.has(request)) return new Response('The server is busy', { status: 503 });
        const held = server.held.get(request);
        if (held) await new Promise<void>((resolve) => held.push(resolve));
        const answered = answer(method, route, String(init?.body ?? ''));
        return answered === undefined ? new Response('Not found', { status: 404 }) : Response.json(answered);
    },
    { preconnect: () => {} },
);

afterAll(() => {
    globalThis.fetch = realFetch;
    if (clientHeight) Object.defineProperty(elementPrototype, 'clientHeight', clientHeight);
    mock.module('@workspace/lib/auth', () => realAuth);
});

const { act, createElement } = await import('react');
const { useQueryClient } = await import('@tanstack/react-query');
const { handleMailSSEvent } = await import('@workspace/lib/mail');
const { createMemoryHistory, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { PreviewProvider } = await import('@workspace/ui/components/preview-provider');
const { routeTree } = await import('../../routeTree.gen');

beforeEach(() => {
    server.mail = new Map([
        ['offer', draft('offer', 'Offer', 'What Jan wrote')],
        ['lunch', draft('lunch', 'Lunch', 'Soup?')],
    ]);
    server.asked.length = 0;
    server.held.clear();
    server.refuses.clear();
});
let unmount = async () => {};
afterEach(() => unmount());

// The app's query client, which an event from the server writes to.
let queryClient: QueryClient | undefined;
function KeepQueryClient() {
    queryClient = useQueryClient();
    return null;
}
const tell = (hear: (queryClient: QueryClient) => unknown) =>
    act(async () => {
        if (!queryClient) throw new Error('no query client');
        hear(queryClient);
    });

// Every save, move, delete and send of the tab has its answer, so what they bring about has happened.
const answered = () => waitUntil(() => queryClient?.isMutating() === 0, 'the changes to settle');

async function openMailbox(mailbox = 'drafts') {
    const auth = {
        isAuthenticated: true,
        isLoading: false,
        user: { ...session.user, emailVerified: true, createdAt: new Date(0), updatedAt: new Date(0) },
        login: async () => ({ success: true }),
        logout: async () => {},
    };
    const history = createMemoryHistory({ initialEntries: [`/${ME}/${mailbox}`] });
    const router = createRouter({ routeTree, history, context: { auth } });
    await router.load();
    ({ unmount } = await renderInDocument(
        createElement(PreviewProvider, null, createElement(KeepQueryClient), createElement(RouterProvider, { router })),
    ));
    await waitUntil(() => row('Offer') !== undefined, 'the list');
    return { forward: () => act(async () => history.forward()) };
}

const hold = (request: string) => server.held.set(request, []);
async function release(request: string) {
    const held = server.held.get(request) ?? [];
    server.held.delete(request);
    await act(async () => {
        for (const resolve of held) resolve();
    });
}

const click = (target: Element | null | undefined) =>
    act(async () => {
        if (!target) throw new Error('nothing to click');
        target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
const row = (subject: string) =>
    [...document.querySelectorAll('.eigen-list-item')].find((item) => item.textContent?.includes(subject));
const button = (label: string) =>
    [...document.querySelectorAll('button')].find(
        (b) => b.textContent === label || b.getAttribute('aria-label') === label,
    );
async function menuItem(subject: string, label: string) {
    await act(async () => row(subject)?.dispatchEvent(contextMenuEvent('right-click')));
    const item = () => [...document.querySelectorAll('[role="menuitem"]')].find((i) => i.textContent === label);
    await waitUntil(() => item() !== undefined, `the menu to offer ${label}`);
    return item();
}

async function moveToFolder(subject: string, folder: string) {
    const menu = await menuItem(subject, 'Move to folder');
    await act(async () => menu?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    const item = () => [...document.querySelectorAll('[role="menuitem"]')].find((i) => i.textContent === folder);
    await waitUntil(() => item() !== undefined, `the folder ${folder}`);
    await click(item());
}
async function drag(subject: string, folder: string) {
    const carried = new Map<string, string>();
    const dataTransfer = {
        setData: (type: string, data: string) => carried.set(type, data),
        getData: (type: string) => carried.get(type) ?? '',
        get types() {
            return [...carried.keys()];
        },
    };
    const fire = (target: Element | null | undefined, name: string) =>
        act(async () => {
            if (!target) throw new Error(`nothing to ${name}`);
            const event = new Event(name, { bubbles: true, cancelable: true });
            target.dispatchEvent(Object.assign(event, { dataTransfer }));
        });
    await fire(row(subject)?.closest('[draggable="true"]'), 'dragstart');
    // A drag takes longer than a save.
    await answered();
    const target = [...document.querySelectorAll('a')].find((link) => link.textContent === folder);
    await fire(target, 'dragenter');
    await fire(target, 'drop');
}
// The confirm's button, and not the toolbar's of the same name.
async function confirmDelete() {
    const confirm = () =>
        [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === 'Delete');
    await waitUntil(() => confirm() !== undefined, 'the question');
    await click(confirm());
}

const shows = (text: string) => document.body.textContent?.includes(text) === true;
function subjectField(): HTMLInputElement | undefined {
    const element = document.getElementById('subject');
    return element instanceof HTMLInputElement ? element : undefined;
}
// What the composer's subject says, or undefined with no composer open.
const subject = () => subjectField()?.value;
const written = () => document.querySelector('[contenteditable]')?.textContent;
const composer = (showing: string) =>
    waitUntil(() => subject() === showing && written() !== undefined, `the composer to show "${showing}"`);
const closed = () => waitUntil(() => button('Close') === undefined, 'the detail column to close');
async function closeComposer() {
    await click(button('Close'));
    await closed();
    await answered();
}
async function typeSubject(text: string) {
    const field = subjectField();
    if (!field) throw new Error('no composer');
    await type(field, text);
}
async function pasteFile() {
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.assign(paste, { clipboardData: { files: [new File(['x'], STAGED.filename)], types: ['Files'] } });
    await act(async () => void subjectField()?.dispatchEvent(paste));
    await waitUntil(() => shows(STAGED.filename), 'the chip of the pasted file');
}

describe('a draft someone saved after this tab closed it', () => {
    // A colleague in a team mailbox, or the same person in another tab.
    const colleagueSaves = () =>
        server.mail.set(
            'offer',
            draft('offer', 'Offer', 'What Bob wrote', {
                from: addressed('press@example.org'),
                attachments: [
                    {
                        filename: 'quote.pdf',
                        contentType: 'application/pdf',
                        size: 3,
                        index: 0,
                        content: new Uint8Array(),
                    },
                ],
            }),
        );

    test.each<[string, (queryClient: QueryClient) => unknown]>([
        [
            'heard the event',
            (client) =>
                handleMailSSEvent(
                    {
                        type: SSEventType.MAIL_DRAFT_UPDATED,
                        ownerId: ME,
                        email: draft('offer', 'Offer', 'What Bob wrote'),
                    },
                    client,
                ),
        ],
        ['lost the stream and got it back', (client) => client.invalidateQueries()],
        ['heard nothing', () => {}],
    ])('opens as it is now, in a tab that %s', async (_what, hear) => {
        await openMailbox();
        await click(row('Offer'));
        await composer('Offer');
        await closeComposer();
        colleagueSaves();
        await tell(hear);

        hold('GET message/offer');
        await click(row('Offer'));
        await waitUntil(() => document.querySelector('[aria-label="Loading"]') !== null, 'the loading state');
        expect(subject()).toBeUndefined();
        await release('GET message/offer');
        await composer('Offer');
        expect(written()).toBe('What Bob wrote');

        await typeSubject('Our offer');
        await closeComposer();
        expect(server.mail.get('offer')).toMatchObject({
            subject: 'Our offer',
            html: '<p>What Bob wrote</p>',
            from: { value: [{ address: 'press@example.org' }] },
            attachments: [{ filename: 'quote.pdf' }],
        });
    });

    test("opens as it is now from the browser's Forward", async () => {
        const page = await openMailbox();
        await click(row('Offer'));
        await composer('Offer');
        await closeComposer();
        colleagueSaves();
        await page.forward();
        await composer('Offer');
        expect(written()).toBe('What Bob wrote');
    });

    test('opens as it is now after a forward quoted it', async () => {
        await openMailbox();
        await click(await menuItem('Offer', 'Forward'));
        await composer('FW: Offer');
        colleagueSaves();
        await click(row('Offer'));
        await composer('Offer');
        expect(written()).toBe('What Bob wrote');
    });

    test('says why it does not open, and not with the text this tab had', async () => {
        await openMailbox();
        await click(row('Offer'));
        await composer('Offer');
        await closeComposer();
        server.refuses.add('GET message/offer');
        await click(row('Offer'));
        // The query tries once more, after a second.
        await waitUntil(() => shows('The server is busy'), 'the reason');
        expect(subject()).toBeUndefined();
    });
});

// Opens the draft and leaves an edit in it that no save has sent yet.
async function editOffer(mailbox?: string) {
    await openMailbox(mailbox);
    await click(row('Offer'));
    await composer('Offer');
    await typeSubject('Our offer');
}

describe('a draft reopened after an edit', () => {
    async function typeAndClose() {
        await editOffer();
        await click(button('Close'));
        await closed();
    }

    test('waits for the closing save on its way, and then shows what was typed', async () => {
        hold('PUT message/draft');
        await typeAndClose();
        await click(row('Offer'));
        await waitUntil(() => button('Close') !== undefined, 'the detail column to open');
        expect(subject()).toBeUndefined();
        await release('PUT message/draft');
        await composer('Our offer');
    });

    test('keeps the file pasted just before its composer closed', async () => {
        await openMailbox();
        await click(row('Offer'));
        await composer('Offer');
        await pasteFile();
        hold('PUT message/draft');
        await click(button('Close'));
        await closed();
        await click(row('Offer'));
        await release('PUT message/draft');
        await composer('Offer');
        await typeSubject('Our offer');
        await closeComposer();
        expect(server.mail.get('offer')?.attachments.map((part) => part.filename)).toEqual([STAGED.filename]);
    });

    test('keeps the file of a draft left while another draft waited', async () => {
        await editOffer();
        hold('PUT message/draft');
        await click(row('Lunch'));
        await composer('Lunch');
        await pasteFile();
        await click(row('Offer'));
        await click(row('Lunch'));
        await release('PUT message/draft');
        await composer('Lunch');
        await typeSubject('Lunch at one');
        await closeComposer();
        expect(server.mail.get('lunch')?.attachments.map((part) => part.filename)).toEqual([STAGED.filename]);
    });

    test('shows what was typed though the closing save failed', async () => {
        server.refuses.add('PUT message/draft');
        await typeAndClose();
        await answered();
        await click(row('Offer'));
        await composer('Our offer');
    });
});

describe('a draft that goes while an edit in its composer is not saved yet', () => {
    test.each<[string, string, () => Promise<unknown>]>([
        ["the composer's Delete", 'Trash', () => click(button('Delete'))],
        ["the list's Delete", 'Trash', async () => click(await menuItem('Offer', 'Delete'))],
        ["the list's Archive", 'Archive', async () => click(await menuItem('Offer', 'Archive'))],
        ["the list's Move to folder", 'Projects', () => moveToFolder('Offer', 'Projects')],
    ])('by %s stays in %s, with the edit', async (_what, mailbox, go) => {
        await editOffer();
        await go();
        await closed();
        await answered();
        expect(server.mail.get('offer')).toMatchObject({ mailbox, subject: 'Our offer' });
        expect(server.asked.filter((request) => request.startsWith('PUT'))).toEqual([
            'PUT message/draft',
            'PUT message/move',
        ]);
    });

    // The sidebar moves it and leaves the composer open, as it leaves a message open.
    test('by a drop on Trash stays there, with the edit, when its composer closes', async () => {
        await editOffer();
        await drag('Offer', 'Trash');
        await answered();
        await closeComposer();
        expect(server.mail.get('offer')).toMatchObject({ mailbox: 'Trash', subject: 'Our offer' });
    });

    test('for good, from Trash, does not come back', async () => {
        put('offer', { mailbox: 'Trash' });
        await editOffer('trash');
        await click(button('Delete'));
        await confirmDelete();
        await closed();
        await answered();
        expect(server.mail.has('offer')).toBe(false);
    });

    test('waits for a save on its way', async () => {
        await editOffer();
        hold('PUT message/draft');
        await click(button('Delete'));
        await waitUntil(() => server.asked.includes('PUT message/draft'), 'the save');
        expect(server.asked).not.toContain('PUT message/move');
        await release('PUT message/draft');
        await answered();
        expect(server.mail.get('offer')).toMatchObject({ mailbox: 'Trash', subject: 'Our offer' });
    });

    test('stays in Drafts when the edit cannot be saved', async () => {
        await editOffer();
        server.refuses.add('PUT message/draft');
        await click(button('Delete'));
        await closed();
        await answered();
        expect(server.asked).toContain('PUT message/draft');
        expect(server.asked).not.toContain('PUT message/move');
        expect(row('Offer')).toBeDefined();
    });

    test('stays in Drafts with the edit when the move fails', async () => {
        await editOffer();
        server.refuses.add('PUT message/move');
        await click(button('Delete'));
        await closed();
        await answered();
        expect(server.asked).toContain('PUT message/move');
        expect(server.mail.get('offer')).toMatchObject({ mailbox: 'Drafts', subject: 'Our offer' });
    });
});

test('a draft dropped on the folder it is in keeps its row', async () => {
    await openMailbox();
    await drag('Offer', 'Drafts');
    expect(server.asked).toContain('PUT message/move');
    await drag('Lunch', 'Trash');
    await waitUntil(() => row('Lunch') === undefined, 'the row that does move to go');
    expect(row('Offer')).toBeDefined();
});

describe('a send that takes a while', () => {
    async function sendOffer() {
        await openMailbox();
        await click(row('Offer'));
        await composer('Offer');
        hold('POST message/send');
        await click(button('Send'));
        await waitUntil(() => server.asked.includes('POST message/send'), 'the send');
    }

    test('closes its composer', async () => {
        await sendOffer();
        await release('POST message/send');
        await closed();
    });

    // The server tells of the move to Sent before it answers, and then the column shows the message and no composer.
    test('closes the message it sent when the tab hears of that first', async () => {
        await sendOffer();
        put('offer', { mailbox: 'Sent', isDraft: false });
        const email = draft('offer', 'Offer', 'What Jan wrote', { mailbox: 'Sent', isDraft: false });
        await tell((client) => handleMailSSEvent({ type: SSEventType.MAIL_MOVED, ownerId: ME, email }, client));
        await waitUntil(() => subject() === undefined, 'the message in place of the composer');
        expect(button('Close')).toBeDefined();
        await release('POST message/send');
        await closed();
    });

    test('leaves the draft opened while its last edit was being saved on screen', async () => {
        await editOffer();
        hold('PUT message/draft');
        await click(button('Send'));
        await click(row('Lunch'));
        await composer('Lunch');
        await release('PUT message/draft');
        await waitUntil(() => server.mail.get('offer')?.mailbox === 'Sent', 'the send');
        await answered();
        expect(subject()).toBe('Lunch');
    });

    test('leaves the draft opened meanwhile on screen', async () => {
        await sendOffer();
        await click(row('Lunch'));
        await composer('Lunch');
        await release('POST message/send');
        await answered();
        expect(subject()).toBe('Lunch');
    });

    test('leaves a new mail started meanwhile on screen', async () => {
        await sendOffer();
        await click(button('Compose'));
        await composer('');
        await release('POST message/send');
        await answered();
        expect(subject()).toBe('');
    });
});
