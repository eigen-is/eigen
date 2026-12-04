// Deleting the open or cursored message offers an undo only once the message is in Trash: a delete the server
// refuses leaves the slot to the action before it.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import type { NavigateOptions } from '@tanstack/react-router';
import type { Email } from '@workspace/lib/types/mail';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const realRouter = await import('@tanstack/react-router');
const realRoute = await import('../../../../routes/_auth.$filterType.$filterId');

const navigate = async (_options: NavigateOptions) => {};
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

function message(id: string): Email {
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
        mailbox: 'INBOX',
        size: 100,
        attachments: [],
        html: null,
    };
}

// The server holds two inbox messages, moves inbox1 to Trash and refuses broken1, and records each plain move, which
// is what an undo sends.
const STORED: Record<string, Email> = { inbox1: message('inbox1'), broken1: message('broken1') };
const moves: unknown[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'PUT' && url.endsWith('/message/move-to-trash')) {
            const { messageId } = JSON.parse(String(init.body));
            if (messageId === 'broken1') return new Response('Boom', { status: 500 });
            STORED[messageId] = { ...STORED[messageId], mailbox: 'Trash' };
            return new Response('{}');
        }
        if (init?.method === 'PUT' && url.endsWith('/message/move')) {
            moves.push(JSON.parse(String(init.body)));
            return new Response('{}');
        }
        const stored = STORED[url.split('/').at(-1) ?? ''];
        if (init?.method === 'GET' && stored) return Response.json(stored);
        throw new TypeError('A hook test has no network');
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
const { useMailActions } = await import('../../../../components/mail/hooks/use-mail-actions');

let unmount = async () => {};
afterEach(() => unmount());

// Deletes one message, then undoes the latest action, and returns the moves the server was sent.
async function movesAfterDeleteAndUndo(emailId: string) {
    const seen: { actions?: ReturnType<typeof useMailActions> } = {};
    function Probe() {
        seen.actions = useMailActions();
        return null;
    }
    ({ unmount } = await renderInDocument(createElement(AuthProvider, null, createElement(Probe))));
    const actions = seen.actions;
    if (!actions) throw new Error('the actions never rendered');
    moves.length = 0;
    const settle = (run: () => Promise<unknown>) =>
        act(async () => {
            await run();
            await new Promise((resolve) => setTimeout(resolve, 20));
        });
    await settle(() => actions.deleteEmailByIdOnly(emailId));
    await settle(() => actions.undoLast());
    return moves;
}

test('a delete moves to Trash, and its undo moves the message back', async () => {
    expect(await movesAfterDeleteAndUndo('inbox1')).toEqual([{ messageId: 'inbox1', targetMailbox: 'INBOX' }]);
});

test('a delete the server fails leaves no undo, so undo sends nothing', async () => {
    expect(await movesAfterDeleteAndUndo('broken1')).toEqual([]);
});
