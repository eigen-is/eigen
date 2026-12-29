// The board opens a card in its own dialog, and the open thread is the route's ?chat=, as in every editor: a link, an
// activity row and a click on a card open it through the URL, and closing the dialog takes ?chat= out again. A copied
// card's ?card= becomes its ?chat= by replace. The activity is a column under the toolbar at ?panel=activity, which
// covers the board on a phone without remounting it, and shares its entry with a card it opens.
import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { getIdArray, readBoard } from '@workspace/lib/collab';
import type { useCommentFilter } from '@workspace/lib/comments';
import { testRef } from '@workspace/lib/test/reference';
import { DRIVE_MIME_STICKIES } from '@workspace/lib/types/drive';
import type { FileEvent } from '@workspace/lib/types/file-history';
import type { DocumentPeople } from '@workspace/ui/components/collab';
import { offlinePresence, receivePeers } from '@workspace/ui/test/awareness-peers';
import { drivePath } from '@workspace/ui/test/drive-path';
import { type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { LAYOUT } from '@workspace/ui/test/layout-value';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import type { ReactNode } from 'react';
import * as Y from 'yjs';

installHappyDom();

type ToolbarProps = {
    onToggleActivity?: () => void;
    activityOpen?: boolean;
    filter: ReturnType<typeof useCommentFilter>;
    filterCount?: number;
};

// The props the toolbar, the find bar's provider and the first column were last rendered with.
const seen: {
    onCardOpen?: (id: string) => void;
    cardTitles?: string[];
    toolbar?: ToolbarProps;
    rightSlot?: 'panel' | 'detail';
    onSearchOpenChange?: (open: boolean) => void;
    documentPeople?: DocumentPeople | null;
} = {};
let provider: ReturnType<typeof offlinePresence> | null = null;
let doc = new Y.Doc();
let undoManager: Y.UndoManager | null = null;
// The board's column mounts, so a remount shows.
let mounts = 0;
// How often the board drew its column, and a memoized card in it, such as SortableCard.
let columnRenders = 0;
let cardRenders = 0;

const { act, createElement, memo, useEffect, useSyncExternalStore } = await import('react');
const { useDraggable } = await import('@dnd-kit/core');
// The socket's state, which drops on a disconnect and comes back on the next sync. The first sync happened.
let isSynced = true;
const syncListeners = new Set<() => void>();
const setSynced = (next: boolean) =>
    act(async () => {
        isSynced = next;
        for (const listener of syncListeners) listener();
    });
const subscribeSync = (listener: () => void) => {
    syncListeners.add(listener);
    return () => syncListeners.delete(listener);
};
const router = await import('@tanstack/react-router');
const { QueryClientProvider } = await import('@tanstack/react-query');
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realCards = { ...(await import('@workspace/ui/components/cards')) };
const realLayout = { ...(await import('@workspace/ui/components/layout/app')) };
const realSearch = { ...(await import('@workspace/ui/components/search/doc-search-provider')) };
const realBoard = { ...(await import('../../../components/stickies/hooks/use-board')) };
const realPresence = { ...(await import('../../../components/stickies/hooks/use-stickies-presence')) };
const realToolbar = { ...(await import('../../../components/stickies/toolbar')) };
const realColumn = { ...(await import('../../../components/stickies/column')) };
const Children = ({ children }: { children?: ReactNode }) => children;
const Nothing = () => null;
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => ({ user: { id: 'u1'.padEnd(32, '0'), email: 'ann@example.com' } }),
}));
mock.module('@workspace/ui/components/cards', () => ({ ...realCards, CardFormDialog: Nothing }));
mock.module('@workspace/ui/components/layout/app', () => ({
    ...realLayout,
    CollabDocumentGate: Children,
    UnsyncedEditsGuard: Nothing,
}));
mock.module('@workspace/ui/components/search/doc-search-provider', () => ({
    ...realSearch,
    DocSearchProvider: (props: {
        rightSlot?: 'panel' | 'detail';
        onOpenChange?: (open: boolean) => void;
        children?: ReactNode;
    }) => {
        seen.rightSlot = props.rightSlot;
        seen.onSearchOpenChange = props.onOpenChange;
        return props.children;
    },
}));
mock.module('../../../components/stickies/hooks/use-board', () => ({
    useBoard: () => ({
        isSynced: useSyncExternalStore(subscribeSync, () => isSynced),
        board: readBoard(doc),
        isAddColumnDialogOpen: false,
        setIsAddColumnDialogOpen: () => {},
        handleAddColumn: () => {},
        deleteCardFromBoard: () => {},
        offline: false,
        loaded: true,
        storageUnavailable: false,
        storageGone: false,
        unsyncedEdits: false,
        yjsDoc: doc,
        undoManager,
        provider,
    }),
}));
mock.module('../../../components/stickies/hooks/use-stickies-presence', () => ({
    useStickiesPresence: realPresence.useStickiesPresence,
    useCardPresence: () => new Map(),
}));
mock.module('../../../components/stickies/toolbar', () => ({
    Toolbar: (props: ToolbarProps) => {
        seen.toolbar = props;
        return createElement('div', { 'data-testid': 'toolbar' });
    },
}));
const DraggableCard = memo(function DraggableCard() {
    useDraggable({ id: 'card-1' });
    cardRenders++;
    return null;
});
mock.module('../../../components/stickies/column', () => ({
    Column: (props: { onCardOpen?: (id: string) => void; cards: { title: string }[] }) => {
        columnRenders++;
        seen.onCardOpen = props.onCardOpen;
        seen.cardTitles = props.cards.map((card) => card.title);
        useEffect(() => {
            mounts++;
        }, []);
        const cards = props.cards.map((_, index) => createElement(DraggableCard, { key: index }));
        // A list in a list, the shape Follow measures.
        const list = createElement('div', null, createElement('div', null, cards));
        return createElement('div', { 'data-testid': 'board-column' }, list);
    },
}));
// Every request hangs, so the comment rows are what the test sets.
const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(() => new Promise<Response>(() => {}), { preconnect: fetch.preconnect }),
);
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/ui/components/cards', () => realCards);
    mock.module('@workspace/ui/components/layout/app', () => realLayout);
    mock.module('@workspace/ui/components/search/doc-search-provider', () => realSearch);
    mock.module('../../../components/stickies/hooks/use-board', () => realBoard);
    mock.module('../../../components/stickies/hooks/use-stickies-presence', () => realPresence);
    mock.module('../../../components/stickies/toolbar', () => realToolbar);
    mock.module('../../../components/stickies/column', () => realColumn);
    fetchSpy.mockRestore();
});

const { commentKeys } = await import('@workspace/lib/chat');
const { driveKeys } = await import('@workspace/lib/drive');
const { StickiesBoard } = await import('../../../components/stickies/board');
const { PreviewProvider } = await import('@workspace/ui/components/preview-provider');
const { eigenDocEditorValidateSearch } = await import('@workspace/ui/components/drive');
const { LayoutContext } = await import('@workspace/ui/components/layout/app/layout-context');

const path = drivePath({ id: 'b1', mountId: 'm1', name: 'Board', type: 'stickies', mimeType: DRIVE_MIME_STICKIES });

beforeEach(() => {
    isSynced = true;
    mounts = 0;
    undoManager = null;
    provider = null;
    doc = new Y.Doc();
    const card = new Y.Map<unknown>();
    card.set('title', 'Ship it');
    card.set('description', '');
    card.set('chatName', 'ship.eigenchat');
    doc.getMap('tasks').set('card-1', card);
    // The card is on the board while a column lists it.
    const column = new Y.Map<unknown>();
    column.set('title', 'To do');
    column.set('taskIds', Y.Array.from(['card-1']));
    doc.getMap('columns').set('col', column);
    doc.getArray('columnOrder').push(['col']);
});

let unmount = async () => {};
afterEach(() => unmount());

let history: ReturnType<typeof router.createMemoryHistory> = router.createMemoryHistory();
const param = (name: string) => new URLSearchParams(history.location.search).get(name);
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
const dialogText = () => document.querySelector('[role="dialog"]')?.textContent ?? null;
async function closeDialog() {
    const close = document.querySelector<HTMLElement>('[role="dialog"] button[aria-label="Close"]');
    if (!close) throw new Error('no Close button');
    await act(async () => close.click());
    await settle();
}

// The activity's one row, a card added to the board.
const cardAdded: FileEvent = {
    id: 'e1',
    pathId: 'b1',
    pathName: 'Board',
    pathType: 'file',
    actor: testRef('bob@example.com'),
    createdAt: new Date('2026-11-01T10:00:00Z'),
    eventType: 'card-added',
    details: { card: 'Ship it', toColumn: 'To do', cardId: 'card-1' },
};

// The board under a route that reads the editor search, as the board route does.
// A browser history runs the router's blockers on back, which a memory history skips.
async function openBoard(entries: string[], { browser = false, isMobile = false, canWrite = true } = {}) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    queryClient.setQueryData(commentKeys.list('owner-1', 'm1', 'b1'), []);
    queryClient.setQueryData(driveKeys.effectiveMembers('owner-1', 'm1', 'b1'), []);
    queryClient.setQueryData(driveKeys.fileHistory('owner-1', 'm1', 'b1', 50), [cardAdded]);
    function Page() {
        return createElement(StickiesBoard, {
            path,
            canWrite,
            chatFolderId: 'chat-1',
            mediaFolderId: null,
            onAccessDialogOpen: () => {},
        });
    }
    const root = router.createRootRoute({
        component: () => createElement(PreviewProvider, null, createElement(router.Outlet)),
    });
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
    const setDocumentPeople = (people: DocumentPeople | null) => {
        seen.documentPeople = people;
    };
    const layout = { ...LAYOUT, isMobile, setDocumentPeople };
    ({ unmount } = await renderInDocument(
        createElement(
            LayoutContext.Provider,
            { value: layout },
            createElement(
                QueryClientProvider,
                { client: queryClient },
                createElement(router.RouterProvider, { router: memory }),
            ),
        ),
    ));
    await settle();
}

test.each([
    ['a writer', true],
    ['a reader', false],
])('a render of the board leaves the cards of %s alone', async (_who, canWrite) => {
    await openBoard(['/'], { canWrite });
    const before = { columnRenders, cardRenders };
    await setSynced(false);
    expect(columnRenders).toBeGreaterThan(before.columnRenders);
    expect(cardRenders).toBe(before.cardRenders);
});

// A card with no thread is no card, such as one an older board stored, so the board leaves it out.
test('a card without a chatName is left out, and the board shows its other cards', async () => {
    doc.transact(() => {
        doc.getMap('tasks').set('card-2', new Y.Map());
        getIdArray(doc.getMap('columns').get('col'), 'taskIds')?.push(['card-2']);
    });
    await openBoard(['/']);
    expect(seen.cardTitles).toEqual(['Ship it']);
});

test('a card a peer strips of its thread leaves the board', async () => {
    await openBoard(['/']);
    const card = doc.getMap('tasks').get('card-1');
    if (!(card instanceof Y.Map)) throw new Error('no card');
    await act(async () => card.delete('chatName'));
    expect(seen.cardTitles).toEqual([]);
});

test("a link's ?chat= opens the board's dialog, and closing it takes ?chat= out", async () => {
    await openBoard(['/', '/?chat=ship.eigenchat']);
    expect(dialogText()).toContain('Ship it');
    await closeDialog();
    expect(param('chat')).toBeNull();
    expect(history.location.state.__TSR_index).toBe(1);
    expect(dialogText()).toBeNull();
});

test('a click on a card writes ?chat=, and closing goes back', async () => {
    await openBoard(['/']);
    await act(async () => seen.onCardOpen?.('card-1'));
    await settle();
    expect(param('chat')).toBe('ship.eigenchat');
    expect(dialogText()).toContain('Ship it');
    await closeDialog();
    expect(param('chat')).toBeNull();
    expect(history.location.state.__TSR_index).toBe(0);
});

test("a card link's ?card= becomes the card's ?chat= by replace, and closing it replaces too", async () => {
    await openBoard(['/', '/?card=card-1']);
    expect(param('card')).toBeNull();
    expect(param('chat')).toBe('ship.eigenchat');
    expect(history.location.state.__TSR_index).toBe(1);
    expect(dialogText()).toContain('Ship it');
    await closeDialog();
    expect(param('chat')).toBeNull();
    expect(history.location.state.__TSR_index).toBe(1);
    expect(dialogText()).toBeNull();
});

test('a ?card= that names no card is dropped by replace', async () => {
    await openBoard(['/', '/?card=card-9']);
    expect(param('card')).toBeNull();
    expect(param('chat')).toBeNull();
    expect(history.location.state.__TSR_index).toBe(1);
    expect(dialogText()).toBeNull();
});

test('a ?chat= that names no card is dropped by replace', async () => {
    await openBoard(['/', '/?chat=unknown.eigenchat']);
    await settle();
    expect(param('chat')).toBeNull();
    expect(history.location.state.__TSR_index).toBe(1);
});

test('a dropped connection keeps the open thread, its URL and an edit in progress', async () => {
    await openBoard(['/', '/?chat=ship.eigenchat']);
    await act(async () => document.querySelector<HTMLElement>('[role="dialog"] button[aria-label="Edit"]')?.click());
    await type('Title', 'Ship it today');
    await setSynced(false);
    await settle();
    await setSynced(true);
    await settle();
    expect(param('chat')).toBe('ship.eigenchat');
    expect(history.location.state.__TSR_index).toBe(1);
    expect(document.querySelector<HTMLInputElement>('[role="dialog"] input')?.value).toBe('Ship it today');
});

// Back, or a second link, closes or switches the card without the dialog's own close, so a changed edit form asks
// through the router first, and the edit ends with its card, so the card opens again in its view.
const editButton = () => document.querySelector<HTMLElement>('[role="dialog"] button[aria-label="Edit"]');
const question = () =>
    [...document.querySelectorAll('[role="dialog"]')].find((d) => d.textContent?.includes('Discard changes?'));
const questionButton = (name: string) => {
    const found = [...(question()?.querySelectorAll<HTMLElement>('button') ?? [])].find((b) => b.textContent === name);
    if (!found) throw new Error(`no ${name} button`);
    return found;
};
const back = async () => {
    await act(async () => history.back());
    await settle();
};

test('back with a changed edit form asks first, and Keep editing keeps the URL and the form', async () => {
    await openBoard(['/'], { browser: true });
    await act(async () => seen.onCardOpen?.('card-1'));
    await settle();
    await act(async () => editButton()?.click());
    await type('Title', 'Ship it today');
    await back();
    expect(question()).toBeDefined();
    await act(async () => questionButton('Keep editing').click());
    await settle();
    expect(param('chat')).toBe('ship.eigenchat');
    expect(document.querySelector<HTMLInputElement>('[role="dialog"] input')?.value).toBe('Ship it today');
});

test('Discard on back closes the card, which opens again in its view', async () => {
    await openBoard(['/'], { browser: true });
    await act(async () => seen.onCardOpen?.('card-1'));
    await settle();
    await act(async () => editButton()?.click());
    await type('Title', 'Ship it today');
    await back();
    await act(async () => questionButton('Discard').click());
    await settle();
    expect(param('chat')).toBeNull();
    expect(dialogText()).toBeNull();

    await act(async () => seen.onCardOpen?.('card-1'));
    await settle();
    expect(editButton()).not.toBeNull();
    expect(document.querySelector('[role="dialog"] input')).toBeNull();
});

test('back from an unchanged edit closes at once, and the card opens again in its view', async () => {
    await openBoard(['/']);
    await act(async () => seen.onCardOpen?.('card-1'));
    await settle();
    await act(async () => editButton()?.click());
    await back();
    expect(question()).toBeUndefined();
    expect(param('chat')).toBeNull();

    await act(async () => seen.onCardOpen?.('card-1'));
    await settle();
    expect(editButton()).not.toBeNull();
});

test("the dialog's X on a changed edit asks once, and Discard closes the card and takes ?chat= out", async () => {
    await openBoard(['/'], { browser: true });
    await act(async () => seen.onCardOpen?.('card-1'));
    await settle();
    await act(async () => editButton()?.click());
    await type('Title', 'Ship it today');
    await act(async () => document.querySelector<HTMLElement>('[data-slot="dialog-close"]')?.click());
    await settle();
    await act(async () => questionButton('Discard').click());
    await settle();
    expect(question()).toBeUndefined();
    expect(param('chat')).toBeNull();
    expect(dialogText()).toBeNull();
});

const column = () => document.querySelector<HTMLElement>('[data-slot="detail-column"] > div');
// The row the column sits in, beside the board and under the toolbar.
const slotRow = () => document.querySelector('[data-slot="detail-column"]')?.parentElement;
const columnButton = (name: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('[data-slot="detail-column"] button')].find(
        (b) => b.getAttribute('aria-label') === name || b.textContent === name,
    );
const boardHidden = () => document.querySelector('[data-testid="board-column"]')?.closest('.hidden') != null;
const toggleActivity = async () => {
    await act(async () => seen.toolbar?.onToggleActivity?.());
    await settle();
};
const pressEscape = async () => {
    await act(async () => {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await settle();
};

test('the toolbar gets the number of cards a filter lets through, and none without a filter', async () => {
    await openBoard(['/']);
    expect(seen.toolbar?.filterCount).toBeUndefined();
    await act(async () => seen.toolbar?.filter.setAssignee('unassigned'));
    expect(seen.toolbar?.filterCount).toBe(1);
    await act(async () => seen.toolbar?.filter.setAssignee('me'));
    expect(seen.toolbar?.filterCount).toBe(0);
    await act(async () => seen.toolbar?.filter.clear());
    expect(seen.toolbar?.filterCount).toBeUndefined();
});

test("the toolbar's Activity pushes ?panel=activity and shows the list under the toolbar; X goes back", async () => {
    await openBoard(['/']);
    await toggleActivity();
    expect(param('panel')).toBe('activity');
    expect(history.location.state.__TSR_index).toBe(1);
    expect(seen.toolbar?.activityOpen).toBe(true);
    expect(column()?.classList.contains('app-panel')).toBe(true);
    expect(column()?.classList.contains('app-right-slot')).toBe(true);
    expect(column()?.querySelector('.eigen-toolbar-title')?.textContent).toBe('Activity');
    expect(slotRow()?.querySelector('[data-testid="board-column"]')).not.toBeNull();
    expect(slotRow()?.querySelector('[data-testid="toolbar"]')).toBeNull();
    expect(seen.rightSlot).toBe('panel');

    await act(async () => columnButton('Close')?.click());
    await settle();
    expect(param('panel')).toBeNull();
    expect(history.location.state.__TSR_index).toBe(0);
    expect(column()).toBeNull();
    expect(seen.rightSlot).toBeUndefined();
});

test('on a link Esc closes the activity by replace, and the toggle closes it too', async () => {
    await openBoard(['/', '/?panel=activity']);
    expect(column()).not.toBeNull();
    await pressEscape();
    expect(param('panel')).toBeNull();
    expect(history.location.state.__TSR_index).toBe(1);
    expect(column()).toBeNull();

    await toggleActivity();
    await toggleActivity();
    expect(param('panel')).toBeNull();
    expect(history.location.state.__TSR_index).toBe(1);
});

test("an activity row opens the card's dialog over the column, and closing the dialog leaves the column", async () => {
    await openBoard(['/']);
    await toggleActivity();
    await act(async () => column()?.querySelector<HTMLElement>('[role="button"]')?.click());
    await settle();
    expect(param('chat')).toBe('ship.eigenchat');
    expect(param('panel')).toBe('activity');
    expect(dialogText()).toContain('Ship it');
    expect(column()).not.toBeNull();

    // An Esc the dialog doesn't take still leaves the column alone while the dialog is open.
    await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    });
    await settle();
    expect(param('panel')).toBe('activity');
    await closeDialog();
    expect(param('chat')).toBeNull();
    expect(param('panel')).toBe('activity');
    expect(history.location.state.__TSR_index).toBe(1);
    expect(column()).not.toBeNull();
});

// The activity and the card it opened share one entry, so a delete leaves only the activity on it.
test('a card an activity row opened and then deleted leaves one entry: one X closes, and back opens nothing', async () => {
    await openBoard(['/', '/']);
    await toggleActivity();
    await act(async () => column()?.querySelector<HTMLElement>('[role="button"]')?.click());
    await settle();
    expect(param('chat')).toBe('ship.eigenchat');
    await act(async () => editButton()?.click());
    await act(async () => document.querySelector<HTMLElement>('[role="dialog"] button[aria-label="Delete"]')?.click());
    await settle();
    const confirm = [...document.querySelectorAll('[role="dialog"]')].find((d) =>
        d.textContent?.includes('Delete card'),
    );
    await act(async () => confirm?.querySelector<HTMLElement>('button[data-variant="destructive"]')?.click());
    await settle();
    expect(param('chat')).toBeNull();
    expect(param('panel')).toBe('activity');

    await act(async () => columnButton('Close')?.click());
    await settle();
    expect(column()).toBeNull();
    expect(param('panel')).toBeNull();
    expect(history.location.state.__TSR_index).toBe(1);
    await back();
    expect([param('panel'), param('chat'), column(), dialogText()]).toEqual([null, null, null, null]);
});

test('on a phone the activity covers the board, which never remounts, and ‹ Activity closes it', async () => {
    await openBoard(['/'], { isMobile: true });
    expect(seen.toolbar?.onToggleActivity).toBeDefined();
    await toggleActivity();
    expect(boardHidden()).toBe(true);
    expect(column()?.closest('.hidden')).toBeNull();
    expect(seen.rightSlot).toBeUndefined();
    expect(columnButton('Back')).toBeUndefined();
    await act(async () => columnButton('Activity')?.click());
    await settle();
    expect(param('panel')).toBeNull();
    expect(column()).toBeNull();
    expect(boardHidden()).toBe(false);
    expect(mounts).toBe(1);
});

test('on a phone the find bar opening closes the activity that covers it', async () => {
    await openBoard(['/', '/?panel=activity'], { isMobile: true });
    await act(async () => seen.onSearchOpenChange?.(true));
    await settle();
    expect(param('panel')).toBeNull();
    expect(boardHidden()).toBe(false);
});

test('⌘Z with the focus in the activity leaves the board alone, and on the board undoes', async () => {
    const MOD = /Mac|iP(hone|[oa]d)/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
    const columns = doc.getMap('columns');
    undoManager = new Y.UndoManager(columns);
    columns.set('col-2', new Y.Map());
    await openBoard(['/?panel=activity']);
    const close = columnButton('Close');
    await act(async () => close?.focus());
    await act(async () => {
        close?.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', bubbles: true, ...MOD }));
    });
    expect(columns.has('col-2')).toBe(true);

    await act(async () => close?.blur());
    await act(async () => {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', bubbles: true, ...MOD }));
    });
    expect(columns.has('col-2')).toBe(false);
});

// The browser snaps the board to its columns, and its own smooth scrolling and that snap would work against Follow.
describe('while you follow someone', () => {
    const ANNA = 'anna'.padEnd(32, '0');
    const ME = 'u1'.padEnd(32, '0');
    const user = { name: 'Anna', color: '#112233', userId: ANNA };
    const realFrames = { request: globalThis.requestAnimationFrame, cancel: globalThis.cancelAnimationFrame };
    let presence: ReturnType<typeof offlinePresence>;
    let frames: FrameRequestCallback[] = [];
    beforeEach(() => {
        presence = provider = offlinePresence();
        frames = [];
        // Follow asks for a frame in each frame, which happy-dom's stand-in would answer for ever.
        globalThis.requestAnimationFrame = (callback) => frames.push(callback);
        globalThis.cancelAnimationFrame = () => {};
    });
    afterEach(async () => {
        await unmount();
        presence.destroy();
        globalThis.requestAnimationFrame = realFrames.request;
        globalThis.cancelAnimationFrame = realFrames.cancel;
    });
    const scroller = () => {
        const found = document.querySelector<HTMLElement>('[data-testid="board-column"]')?.closest('[style]');
        if (!(found instanceof HTMLElement)) throw new Error('no board');
        return found;
    };
    const snap = () => [scroller().style.scrollSnapType, scroller().style.scrollBehavior];
    const scrollBoard = (left: number) =>
        act(async () => {
            scroller().scrollLeft = left;
            scroller().dispatchEvent(new Event('scroll'));
        });

    // Follows Anna, whose board stands at 120, until a key ends it.
    async function followAndStop(scrollLeft = 120) {
        await openBoard(['/']);
        await act(async () => receivePeers(presence, { 7: { user } }));
        expect(snap()).toEqual(['x mandatory', 'smooth']);
        const person = seen.documentPeople?.people[0];
        await act(async () => seen.documentPeople?.follow(person ?? null));
        expect(snap()).toEqual(['', '']);
        await scrollBoard(120);
        expect(snap()).toEqual(['', '']);
        for (const frame of frames.splice(0)) frame(0);
        await act(async () => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
            scroller().scrollLeft = scrollLeft;
        });
    }

    test('the board stops snapping, and snaps again from your own next scroll', async () => {
        await followAndStop();
        expect(seen.documentPeople?.followed).toBeNull();
        // Nothing moves under what ended Follow, nor at the last scroll event of Follow itself.
        expect(snap()).toEqual(['', '']);
        await scrollBoard(120);
        expect(snap()).toEqual(['', '']);
        await scrollBoard(140);
        expect(snap()).toEqual(['x mandatory', 'smooth']);
    });

    test('the board snaps again at once after input that both ended Follow and scrolled it', async () => {
        await followAndStop(180);
        expect(snap()).toEqual(['x mandatory', 'smooth']);
    });

    // One frame, and the page changes its URL and draws.
    const run = async () => {
        await act(async () => {
            for (const frame of frames.splice(0)) frame(0);
        });
        await settle();
    };
    const CARD = 'ship.eigenchat';
    const annaSees = (chat?: string) =>
        act(async () => {
            const view = { column: 'col', columns: {} };
            receivePeers(presence, { 7: { user, view, comments: chat ? { chat } : null } });
        });
    async function followAnnaTo(chat?: string, options: Parameters<typeof openBoard>[1] = {}) {
        await openBoard(options.browser ? ['/'] : ['/before', '/'], options);
        // happy-dom gives nothing a size, and a board without one doesn't move.
        Object.defineProperty(scroller(), 'clientWidth', { value: 1_000 });
        await annaSees(chat);
        await act(async () => seen.documentPeople?.follow(seen.documentPeople.people[0]));
        await run();
    }
    const following = () => seen.documentPeople?.followed?.userId;
    const press = (key: string) =>
        act(async () => {
            const target = document.querySelector('[role="dialog"]') ?? document.body;
            target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        });
    const selection = () => presence.awareness.getLocalState()?.selection;

    test('the card they have open opens, and closes with theirs in one step back', async () => {
        await followAnnaTo(CARD);
        expect(dialogText()).toContain('Ship it');
        expect(following()).toBe(ANNA);
        for (let i = 0; i < 5; i++) await run();
        expect(history.location.state.__TSR_index).toBe(2);
        await annaSees();
        await run();
        expect(dialogText()).toBeNull();
        expect(history.location.state.__TSR_index).toBe(1);
        expect(following()).toBe(ANNA);
    });

    test('your presence names no card that Follow opened, until Follow ends with it open', async () => {
        await followAnnaTo(CARD);
        expect(selection()).toEqual([]);
        await press('Escape');
        expect(following()).toBeUndefined();
        expect(dialogText()).toContain('Ship it');
        expect(selection()).toEqual(['card-1']);
        await closeDialog();
        expect(dialogText()).toBeNull();
        expect(selection()).toEqual([]);
    });

    test('a card you close with back stays closed until they open one again', async () => {
        await followAnnaTo(CARD);
        await back();
        await run();
        expect(dialogText()).toBeNull();
        await annaSees();
        await run();
        expect(history.location.state.__TSR_index).toBe(1);
        await annaSees(CARD);
        await run();
        expect(dialogText()).toContain('Ship it');
    });

    test('a card they delete while it is open closes once, never past the board', async () => {
        // A real browser goes back a moment later, so a second back in between would leave the board.
        await followAnnaTo(CARD, { browser: true });
        const goBack = spyOn(window.history, 'back');
        await act(async () => {
            doc.getMap('tasks').delete('card-1');
            receivePeers(presence, { 7: { user, view: { column: 'col', columns: {} }, comments: null } });
        });
        await settle();
        expect(dialogText()).toBeNull();
        expect(goBack).toHaveBeenCalledTimes(1);
        goBack.mockRestore();
    });

    test('a viewer gets the card without what changes it', async () => {
        await followAnnaTo(CARD, { canWrite: false });
        expect(dialogText()).toContain('Ship it');
        expect(editButton()).toBeNull();
    });

    test('a follower of yours hears which card you have open', async () => {
        await openBoard(['/', '/?chat=ship.eigenchat']);
        Object.defineProperty(scroller(), 'clientWidth', { value: 1_000 });
        await act(async () => receivePeers(presence, { 7: { user, following: ME } }));
        expect(presence.awareness.getLocalState()?.comments).toEqual({ chat: CARD });
    });

    test('a mouse on a dialog of the board is not a mouse on the board', async () => {
        await openBoard(['/', '/?chat=ship.eigenchat']);
        Object.defineProperty(scroller(), 'clientWidth', { value: 1_000 });
        await act(async () => receivePeers(presence, { 7: { user, following: ME } }));
        const send = spyOn(presence.awareness, 'setLocalStateField');
        // Over the column's header, since a card has no size here.
        const move = (target: Element | null) =>
            act(async () =>
                target?.dispatchEvent(new PointerEvent('pointermove', { clientX: 5, clientY: -1, bubbles: true })),
            );
        const mice = () => send.mock.calls.filter(([field]) => field === 'mouse').length;
        await move(document.querySelector('[role="dialog"]'));
        expect(mice()).toBe(0);
        await move(document.querySelector('[data-testid="board-column"]'));
        expect(mice()).toBe(1);
    });
});
