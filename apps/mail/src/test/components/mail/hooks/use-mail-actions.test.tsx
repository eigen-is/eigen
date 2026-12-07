// A forward's parts ride in history state until a saved draft holds them all. The first save can run while one
// still uploads, so its URL rewrite keeps them, and a reload before the next save attaches them again. A permanent
// delete that fails for some emails keeps the dialog open on exactly those, beside the toasts their failures showed,
// and one the server refuses for every email closes on the emails it showed. Report spam moves to Spam and Not spam
// to the inbox, and their undo moves the message back; our own Sent and Drafts are never reported. Deleting the open
// or cursored message can be undone at once, and a move or delete the server fails leaves nothing to undo.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import type { QueryClient } from '@tanstack/react-query';
import type { NavigateOptions } from '@tanstack/react-router';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { FileSubject } from '@workspace/lib/types/file-subject';
import type { Email } from '@workspace/lib/types/mail';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const { act, createElement, useState } = await import('react');
const realRouter = await import('@tanstack/react-router');
const realRoute = await import('../../../../routes/_auth.$filterType.$filterId');

const navigations: NavigateOptions[] = [];
const navigate = async (options: NavigateOptions) => {
    navigations.push(options);
};
// No entry here is a detail's own push, so a close replaces.
const router = { history: { location: { state: {} } } };
const params = { filterType: 'mailbox', filterId: 'INBOX' };
mock.module('@tanstack/react-router', () => ({
    ...realRouter,
    useNavigate: () => navigate,
    useRouter: () => router,
    useMatch: () => ({ params, search: {} }),
}));
mock.module('../../../../routes/_auth.$filterType.$filterId', () => ({
    ...realRoute,
    Route: { fullPath: realRoute.Route.fullPath, useParams: () => params, useSearch: () => ({}) },
}));

// A signed-in user, so the actions can look a message up by its id.
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => ({ user: { id: 'u1' } }) }));

// The server holds a message in the inbox, in Spam, in Trash, in Sent and in Drafts, records each plain move's body and fails every move
// of broken1, and deletes every message but m2, which fails, and m3, which is already gone.
const STORED: Record<string, Email> = {
    inbox1: message('inbox1', 'INBOX'),
    junk1: message('junk1', 'Junk'),
    trash1: message('trash1', 'Trash'),
    sent1: message('sent1', 'Sent'),
    drafts1: message('drafts1', 'Drafts'),
    broken1: message('broken1', 'INBOX'),
};
const moves: unknown[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'PUT' && url.endsWith('/message/move-to-trash')) {
            const { messageId } = JSON.parse(String(init.body));
            return messageId === 'broken1' ? new Response('Boom', { status: 500 }) : new Response('{}');
        }
        if (init?.method === 'PUT' && url.endsWith('/message/move')) {
            const move = JSON.parse(String(init.body));
            moves.push(move);
            return move.messageId === 'broken1' ? new Response('Boom', { status: 500 }) : new Response('{}');
        }
        const stored = STORED[url.split('/').at(-1) ?? ''];
        if (init?.method === 'GET' && stored) return Response.json(stored);
        if (init?.method !== 'DELETE' || !url.includes('/message/')) throw new TypeError('A hook test has no network');
        if (url.endsWith('/message/m3')) return new Response('Gone', { status: 404 });
        return url.endsWith('/message/m2') ? new Response('Boom', { status: 500 }) : new Response('{}');
    },
    { preconnect: () => {} },
);

afterAll(() => {
    globalThis.fetch = realFetch;
    mock.module('@tanstack/react-router', () => realRouter);
    mock.module('../../../../routes/_auth.$filterType.$filterId', () => realRoute);
    mock.module('@workspace/lib/auth', () => realAuth);
});

const { AuthProvider } = await import('@workspace/lib/auth');
const { useQueryClient } = await import('@tanstack/react-query');
const { useMailActions } = await import('../../../../components/mail/hooks/use-mail-actions');
const { ConfirmDialog } = await import('@workspace/ui/components/confirm-dialog');

let unmount = async () => {};
afterEach(() => unmount());

const part: FileSubject = {
    mail: { ownerId: 'u1', messageId: 'm1', index: 0 },
    part: { filename: 'menu.pdf', contentType: 'application/pdf', size: 10 },
    attachment: true,
};

// The query client the last render used, so a test can wait until its mutations have settled.
let client: QueryClient | undefined;

async function renderActions() {
    navigations.length = 0;
    const seen: { actions?: ReturnType<typeof useMailActions> } = {};
    function Probe() {
        seen.actions = useMailActions();
        client = useQueryClient();
        return null;
    }
    ({ unmount } = await renderInDocument(createElement(AuthProvider, null, createElement(Probe))));
    if (!seen.actions) throw new Error('the actions never rendered');
    return seen.actions;
}

test("the first save's URL rewrite keeps the forwarded parts and the compose session", async () => {
    (await renderActions()).handleDraftIdAssigned('draft-1');

    const { state, search } = navigations[0] ?? {};
    expect(typeof search === 'function' ? search({}) : search).toEqual({ mailId: 'draft-1', mode: 'compose' });
    expect(state).toBe(true);
});

test('a saved draft that holds the forwarded parts drops them and keeps the compose session', async () => {
    (await renderActions()).handleForwardedPartsSaved();

    const { state, search } = navigations[0] ?? {};
    expect(search).toBe(true);
    if (typeof state !== 'function') throw new Error('the rewrite must update the history state, not replace it');
    const after = state({ __TSR_index: 0, forwardedParts: [part], composeSessionKey: 'session-1' });
    expect(after.forwardedParts).toBeUndefined();
    expect(after.composeSessionKey).toBe('session-1');
});

function message(id: string, mailbox: string): Email {
    return {
        id,
        filename: `${id}.eml`,
        subject: id,
        fromShort: 'Alice',
        fromAddress: 'alice@test.eigen.is',
        toShort: 'Bob',
        toAddress: 'bob@test.eigen.is',
        recipientsAll: 'bob@test.eigen.is',
        textShort: '',
        date: new Date('2026-09-15T10:00:00Z'),
        receivedAt: new Date('2026-09-15T10:00:00Z'),
        isRead: true,
        isFlagged: false,
        isDraft: false,
        isReplied: false,
        hasAttachments: false,
        mailbox,
        size: 100,
        attachments: [],
        html: null,
    };
}

test('a permanent delete that fails for one email keeps the dialog open on what may succeed, quietly, and drops what was refused', async () => {
    const onOpenChange = mock((_open: boolean) => {});
    const seen: { pending: Email[] } = { pending: [] };
    function Route() {
        const actions = useMailActions();
        const [pending, setPending] = useState([
            message('m3', 'Trash'),
            message('m1', 'Trash'),
            message('m2', 'Trash'),
        ]);
        seen.pending = pending;
        return createElement(ConfirmDialog, {
            open: true,
            onOpenChange,
            title: 'Delete 3 emails',
            description: 'Are you sure?',
            onConfirm: () => actions.confirmDeleteEmails(pending, setPending),
            confirmText: 'Delete',
        });
    }
    ({ unmount } = await renderInDocument(createElement(AuthProvider, null, createElement(Route))));
    const del = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === 'Delete');
    if (!del) throw new Error('no Delete button');

    // bun fails a test on an unhandled rejection, which is what a click leaves when the dialog rethrows its error.
    await act(async () => {
        del.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(seen.pending.map((e) => e.id)).toEqual(['m2']);
    expect(onOpenChange).not.toHaveBeenCalled();
});

test('a permanent delete the server refuses for every email closes the dialog on the emails it showed', async () => {
    const onOpenChange = mock((_open: boolean) => {});
    const seen: { pending: Email[] } = { pending: [] };
    function Route() {
        const actions = useMailActions();
        const [pending, setPending] = useState([message('m3', 'Trash')]);
        seen.pending = pending;
        return createElement(ConfirmDialog, {
            open: true,
            onOpenChange,
            title: 'Delete email',
            description: 'Are you sure?',
            onConfirm: () => actions.confirmDeleteEmails(pending, setPending),
            confirmText: 'Delete',
        });
    }
    ({ unmount } = await renderInDocument(createElement(AuthProvider, null, createElement(Route))));
    const del = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === 'Delete');
    if (!del) throw new Error('no Delete button');

    await act(async () => {
        del.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(seen.pending.map((e) => e.id)).toEqual(['m3']);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

// Runs an action and its undo, and returns the moves the server was sent.
async function movesOf(act1: (actions: ReturnType<typeof useMailActions>) => Promise<void>) {
    const actions = await renderActions();
    moves.length = 0;
    const settle = async (run: () => Promise<void>) => {
        await act(run);
        await waitUntil(() => client?.isMutating() === 0, 'the moves to settle');
    };
    await settle(() => act1(actions));
    await settle(() => actions.undoLast());
    return moves;
}

test('Report spam on a selection moves to Junk, and its undo moves it back', async () => {
    expect(await movesOf((actions) => actions.handleReportSpamByIds(['inbox1']))).toEqual([
        { messageId: 'inbox1', targetMailbox: 'Junk' },
        { messageId: 'inbox1', targetMailbox: 'INBOX' },
    ]);
});

test('Report spam on the open message moves to Junk, and its undo moves it back', async () => {
    expect(await movesOf((actions) => actions.moveEmailByIdOnly('inbox1', 'spam'))).toEqual([
        { messageId: 'inbox1', targetMailbox: 'Junk' },
        { messageId: 'inbox1', targetMailbox: 'INBOX' },
    ]);
});

test('Not spam on a selection moves to the inbox, and its undo moves it back', async () => {
    expect(await movesOf((actions) => actions.handleNotSpamByIds(['junk1']))).toEqual([
        { messageId: 'junk1', targetMailbox: 'INBOX' },
        { messageId: 'junk1', targetMailbox: 'Junk' },
    ]);
});

test('Not spam on the open message moves to the inbox, and its undo moves it back', async () => {
    expect(await movesOf((actions) => actions.moveEmailByIdOnly('junk1', 'notSpam'))).toEqual([
        { messageId: 'junk1', targetMailbox: 'INBOX' },
        { messageId: 'junk1', targetMailbox: 'Junk' },
    ]);
});

test('Report spam on a selection leaves out a message already in Spam', async () => {
    expect(await movesOf((actions) => actions.handleReportSpamByIds(['junk1']))).toEqual([]);
});

test('Report spam on a selection leaves out our own mail in Sent and Drafts', async () => {
    expect(await movesOf((actions) => actions.handleReportSpamByIds(['sent1', 'drafts1']))).toEqual([]);
});

test('Report spam from Trash moves to Junk, and its undo moves it back to Trash', async () => {
    expect(await movesOf((actions) => actions.moveEmailByIdOnly('trash1', 'spam'))).toEqual([
        { messageId: 'trash1', targetMailbox: 'Junk' },
        { messageId: 'trash1', targetMailbox: 'Trash' },
    ]);
});

test('a Report spam the server fails leaves no undo, so undo sends nothing', async () => {
    expect(await movesOf((actions) => actions.moveEmailByIdOnly('broken1', 'spam'))).toEqual([
        { messageId: 'broken1', targetMailbox: 'Junk' },
    ]);
});

test('an archive and its undo move to Archive and back', async () => {
    expect(await movesOf((actions) => actions.handleArchiveEmailsByIds(['inbox1']))).toEqual([
        { messageId: 'inbox1', targetMailbox: 'Archive' },
        { messageId: 'inbox1', targetMailbox: 'INBOX' },
    ]);
});

test('a delete moves to Trash, and its undo moves the message back', async () => {
    expect(await movesOf((actions) => actions.deleteEmailByIdOnly('inbox1').then(() => {}))).toEqual([
        { messageId: 'inbox1', targetMailbox: 'INBOX' },
    ]);
});

test('a delete the server fails leaves no undo, so undo sends nothing', async () => {
    expect(await movesOf((actions) => actions.deleteEmailByIdOnly('broken1').then(() => {}))).toEqual([]);
});

test('the folder picker sends a plain move, into Spam or out of it', async () => {
    expect(await movesOf((actions) => actions.handleMoveEmailsToFolderByIds(['inbox1'], 'Junk'))).toEqual([
        { messageId: 'inbox1', targetMailbox: 'Junk' },
    ]);
    expect(await movesOf((actions) => actions.handleMoveEmailToFolderById('junk1', 'Trash'))).toEqual([
        { messageId: 'junk1', targetMailbox: 'Trash' },
    ]);
});
