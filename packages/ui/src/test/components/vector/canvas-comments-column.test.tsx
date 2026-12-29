// A canvas app's comments open in one column beside the canvas: the list at ?panel=comments, as wide as the properties
// panel, and a thread at ?chat=, as wide as the list but on a tablet, where it widens to a detail, with "‹ Comments" back to the list by replace and its scroll
// kept. The toolbar's toggle pushes, close goes back on that push, and X and Esc close the whole column from a thread
// too. A ?chat= landing opens at once at its width and loads; one that names nothing lands on the list, a deleted one
// opens as deleted, and a card link's ?card= becomes its ?chat=. A landing reveals its anchor once, when its comment
// has loaded. The column eases between the list and a thread, each laid out at its own width. The editor beside it
// never remounts, on a desktop or a phone, and the find bar keeps clear of the column. The palette's In comments hit
// opens its thread the way a list row does. While you follow someone, the list and the thread open and close with theirs.
import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { answerUploads } from '@workspace/lib/test/answered-upload';
import type { CommentEntry } from '@workspace/lib/types/chat';
import type { DocSearchController } from '@workspace/lib/types/doc-search';
import type { Follow } from '../../../components/collab';
import { NO_FOLLOW, receivePeers } from '../../awareness-peers';
import { contextMenuEvent } from '../../context-menu-event';
import { drivePath } from '../../drive-path';
import { field, type } from '../../form-contract';
import { installHappyDom } from '../../happy-dom';
import { LAYOUT } from '../../layout-value';
import { clickRow, openSubmenu } from '../../menu-rows';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const Y = await import('yjs');
const { WebsocketProvider } = await import('y-websocket');
const { act, createElement, useEffect, useRef, useState, useSyncExternalStore } = await import('react');
const router = await import('@tanstack/react-router');
const { QueryClientProvider } = await import('@tanstack/react-query');
const realCollab = await import('@workspace/lib/collab');
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realThread = { ...(await import('../../../components/comments/comment-thread')) };
const realGuard = { ...(await import('../../../components/layout/app/unsynced-edits-guard')) };

// What the thread was last drawn with: its chat, and whether its reply box takes the focus.
const thread: { chatName?: string; autoFocus?: boolean } = {};
// Types in the open thread's reply box, or empties it.
let setDraft: ((hasDraft: boolean) => void) | undefined;

let doc = new Y.Doc();
let provider = new WebsocketProvider('ws://localhost:1', 'test', doc, { connect: false });
// The socket's state, which drops on a disconnect and comes back on the next sync. The first sync happened.
let synced = true;
const syncListeners = new Set<() => void>();
const setSynced = async (next: boolean) => {
    await act(async () => {
        synced = next;
        for (const listener of syncListeners) listener();
    });
    await settle();
};
const subscribeSync = (listener: () => void) => {
    syncListeners.add(listener);
    return () => syncListeners.delete(listener);
};
// A canvas that loaded, with no server behind it.
mock.module('@workspace/lib/collab', () => ({
    ...realCollab,
    useCollabDoc: (options: Parameters<typeof realCollab.useCollabDoc>[0]) => {
        const docRef = useRef(doc);
        const onInit = useRef(options.onInit);
        useEffect(() => onInit.current?.({ doc, provider, undoManager: null }), []);
        return {
            doc,
            docRef,
            provider,
            undoManager: null,
            synced: useSyncExternalStore(subscribeSync, () => synced),
            offline: false,
            loaded: true,
            storageUnavailable: false,
            storageGone: false,
            unsyncedEdits: false,
        };
    },
}));
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => ({ user: { id: 'me'.padEnd(32, '0'), email: 'me@example.com' } }),
}));
// The thread's chat room fetches; only what the column hands it is under test here.
mock.module('../../../components/comments/comment-thread', () => ({
    CommentThread: (props: { chatName: string; autoFocus?: boolean; onDraftChange?: typeof setDraft }) => {
        thread.chatName = props.chatName;
        thread.autoFocus = props.autoFocus;
        setDraft = props.onDraftChange;
        const replyBox = createElement('textarea', { 'aria-label': 'Reply' });
        return createElement('div', { 'data-testid': 'thread' }, props.chatName, replyBox);
    },
}));
// The guard blocks a leave with unsynced edits, which this canvas never has.
mock.module('../../../components/layout/app/unsynced-edits-guard', () => ({ UnsyncedEditsGuard: () => null }));
// Every request hangs, so the comment rows and the chat folder are what the test sets.
const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(() => new Promise<Response>(() => {}), { preconnect: fetch.preconnect }),
);
afterAll(() => {
    mock.module('@workspace/lib/collab', () => realCollab);
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('../../../components/comments/comment-thread', () => realThread);
    mock.module('../../../components/layout/app/unsynced-edits-guard', () => realGuard);
    fetchSpy.mockRestore();
    provider.destroy();
});

const { commentKeys } = await import('@workspace/lib/chat');
const { driveKeys, MediaResolverProvider } = await import('@workspace/lib/drive');
const { generateNKeysBetween, VECTOR_STYLE_DEFAULTS, writeElementInDoc } = await import('@workspace/lib/vector');
const { CanvasDocumentShell, useCanvasCommentHost, useCanvasDoc } = await import('../../../components/vector');
const { deleteCommentCardInDoc } = await import('../../../components/vector/hooks/element-writes');
const { eigenDocEditorValidateSearch } = await import('../../../components/drive/eigendoc-config');
const { LayoutContext } = await import('../../../components/layout/app/layout-context');
const { PreviewProvider } = await import('../../../components/preview-provider');
const { CommandPaletteProvider } = await import(
    '../../../components/layout/app/command-palette/command-palette-provider'
);
const { useOptionalCommandPalette } = await import('@workspace/lib/command-palette');

const path = drivePath({
    id: 'v1',
    ownerId: 'owner',
    mountId: 'mount',
    name: 'Plan.eigenvector',
    mimeType: 'application/eigenvector',
});
const searchController: DocSearchController = { search: () => [], reveal: () => {}, highlightAll: () => {} };

beforeEach(() => {
    // From layout.css, which the test doesn't load: on a tablet a thread grows 144 px wider than the list.
    document.documentElement.style.setProperty('--app-panel-w', '256px');
    document.documentElement.style.setProperty('--app-detail-w', '400px');
    provider.destroy();
    doc = new Y.Doc();
    provider = new WebsocketProvider('ws://localhost:1', 'test', doc, { connect: false });
    // A document-level comment, which no element anchors.
    addCard('card-1', 'thread-1.eigenchat');
    reveal.mockClear();
    thread.chatName = undefined;
    thread.autoFocus = undefined;
    mounts = 0;
    synced = true;
});

let unmount = async () => {};
afterEach(() => unmount());

let history: ReturnType<typeof router.createMemoryHistory> = router.createMemoryHistory();
const search = () => new URLSearchParams(history.location.search);
const historyIndex = () => history.location.state.__TSR_index;

// The editor beside the column: it counts its mounts, so a remount shows.
let mounts = 0;
function Editor() {
    useEffect(() => {
        mounts++;
    }, []);
    return createElement('div', { 'data-testid': 'editor', tabIndex: -1 });
}

let openCard: (cardId: string) => void = () => {};
// The host's reveal, which Vector turns into a centering pan: the element and the room the column grows into.
const reveal = mock((_elementId: string, _growPx: number) => {});
let toggleComments: () => void = () => {};
// Starts and stops following the tab with awareness id 7, and being followed.
let setFollow: (follow: Partial<Follow>) => void = () => {};
// What the canvas published to the command palette.
let palette: ReturnType<typeof useOptionalCommandPalette> = null;
function PaletteProbe() {
    palette = useOptionalCommandPalette();
    return null;
}

// An element that holds the card, for the tests that reveal it. Written again, it moves.
const anchorCard = (x = 0) => {
    const [key] = generateNKeysBetween(null, null, 1);
    const box = { type: 'rectangle' as const, x, y: 0, width: 100, height: 100, commentCardIds: '["card-1"]' };
    writeElementInDoc(doc, box, key, VECTOR_STYLE_DEFAULTS, 'box');
};

const addCard = (id: string, chatName: string, title = 'The title') => {
    const card = new Y.Map<unknown>();
    card.set('title', title);
    card.set('description', '');
    card.set('chatName', chatName);
    doc.getMap('comments').set(id, card);
};
// As a colleague's delete arrives.
const deleteCard = async () => {
    await act(async () => deleteCommentCardInDoc(doc, 'card-1', 'peer'));
    await settle();
};

// Rows null leave the comment index unanswered, as on a landing before it loads. A browser history runs the router's
// blockers on back, which a memory history skips.
type Options = {
    isMobile?: boolean;
    isTablet?: boolean;
    rows?: CommentEntry[] | null;
    initialSearchTerm?: string;
    browser?: boolean;
    canEdit?: boolean;
    mediaFolderId?: string | null;
};

// The shell and its comments host under a route that reads the editor search, as the slide and vector routes do.
async function openCanvas(
    entries: string[],
    {
        isMobile = false,
        isTablet = false,
        rows = [],
        initialSearchTerm,
        browser = false,
        canEdit = false,
        mediaFolderId = null,
    }: Options = {},
) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    if (rows) queryClient.setQueryData(commentKeys.list('owner', 'mount', 'v1'), rows);
    queryClient.setQueryData(driveKeys.effectiveMembers('owner', 'mount', 'v1'), []);
    queryClient.setQueryData(driveKeys.folder('owner', 'mount', 'chats'), [
        drivePath({ id: 'chat-1', ownerId: 'owner', mountId: 'mount', name: 'thread-1.eigenchat', mimeType: 'x' }),
    ]);
    function Page() {
        const canvas = useCanvasDoc('owner', 'mount', 'v1', VECTOR_STYLE_DEFAULTS);
        const [follow, setPart] = useState<Partial<Follow>>({});
        setFollow = setPart;
        const comments = useCanvasCommentHost({
            ownerId: 'owner',
            path,
            canWrite: true,
            mediaFolderId,
            chatFolderId: 'chats',
            doc: canvas,
            follow: { ...NO_FOLLOW, ...follow },
            onReveal: (el, growPx) => reveal(el.id, growPx),
        });
        openCard = comments.lifecycle.setOpenCardId;
        toggleComments = comments.column.toggleComments;
        return createElement(CanvasDocumentShell, {
            doc: canvas,
            comments,
            path,
            canWrite: true,
            canEdit,
            mediaFolderId,
            searchController,
            initialSearchTerm,
            imagePickerOpen: false,
            onImagePickerOpenChange: () => {},
            canvasRef: { current: null },
            toolbar: null,
            propertiesPanel: null,
            children: createElement(Editor),
        });
    }
    const root = router.createRootRoute({ component: router.Outlet });
    const page = router.createRoute({
        getParentRoute: () => root,
        path: '/',
        validateSearch: eigenDocEditorValidateSearch,
        component: Page,
    });
    if (browser) window.history.replaceState(null, '', entries[0]);
    history = browser ? router.createBrowserHistory() : router.createMemoryHistory({ initialEntries: entries });
    const memory = router.createRouter({ routeTree: root.addChildren([page]), history });
    await memory.load();
    const layout = { ...LAYOUT, isMobile, isTablet };
    ({ unmount } = await renderInDocument(
        createElement(
            LayoutContext.Provider,
            { value: layout },
            createElement(
                QueryClientProvider,
                { client: queryClient },
                createElement(MediaResolverProvider, {
                    ownerId: 'owner',
                    mountId: 'mount',
                    mediaFolderId,
                    chatFolderId: 'chats',
                    children: createElement(
                        CommandPaletteProvider,
                        null,
                        createElement(PaletteProbe),
                        createElement(PreviewProvider, null, createElement(router.RouterProvider, { router: memory })),
                    ),
                }),
            ),
        ),
    ));
    await settle();
    return queryClient;
}

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));

const column = () => document.querySelector<HTMLElement>('[data-slot="detail-column"] > div');
// The width class an element carries, which says whether it is a list's or a thread's.
const roleOf = (element: Element | null | undefined) =>
    ['app-panel', 'app-detail'].find((role) => element?.classList.contains(role));
const columnRole = () => roleOf(column());
const button = (name: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('[data-slot="detail-column"] button')].find(
        (b) => b.getAttribute('aria-label') === name || b.textContent === name,
    );
const listRow = () =>
    [...document.querySelectorAll<HTMLElement>('[data-slot="detail-column"] .cursor-pointer')].find((tile) =>
        tile.textContent?.includes('The title'),
    );
const click = async (element: HTMLElement | null | undefined) => {
    if (!element) throw new Error('nothing to click');
    await act(async () => element.click());
    await settle();
};
const focus = async (selector: string) => {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) throw new Error(`nothing matches ${selector}`);
    await act(async () => element.focus());
    return element;
};
const pressEscape = async () => {
    await act(async () => {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await settle();
};

test('the first card in the list starts one gutter under the bar, as an opened one does', async () => {
    await openCanvas(['/?panel=comments']);
    expect(listRow()?.parentElement?.classList.contains('app-gutter')).toBe(true);
});

test('the list opens filtered on Open, the button shows how many comments pass, and Clear filters shows them all', async () => {
    addCard('card-2', 'thread-2.eigenchat', 'Done');
    const resolved: CommentEntry = {
        chatName: 'thread-2.eigenchat',
        status: 'resolved',
        resolvedBy: null,
        resolvedAt: null,
        lastAuthor: null,
        lastActivityAt: null,
        messageCount: 0,
        createdAt: new Date(0),
        assignee: null,
        title: null,
    };
    await openCanvas(['/?panel=comments'], { rows: [resolved] });
    const filterButton = () => document.querySelector<HTMLButtonElement>('button[aria-label^="Filter comments"]');
    const pickStatus = async (row: string, status: string) => {
        await act(async () => {
            filterButton()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });
        await openSubmenu(row);
        await clickRow(status);
        await settle();
    };
    expect(filterButton()?.textContent).toBe('(1)');
    expect(column()?.textContent).toContain('1 hidden');

    await click(button('Clear filters'));
    expect(filterButton()?.textContent).toBe('');
    expect(column()?.textContent).toContain('The title');
    expect(column()?.textContent).toContain('Done');
    expect(column()?.textContent).not.toContain('hidden');

    await pickStatus('Status', 'Resolved');
    expect(filterButton()?.textContent).toBe('(1)');
    expect(column()?.textContent).not.toContain('The title');
    expect(column()?.textContent).toContain('1 hidden');
});

test("the toolbar's toggle pushes ?panel=comments, and closing goes back over that push", async () => {
    await openCanvas(['/']);
    await act(async () => toggleComments());
    await settle();
    expect(search().get('panel')).toBe('comments');
    expect(historyIndex()).toBe(1);
    expect(columnRole()).toBe('app-panel');
    expect(document.querySelector('[data-slot="detail-column"] > .app-right-slot')).not.toBeNull();
    await act(async () => toggleComments());
    await settle();
    expect(search().get('panel')).toBeNull();
    expect(historyIndex()).toBe(0);
    expect(column()).toBeNull();
});

test('a click on an anchor opens its thread at its width straight away and writes ?chat=', async () => {
    await openCanvas(['/']);
    const roles: (string | undefined)[] = [];
    const observer = new MutationObserver(() => roles.push(columnRole()));
    observer.observe(document.body, { subtree: true, attributes: true, childList: true });
    await act(async () => openCard('card-1'));
    await settle();
    observer.disconnect();
    expect(search().get('chat')).toBe('thread-1.eigenchat');
    expect(roles.filter((role) => role !== undefined).every((role) => role === 'app-panel')).toBe(true);
    expect(columnRole()).toBe('app-panel');
    expect(thread.chatName).toBe('thread-1.eigenchat');
    expect(button('Comments')).toBeDefined();
});

test("a list row reveals its anchor with the room the thread grows into, and the anchor's own click reveals nothing", async () => {
    anchorCard();
    await openCanvas(['/', '/?panel=comments'], { isTablet: true });
    await click(listRow());
    expect(reveal.mock.calls).toEqual([['box', 144]]);
    await click(button('Comments'));
    reveal.mockClear();
    await act(async () => openCard('card-1'));
    await settle();
    expect(search().get('chat')).toBe('thread-1.eigenchat');
    expect(reveal).not.toHaveBeenCalled();
});

test('a ?chat= landing reveals its anchor once its comment has loaded, with the column already at its width', async () => {
    anchorCard();
    const queryClient = await openCanvas(['/?chat=thread-1.eigenchat'], { rows: null });
    expect(reveal).not.toHaveBeenCalled();
    await act(async () => queryClient.setQueryData(commentKeys.list('owner', 'mount', 'v1'), []));
    await settle();
    expect(reveal.mock.calls).toEqual([['box', 0]]);
    await act(async () => anchorCard(10));
    await settle();
    expect(reveal).toHaveBeenCalledTimes(1);
});

// The landing reveals once, so an anchor that comes back later, such as through a peer's undo, moves nothing.
test('a ?chat= landing whose anchor is missing reveals nothing, even once the anchor comes', async () => {
    await openCanvas(['/?chat=thread-1.eigenchat']);
    await act(async () => anchorCard());
    await settle();
    expect(reveal).not.toHaveBeenCalled();
    expect(search().get('chat')).toBe('thread-1.eigenchat');
});

test("a card link's ?card= becomes its ?chat= by replace and opens the thread", async () => {
    await openCanvas(['/', '/?card=card-1']);
    expect(search().get('card')).toBeNull();
    expect(search().get('chat')).toBe('thread-1.eigenchat');
    expect(historyIndex()).toBe(1);
    expect(thread.chatName).toBe('thread-1.eigenchat');
});

test('a palette hit in comments opens its thread from a closed column, writes ?chat= and reveals its anchor once', async () => {
    anchorCard();
    await openCanvas(['/'], { isTablet: true });
    expect(palette?.docCommentSearch?.docKey).toBe('owner:mount:v1');
    await act(async () => palette?.docCommentSearch?.reveal('thread-1.eigenchat'));
    await settle();
    expect(search().get('chat')).toBe('thread-1.eigenchat');
    expect(historyIndex()).toBe(1);
    expect(columnRole()).toBe('app-detail');
    expect(thread.chatName).toBe('thread-1.eigenchat');
    expect(reveal.mock.calls).toEqual([['box', 144]]);
});

test('"‹ Comments" goes back to the list by replace, with its scroll kept', async () => {
    await openCanvas(['/', '/?panel=comments'], { isTablet: true });
    const list = listRow()?.closest<HTMLElement>('.overflow-y-auto');
    if (!list) throw new Error('no list scroller');
    list.scrollTop = 120;
    await click(listRow());
    expect(search().get('chat')).toBe('thread-1.eigenchat');
    expect(columnRole()).toBe('app-detail');
    expect(historyIndex()).toBe(1);
    // Under the thread the list keeps the list's width, so its rows don't wrap again.
    expect(list.classList.contains('invisible')).toBe(true);
    expect(roleOf(list)).toBe('app-panel');
    await click(button('Comments'));
    expect(search().get('chat')).toBeNull();
    expect(search().get('panel')).toBe('comments');
    expect(historyIndex()).toBe(1);
    expect(columnRole()).toBe('app-panel');
    const after = listRow()?.closest<HTMLElement>('.overflow-y-auto');
    expect(after).toBe(list);
    expect(after?.scrollTop).toBe(120);
    expect(after?.classList.contains('invisible')).toBe(false);
});

test('a thread is as wide as the list on a desktop, so nothing grows and its anchor needs no room', async () => {
    anchorCard();
    await openCanvas(['/', '/?panel=comments']);
    await click(listRow());
    expect(columnRole()).toBe('app-panel');
    expect(reveal.mock.calls).toEqual([['box', 0]]);
});

test('on a tablet the column eases between the list and a thread, each laid out at its own width, and mounts at its width', async () => {
    await openCanvas(['/'], { isTablet: true });
    await act(async () => openCard('card-1'));
    await settle();
    // A fresh column at the thread's width, so there is no width to ease from.
    const opened = column();
    expect(roleOf(opened)).toBe('app-detail');
    await click(button('Close'));
    await act(async () => toggleComments());
    await settle();
    const list = column();
    expect(list).not.toBe(opened);
    expect(list?.className).toContain('transition-[width]');
    expect(list?.className).toContain('motion-reduce:transition-none');
    await click(listRow());
    // The same element grows, so the transition runs, and the thread is laid out at its width from its first frame.
    expect(column()).toBe(list);
    expect(columnRole()).toBe('app-detail');
    const body = document.querySelector<HTMLElement>('[data-slot="detail-column"] .absolute.flex-col');
    expect(roleOf(body)).toBe('app-detail');
    await click(button('Comments'));
    expect(column()).toBe(list);
    expect(columnRole()).toBe('app-panel');
});

test('X on a thread closes the whole column, back over the toggle that opened it', async () => {
    await openCanvas(['/']);
    await act(async () => toggleComments());
    await settle();
    await click(listRow());
    await click(button('Close'));
    expect(search().get('chat')).toBeNull();
    expect(search().get('panel')).toBeNull();
    expect(historyIndex()).toBe(0);
    expect(column()).toBeNull();
});

test('Esc on a thread closes the whole column', async () => {
    await openCanvas(['/', '/?panel=comments&chat=thread-1.eigenchat']);
    await pressEscape();
    expect(search().get('chat')).toBeNull();
    expect(search().get('panel')).toBeNull();
    // A link is no push of ours, so the close replaces it.
    expect(historyIndex()).toBe(1);
    expect(column()).toBeNull();
});

test('a ?chat= landing opens at its width with a loader until the cards sync', async () => {
    // The comment rows have not come yet, so the lifecycle waits.
    await openCanvas(['/?chat=thread-1.eigenchat'], { rows: null });
    expect(columnRole()).toBe('app-panel');
    expect(document.querySelector('[data-slot="detail-column"] [aria-label="Loading"]')).not.toBeNull();
});

test('a ?chat= that names no comment lands on the list by replace', async () => {
    await openCanvas(['/', '/?chat=unknown.eigenchat']);
    expect(search().get('chat')).toBeNull();
    expect(search().get('panel')).toBe('comments');
    expect(historyIndex()).toBe(1);
    expect(columnRole()).toBe('app-panel');
});

test("a deleted comment's ?chat= opens it as deleted", async () => {
    doc.getMap('comments').delete('card-1');
    const row: CommentEntry = {
        chatName: 'thread-1.eigenchat',
        status: 'open',
        resolvedBy: null,
        resolvedAt: null,
        lastAuthor: null,
        lastActivityAt: null,
        messageCount: 0,
        createdAt: new Date('2026-11-01T09:00:00Z'),
        assignee: null,
        title: 'Gone',
    };
    await openCanvas(['/?chat=thread-1.eigenchat'], { rows: [row] });
    expect(search().get('chat')).toBe('thread-1.eigenchat');
    expect(columnRole()).toBe('app-panel');
    expect(column()?.textContent).toContain('This comment was deleted');
    expect(column()?.querySelector('.app-gutter')?.textContent).toContain('This comment was deleted');
});

test('a click opens the thread with its reply box focused, a landing does not', async () => {
    await openCanvas(['/?chat=thread-1.eigenchat']);
    expect(thread.autoFocus).toBe(false);
    await click(button('Comments'));
    await click(listRow());
    expect(thread.autoFocus).toBe(true);
});

// A click marks only the thread it opened while that stays open, so coming forward to it again is a landing.
test('forward to a thread a click opened and X closed is a landing: no focus, and its anchor reveals', async () => {
    anchorCard();
    await openCanvas(['/']);
    await act(async () => toggleComments());
    await settle();
    await click(listRow());
    expect(thread.autoFocus).toBe(true);
    await click(button('Close'));
    expect(historyIndex()).toBe(0);
    reveal.mockClear();
    await act(async () => history.forward());
    await settle();
    expect(search().get('chat')).toBe('thread-1.eigenchat');
    expect(thread.autoFocus).toBe(false);
    expect(reveal.mock.calls).toEqual([['box', 0]]);
});

test('back from a linked thread to the one a click opened is a landing: no focus, and its anchor reveals', async () => {
    anchorCard();
    addCard('card-2', 'thread-2.eigenchat');
    await openCanvas(['/']);
    await act(async () => openCard('card-1'));
    await settle();
    await act(async () => history.push('/?chat=thread-2.eigenchat'));
    await settle();
    expect(thread.chatName).toBe('thread-2.eigenchat');
    await act(async () => history.back());
    await settle();
    expect(thread).toEqual({ chatName: 'thread-1.eigenchat', autoFocus: false });
    expect(reveal.mock.calls).toEqual([['box', 0]]);
});

// A deleted comment comes back when an undo brings back the element that holds it.
test('a deleted comment that comes back takes no focus, until a click opens it again', async () => {
    await openCanvas(['/?panel=comments']);
    await click(listRow());
    expect(thread.autoFocus).toBe(true);
    await deleteCard();
    expect(column()?.textContent).toContain('This comment was deleted');
    await act(async () => anchorCard());
    await settle();
    expect(column()?.textContent).toContain('thread-1.eigenchat');
    expect(thread.autoFocus).toBe(false);
    await click(button('Comments'));
    await click(listRow());
    expect(thread.autoFocus).toBe(true);
});

// A canvas beside the column stands its keys down while the column has the focus.
test.each([
    ['its reply box', undefined, 'textarea[aria-label="Reply"]'],
    ['its edit form', 'Edit', '[role="dialog"] input'],
])('a colleague deletes the comment while you type in %s: the column keeps the focus', async (_field, open, field) => {
    await openCanvas(['/?panel=comments']);
    await click(listRow());
    if (open) await click(button(open));
    await focus(field);
    await deleteCard();
    expect(column()?.contains(document.activeElement)).toBe(true);
    // happy-dom focuses any element, a browser only one with a tabindex.
    expect(document.activeElement?.hasAttribute('tabindex')).toBe(true);
});

test('a colleague deletes the open comment while you work in the document: the focus stays there', async () => {
    await openCanvas(['/?panel=comments&chat=thread-1.eigenchat']);
    const editor = await focus('[data-testid="editor"]');
    await deleteCard();
    expect(column()?.textContent).toContain('This comment was deleted');
    expect(document.activeElement === editor).toBe(true);
});

test('a click from a deleted comment to another opens that one with its reply box focused', async () => {
    addCard('card-2', 'thread-2.eigenchat');
    await openCanvas(['/']);
    await act(async () => openCard('card-1'));
    await settle();
    await deleteCard();
    expect(column()?.textContent).toContain('This comment was deleted');
    await act(async () => openCard('card-2'));
    await settle();
    expect(thread).toEqual({ chatName: 'thread-2.eigenchat', autoFocus: true });
});

test('a click from an open comment to another reveals neither anchor', async () => {
    anchorCard();
    addCard('card-2', 'thread-2.eigenchat');
    await openCanvas(['/']);
    await act(async () => openCard('card-1'));
    await settle();
    await act(async () => openCard('card-2'));
    await settle();
    expect(thread.chatName).toBe('thread-2.eigenchat');
    expect(reveal).not.toHaveBeenCalled();
});

// The list stays mounted under an open thread, and an anchor's own menu has the same Edit.
const editFromRowMenu = async () => {
    await act(async () => listRow()?.dispatchEvent(contextMenuEvent('right-click')));
    await settle();
    await clickRow('Edit comment');
    await settle();
};

test("a row menu's Edit comment leaves the focus to the edit form over the thread", async () => {
    await openCanvas(['/?panel=comments']);
    await editFromRowMenu();
    expect(document.querySelector<HTMLInputElement>('[role="dialog"] input')?.value).toBe('The title');
    expect(thread).toEqual({ chatName: 'thread-1.eigenchat', autoFocus: false });
});

test("a menu's Edit on the thread that is already open shows its form and leaves the URL alone", async () => {
    await openCanvas(['/', '/?panel=comments&chat=thread-1.eigenchat']);
    const before = history.location.href;
    await editFromRowMenu();
    expect(editDialog()?.querySelector('input')?.value).toBe('The title');
    expect([history.location.href, historyIndex()]).toEqual([before, 1]);
});

test('a click on the anchor of a thread a link opened gives its reply box the focus', async () => {
    await openCanvas(['/', '/?chat=thread-1.eigenchat']);
    expect(thread.autoFocus).toBe(false);
    await act(async () => openCard('card-1'));
    await settle();
    expect(thread).toEqual({ chatName: 'thread-1.eigenchat', autoFocus: true });
    expect(historyIndex()).toBe(1);
});

test('an edit ends as its comment is deleted, so the form stays away when the comment comes back', async () => {
    await openCanvas(['/?panel=comments']);
    await click(listRow());
    await click(button('Edit'));
    expect(!!editDialog()).toBe(true);
    await deleteCard();
    expect(!!editDialog()).toBe(false);
    await act(async () => anchorCard());
    await settle();
    expect(column()?.textContent).toContain('thread-1.eigenchat');
    expect(!!editDialog()).toBe(false);
});

test('the editor stays mounted through the list, a thread, back and close', async () => {
    await openCanvas(['/']);
    await act(async () => toggleComments());
    await settle();
    await click(listRow());
    await click(button('Comments'));
    await click(button('Close'));
    expect(mounts).toBe(1);
});

test('on a phone the column covers the editor, which stays mounted', async () => {
    await openCanvas(['/'], { isMobile: true });
    await act(async () => toggleComments());
    await settle();
    const editor = document.querySelector('[data-testid="editor"]');
    expect(editor?.closest('.hidden')).not.toBeNull();
    // The list's bar: "‹ Comments", back to the document.
    expect(button('Comments')).toBeDefined();
    expect(button('Back')).toBeUndefined();
    expect(column()?.className).not.toContain('transition-[width]');
    await click(listRow());
    expect(button('Comments')).toBeDefined();
    await click(button('Comments'));
    await click(button('Comments'));
    expect(column()).toBeNull();
    expect(document.querySelector('[data-testid="editor"]')?.closest('.hidden')).toBeNull();
    expect(mounts).toBe(1);
});

test("the find bar's inset follows the column as it grows into a thread", async () => {
    await openCanvas(['/', '/?panel=comments'], { initialSearchTerm: 'x', isTablet: true });
    const bar = () => document.querySelector<HTMLElement>('.absolute.z-10.max-sm\\:inset-x-2');
    expect(bar()?.className).toContain('right-[calc(var(--app-panel-w)+1rem)]');
    await click(listRow());
    expect(bar()?.className).toContain('right-[calc(var(--app-detail-w)+1rem)]');
    await click(button('Close'));
    expect(bar()?.classList.contains('right-4')).toBe(true);
});

test('the find bar clears the properties panel and the comments list alike on a desktop, and spans a phone', async () => {
    await openCanvas(['/'], { initialSearchTerm: 'x', canEdit: true });
    const bar = () => document.querySelector<HTMLElement>('.absolute.z-10.max-sm\\:inset-x-2');
    expect(bar()?.className).toContain('right-[calc(var(--app-panel-w)+1rem)]');
    // The comments list takes the panel's place at the panel's width, so the find bar stays put.
    await act(async () => toggleComments());
    await settle();
    expect(columnRole()).toBe('app-panel');
    expect(bar()?.className).toContain('right-[calc(var(--app-panel-w)+1rem)]');
    await unmount();
    await openCanvas(['/'], { initialSearchTerm: 'x', canEdit: true, isMobile: true });
    expect(bar()?.classList.contains('right-4')).toBe(true);
});

test("a thread's Edit opens the card's form in a dialog over the column, and Cancel goes back to the thread", async () => {
    await openCanvas(['/?panel=comments&chat=thread-1.eigenchat']);
    await click(button('Edit'));
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe('Edit comment');
    const cancel = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
        (b) => b.textContent === 'Cancel',
    );
    await click(cancel);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(search().get('chat')).toBe('thread-1.eigenchat');
    expect(columnRole()).toBe('app-panel');
});

test('a dropped connection keeps the open thread, its URL and an edit in progress', async () => {
    await openCanvas(['/', '/?panel=comments&chat=thread-1.eigenchat']);
    await click(button('Edit'));
    await type('Title', 'A new title');
    await setSynced(false);
    await setSynced(true);
    expect(search().get('chat')).toBe('thread-1.eigenchat');
    expect(historyIndex()).toBe(1);
    expect(columnRole()).toBe('app-panel');
    expect(document.querySelector<HTMLInputElement>('[role="dialog"] input')?.value).toBe('A new title');
});

// Back closes or switches the thread without the edit dialog's own close, so a changed form asks through the router
// first, and the edit ends with its card, so the thread opens again in its view.
const editDialog = () =>
    [...document.querySelectorAll('[role="dialog"]')].find(
        (d) => d.querySelector('h2')?.textContent === 'Edit comment',
    );
const question = () =>
    [...document.querySelectorAll('[role="dialog"]')].find((d) => d.textContent?.includes('Discard changes?'));
const answer = async (name: string) =>
    click([...(question()?.querySelectorAll<HTMLElement>('button') ?? [])].find((b) => b.textContent === name));
const back = async () => {
    await act(async () => history.back());
    await settle();
};
async function editOpenThread() {
    await openCanvas(['/'], { browser: true });
    await act(async () => toggleComments());
    await settle();
    await click(listRow());
    await click(button('Edit'));
    await type('Title', 'A new title');
}

test('back with a changed edit asks first, and Keep editing keeps the URL and the form', async () => {
    await editOpenThread();
    await back();
    expect(question()).toBeDefined();
    await answer('Keep editing');
    expect(search().get('chat')).toBe('thread-1.eigenchat');
    expect(editDialog()?.querySelector('input')?.value).toBe('A new title');
});

test('Discard on back closes the column, and the thread opens again in its view', async () => {
    await editOpenThread();
    await back();
    await answer('Discard');
    expect(search().get('chat')).toBeNull();
    expect(column()).toBeNull();
    expect(editDialog()).toBeUndefined();

    await act(async () => openCard('card-1'));
    await settle();
    expect(search().get('chat')).toBe('thread-1.eigenchat');
    expect(editDialog()).toBeUndefined();
});

test("a save that lands after you left its comment leaves the next one's form open", async () => {
    const uploads = answerUploads(path);
    addCard('card-2', 'thread-2.eigenchat', 'The second');
    await openCanvas(['/?chat=thread-1.eigenchat'], { browser: true, mediaFolderId: 'media' });
    await click(button('Edit'));
    const clipboardData = { files: [new File(['pixels'], 'roof.png', { type: 'image/png' })], types: ['Files'] };
    const paste = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData });
    await act(async () => field('Title').dispatchEvent(paste));
    await click([...(editDialog()?.querySelectorAll('button') ?? [])].find((b) => b.textContent === 'Save'));
    await act(async () => openCard('card-2'));
    await settle();
    await answer('Discard');
    await click(button('Edit'));
    await type('Title', 'A new title');

    await act(async () => uploads.land());
    await settle();
    const saved = doc.getMap('comments').get('card-1');
    expect(saved instanceof Y.Map && saved.get('attachments')).toEqual(['roof.png']);
    expect(search().get('chat')).toBe('thread-2.eigenchat');
    expect(editDialog()?.querySelector('input')?.value).toBe('A new title');
});

describe('following someone', () => {
    const THREAD = { chat: 'thread-1.eigenchat' };
    // What Anna's tab says its column shows: a thread, the list, or null for nothing.
    const annaShows = async (comments: { chat?: string } | null) => {
        await act(async () => receivePeers(provider, { 7: { comments } }));
        await settle();
    };
    const followAnna = async (options?: Options, entries = ['/before', '/']) => {
        await openCanvas(entries, options);
        await act(async () => setFollow({ follows: true, watchedId: 7 }));
        await settle();
    };
    const opened = () => [search().get('panel'), search().get('chat')];

    test('the list and the thread they open open here, and close with theirs in one step back', async () => {
        anchorCard();
        await followAnna();
        await annaShows({});
        expect(opened()).toEqual(['comments', null]);
        await annaShows(THREAD);
        expect(thread).toEqual({ chatName: THREAD.chat, autoFocus: false });
        await annaShows({});
        expect(opened()).toEqual(['comments', null]);
        await annaShows(THREAD);
        await annaShows(null);
        expect(column()).toBeNull();
        expect(historyIndex()).toBe(1);
        // Follow moves the view itself.
        expect(reveal).not.toHaveBeenCalled();
    });

    test('the thread you edit keeps its form as they open it too', async () => {
        await followAnna({}, [`/?chat=${THREAD.chat}`]);
        await click(button('Edit'));
        await type('Title', 'A new title');
        await annaShows(THREAD);
        expect(opened()).toEqual([null, THREAD.chat]);
        expect(editDialog()?.querySelector('input')?.value).toBe('A new title');
    });

    // The open is asked for before the URL has it, and the question may refuse it.
    test('another thread they open while you edit asks first, and Keep editing keeps the URL, the form and its text', async () => {
        addCard('card-2', 'thread-2.eigenchat');
        await editOpenThread();
        await act(async () => setFollow({ follows: true, watchedId: 7 }));
        await annaShows({ chat: 'thread-2.eigenchat' });
        expect(question()).toBeDefined();
        await answer('Keep editing');
        expect(opened()).toEqual(['comments', THREAD.chat]);
        expect(editDialog()?.querySelector('input')?.value).toBe('A new title');
    });

    test('a thread stays open as Follow ends, without a jump to its anchor', async () => {
        anchorCard();
        await followAnna();
        await annaShows(THREAD);
        await act(async () => setFollow({}));
        await annaShows(null);
        expect(opened()).toEqual([null, THREAD.chat]);
        expect(reveal).not.toHaveBeenCalled();
    });

    test('a column you have open stays while they show none, are gone or come back', async () => {
        await followAnna({}, ['/?panel=activity']);
        await annaShows(null);
        expect(opened()).toEqual(['activity', null]);
        await annaShows(THREAD);
        // A tab that just loaded has said nothing yet.
        for (const state of [null, {}]) {
            await act(async () => receivePeers(provider, { 7: state }));
            await settle();
            expect(opened()).toEqual(['activity', THREAD.chat]);
        }
    });

    test('a column you close stays closed until they open something else', async () => {
        await followAnna();
        await annaShows(THREAD);
        await click(button('Close'));
        await annaShows(THREAD);
        expect(column()).toBeNull();
        await annaShows(null);
        expect(historyIndex()).toBe(1);
        await annaShows({});
        expect(opened()).toEqual(['comments', null]);
    });

    test('a column you close stays closed as their tab goes out of sight and comes back', async () => {
        await followAnna();
        await annaShows(THREAD);
        await click(button('Close'));
        for (const watchedId of [null, 7]) {
            await act(async () => setFollow({ follows: true, watchedId }));
            await settle();
        }
        expect(column()).toBeNull();
    });

    test('an unsent reply keeps its thread open until it is sent', async () => {
        await followAnna();
        await annaShows(THREAD);
        await act(async () => setDraft?.(true));
        await annaShows({});
        await annaShows(null);
        expect(opened()).toEqual([null, THREAD.chat]);
        await act(async () => setDraft?.(false));
        await annaShows({});
        expect(opened()).toEqual(['comments', null]);
    });

    test('your activity comes back as they close the thread that took its place', async () => {
        await followAnna({}, ['/?panel=activity']);
        await annaShows(THREAD);
        await annaShows(null);
        expect(opened()).toEqual(['activity', null]);
    });

    test('a thread this document has no comment for leaves yours open', async () => {
        await followAnna({}, [`/?chat=${THREAD.chat}`]);
        await annaShows({ chat: 'other.eigenchat' });
        expect(opened()).toEqual([null, THREAD.chat]);
    });

    test('on a phone nothing opens, since the column would cover the document', async () => {
        await followAnna({ isMobile: true });
        await annaShows(THREAD);
        expect(column()).toBeNull();
    });

    test('only while someone follows you, your tab says what its column shows, and never the activity', async () => {
        const send = spyOn(provider.awareness, 'setLocalStateField');
        const sent = () => send.mock.calls.filter(([field]) => field === 'comments').map(([, comments]) => comments);
        await openCanvas(['/?panel=comments']);
        expect(sent()).toEqual([]);
        await act(async () => setFollow({ publishes: true }));
        await click(listRow());
        await click(button('Close'));
        await act(async () => history.push('/?panel=activity'));
        await settle();
        await act(async () => history.push('/?panel=comments'));
        await settle();
        expect(sent()).toEqual([{}, THREAD, null, {}]);
        // Nothing rather than closed, or who follows you next would close theirs before they hear what is open.
        await act(async () => setFollow({}));
        expect(sent()).toEqual([{}, THREAD, null, {}, undefined]);
    });
});
