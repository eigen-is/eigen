// A delete from the card's edit form or the comment menu asks first, in every host, by the comment's title, and only
// then runs the host's delete and closes the open comment: a thread a link opened drops its ?chat= by replace.
import { afterAll, afterEach, expect, mock, spyOn, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import * as Y from 'yjs';
import type { CommentContextMenuItem } from '../../../components/comments/comment-menu-items';
import { closingDialog, holdClosingDialogs } from '../../closing-dialog';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

// The delete the comment menu was last rendered with.
const seen: { menuDelete?: (cardId: string) => void } = {};

const realAuth = { ...(await import('@workspace/lib/auth')) };
const realContextMenu = { ...(await import('../../../components/comments/comment-context-menu')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => ({ user: { id: 'ada'.padEnd(32, '0'), email: 'ada@example.com' } }),
}));
mock.module('../../../components/comments/comment-context-menu', () => ({
    CommentContextMenu: (props: { onDelete: (cardId: string) => void }) => {
        seen.menuDelete = props.onDelete;
        return null;
    },
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('../../../components/comments/comment-context-menu', () => realContextMenu);
});

// A comments fetch that never answers, so the rows are what the test sets.
const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(() => new Promise<Response>(() => {}), { preconnect: fetch.preconnect }),
);
afterAll(() => fetchSpy.mockRestore());

const { act, createElement } = await import('react');
const router = await import('@tanstack/react-router');
const { QueryClientProvider } = await import('@tanstack/react-query');
const { commentKeys } = await import('@workspace/lib/chat');
const { driveKeys } = await import('@workspace/lib/drive');
const { useContextMenu } = await import('../../../components/context-menu');
const { CommentLifecycleDialogs } = await import('../../../components/comments/comment-lifecycle-dialogs');
const { useCommentHost } = await import('../../../components/comments/use-comment-host');

function addCard(doc: Y.Doc, id: string, title: string, chatName: string): void {
    const card = new Y.Map<unknown>();
    card.set('title', title);
    card.set('description', '');
    card.set('chatName', chatName);
    doc.getMap('tasks').set(id, card);
}

let unmount = async () => {};
afterEach(() => unmount());

// A board whose first card's thread a link names, and whose second card has no title.
async function mountBoard() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    queryClient.setQueryData(commentKeys.list('owner-1', 'm1', 'board-1'), []);
    queryClient.setQueryData(driveKeys.effectiveMembers('owner-1', 'm1', 'board-1'), []);
    const doc = new Y.Doc();
    addCard(doc, 'card-1', 'Ship it', 'ship.eigenchat');
    addCard(doc, 'card-2', '', 'untitled.eigenchat');
    // A board's delete takes the card out of the document.
    const onDelete = mock((cardId: string) => doc.getMap('tasks').delete(cardId));
    const handle: { requestDelete?: (cardId: string) => void; openCard?: boolean } = {};
    function Harness() {
        const { lifecycle } = useCommentHost({
            ownerId: 'owner-1',
            mountId: 'm1',
            pathId: 'board-1',
            chatFolderId: 'chat-1',
            mediaFolderId: null,
            doc,
            activeCardIds: new Set(['card-1', 'card-2']),
            listPanel: undefined,
            mapName: 'tasks',
            ready: true,
        });
        handle.requestDelete = lifecycle.requestDelete;
        handle.openCard = !!lifecycle.openCard;
        const commentContextMenu = useContextMenu<CommentContextMenuItem>();
        return createElement(CommentLifecycleDialogs, {
            lifecycle,
            canWrite: true,
            commentContextMenu,
            onDelete,
            noun: 'card',
        });
    }
    const root = router.createRootRoute({ component: router.Outlet });
    const page = router.createRoute({
        getParentRoute: () => root,
        path: '/',
        validateSearch: (search: Record<string, unknown>): { chat?: string } =>
            typeof search.chat === 'string' ? { chat: search.chat } : {},
        component: Harness,
    });
    const history = router.createMemoryHistory({ initialEntries: ['/', '/?chat=ship.eigenchat'] });
    const memory = router.createRouter({ routeTree: root.addChildren([page]), history });
    await memory.load();
    ({ unmount } = await renderInDocument(
        createElement(
            QueryClientProvider,
            { client: queryClient },
            createElement(router.RouterProvider, { router: memory }),
        ),
    ));
    const chat = () => new URLSearchParams(history.location.search).get('chat');
    return { onDelete, handle, chat, index: () => history.location.state.__TSR_index };
}

// A navigate commits a tick later.
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));

const confirmDialog = () => document.querySelector('[role="alertdialog"], [role="dialog"]');
const dialogButton = (name: string) => {
    const button = [...(confirmDialog()?.querySelectorAll('button') ?? [])].find((b) => b.textContent === name);
    if (!button) throw new Error(`no ${name} button`);
    return button;
};

test('a delete asks first, then runs the delete and drops the open thread from the URL', async () => {
    const { onDelete, handle, chat, index } = await mountBoard();
    expect(handle.openCard).toBe(true);
    await act(async () => handle.requestDelete?.('card-1'));
    expect(onDelete).not.toHaveBeenCalled();
    expect(confirmDialog()?.querySelector('h2')?.textContent).toBe('Delete card');
    expect(confirmDialog()?.querySelector('p')?.textContent).toBe('Delete the card Ship it and its replies?');
    expect(dialogButton('Delete').getAttribute('data-variant')).toBe('destructive');

    await act(async () => dialogButton('Delete').click());
    await settle();
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onDelete).toHaveBeenCalledWith('card-1');
    expect(chat()).toBeNull();
    expect(index()).toBe(1);
    expect(confirmDialog()).toBeNull();
});

test('cancelling keeps the card and its thread, and the menu asks the same way', async () => {
    const { onDelete, chat } = await mountBoard();
    await act(async () => seen.menuDelete?.('card-1'));
    expect(confirmDialog()?.textContent).toContain('Delete card');

    await act(async () => dialogButton('Cancel').click());
    await settle();
    expect(onDelete).not.toHaveBeenCalled();
    expect(chat()).toBe('ship.eigenchat');
    expect(confirmDialog()).toBeNull();
});

test('a card with no title still reads as a question', async () => {
    const { handle } = await mountBoard();
    await act(async () => handle.requestDelete?.('card-2'));
    expect(confirmDialog()?.querySelector('p')?.textContent?.replace(/\s+/g, ' ')).toBe(
        'Delete the card and its replies?',
    );
});

test('the question keeps the title while it closes, with the card gone', async () => {
    const release = holdClosingDialogs();
    try {
        const { onDelete, handle } = await mountBoard();
        await act(async () => handle.requestDelete?.('card-1'));
        await act(async () => dialogButton('Delete').click());
        await settle();
        expect(onDelete).toHaveBeenCalledTimes(1);
        expect(closingDialog()?.textContent).toContain('Delete the card Ship it and its replies?');
    } finally {
        release();
    }
});
