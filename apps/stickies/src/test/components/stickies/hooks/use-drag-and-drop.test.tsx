// A drop on a Stickies board, through the real board, a mouse and a real document. The card or column lands where it is
// let go, every card stays in exactly one column, an Alt-drop leaves a copy with a thread of its own, one ⌘Z takes back
// the drop alone, and what a colleague changed meanwhile stays.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { getIdArray, getIdArrayRoot, getItemMapRoot, readBoard } from '@workspace/lib/collab';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { DRIVE_MIME_STICKIES } from '@workspace/lib/types/drive';
import { offlinePresence } from '@workspace/ui/test/awareness-peers';
import { drivePath } from '@workspace/ui/test/drive-path';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { LAYOUT } from '@workspace/ui/test/layout-value';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import * as Y from 'yjs';

installHappyDom();

const { act, createElement, useEffect, useRef } = await import('react');
const router = await import('@tanstack/react-router');
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realCollab = { ...(await import('@workspace/lib/collab')) };
const realDrive = { ...(await import('@workspace/lib/drive')) };

let doc = new Y.Doc();
let undoManager = new Y.UndoManager(doc.getMap('columns'));
const provider = offlinePresence();
const recorded: object[] = [];
let chats = 0;

const session = { user: { id: 'ann'.padEnd(32, '0'), email: 'ann@example.com' } };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session }));
// A board that loaded, with no server behind it.
mock.module('@workspace/lib/collab', () => ({
    ...realCollab,
    useCollabDoc: ({ onInit }: Parameters<typeof realCollab.useCollabDoc>[0]) => {
        const docRef = useRef(doc);
        const init = useRef(onInit);
        useEffect(() => init.current?.({ doc, provider, undoManager }), []);
        return { doc, docRef, provider, undoManager, loaded: true };
    },
}));
const createChat = { mutateAsync: async () => ({ name: `new-${++chats}.eigenchat` }) };
const history = { mutate: (event: object) => recorded.push(event) };
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    useCreateDriveItem: () => createChat,
    useRecordHistory: () => history,
}));

// happy-dom lays nothing out: columns stand side by side with their cards below the title, and the dragged picture is
// as large as the inline style dnd-kit gives it.
const elementPrototype = HTMLElement.prototype;
const realRect = Object.getOwnPropertyDescriptor(elementPrototype, 'getBoundingClientRect');
const COLUMN = { pitch: 300, width: 280, height: 800 };
const CARD = { top: 60, pitch: 110, height: 100 };
const anchored = (root: ParentNode, kind: string) => [
    ...root.querySelectorAll<HTMLElement>(`[data-search-anchor^="${kind}:"]`),
];
Object.defineProperty(elementPrototype, 'getBoundingClientRect', {
    configurable: true,
    value(this: HTMLElement) {
        const anchor = this.dataset.searchAnchor;
        const column = this.closest<HTMLElement>('[data-search-anchor^="column:"]');
        const overlay = this.closest<HTMLElement>('[style*="fixed"]');
        if (overlay) {
            const { left, top, width, height } = overlay.style;
            const [x, y, w, h] = [left, top, width, height].map((size) => Number.parseFloat(size) || 0);
            return new DOMRect(x, y, w, h);
        }
        if (!anchor || !column) return new DOMRect();
        const left = anchored(document, 'column').indexOf(column) * COLUMN.pitch;
        if (anchor.startsWith('column:')) return new DOMRect(left, 0, COLUMN.width, COLUMN.height);
        const nth = anchored(column, 'card').indexOf(this);
        return new DOMRect(left, CARD.top + nth * CARD.pitch, COLUMN.width, CARD.height);
    },
});
afterAll(() => {
    if (realRect) Object.defineProperty(elementPrototype, 'getBoundingClientRect', realRect);
    else Reflect.deleteProperty(elementPrototype, 'getBoundingClientRect');
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/collab', () => realCollab);
    mock.module('@workspace/lib/drive', () => realDrive);
    provider.destroy();
});

const { StickiesBoard } = await import('../../../../components/stickies/board');
const { PreviewProvider } = await import('@workspace/ui/components/preview-provider');
const { eigenDocEditorValidateSearch } = await import('@workspace/ui/components/drive');
const { CommandPaletteProvider } = await import('@workspace/ui/components/layout/app');
const { LayoutContext } = await import('@workspace/ui/components/layout/app/layout-context');

const columnOf = (from: Y.Doc, id: string) => {
    const column = getItemMapRoot(from, 'columns').get(id);
    const cards = getIdArray(column, 'taskIds');
    if (!(column instanceof Y.Map) || !cards) throw new Error(`no column ${id}`);
    return { column, cards };
};
function addCard(to: Y.Doc, columnId: string, id: string, at: number) {
    const card = new Y.Map<unknown>([
        ['title', `Card ${id}`],
        ['description', ''],
        ['chatName', `${id}.eigenchat`],
    ]);
    getItemMapRoot(to, 'tasks').set(id, card);
    columnOf(to, columnId).cards.insert(at, [id]);
}

beforeEach(() => {
    doc = new Y.Doc();
    recorded.length = 0;
    chats = 0;
    for (const [id, cards] of Object.entries({ todo: ['a', 'b', 'c'], doing: ['d', 'e'], done: [] })) {
        const column = new Y.Map<unknown>([
            ['title', id],
            ['taskIds', new Y.Array<string>()],
        ]);
        getItemMapRoot(doc, 'columns').set(id, column);
        for (const [at, card] of cards.entries()) addCard(doc, id, card, at);
    }
    getIdArrayRoot(doc, 'columnOrder').push(['todo', 'doing', 'done']);
    // It merges every edit nothing seals off, however fast the run.
    const scope = [doc.getMap('columns'), doc.getMap('tasks'), doc.getArray('columnOrder')];
    undoManager = new Y.UndoManager(scope, { captureTimeout: Number.POSITIVE_INFINITY });
});

let unmount = async () => {};
afterEach(() => unmount());

async function openBoard() {
    const path = drivePath({ id: 'b1', mountId: 'm1', name: 'Board', type: 'stickies', mimeType: DRIVE_MIME_STICKIES });
    const board = createElement(StickiesBoard, {
        path,
        canWrite: true,
        chatFolderId: 'chats',
        mediaFolderId: null,
        onAccessDialogOpen: () => {},
    });
    const root = router.createRootRoute({
        component: () =>
            createElement(
                CommandPaletteProvider,
                null,
                createElement(PreviewProvider, null, createElement(router.Outlet)),
            ),
    });
    const page = router.createRoute({
        getParentRoute: () => root,
        path: '/',
        validateSearch: eigenDocEditorValidateSearch,
        component: () => board,
    });
    const memory = router.createRouter({
        routeTree: root.addChildren([page]),
        history: router.createMemoryHistory({ initialEntries: ['/'] }),
    });
    await memory.load();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ({ unmount } = await renderInDocument(
        createElement(
            LayoutContext.Provider,
            { value: LAYOUT },
            createElement(QueryClientProvider, { client }, createElement(router.RouterProvider, { router: memory })),
        ),
    ));
}

const mouse = (type: string, target: EventTarget, clientX: number, clientY: number) =>
    act(async () => {
        target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY }));
    });
const holdAlt = (altKey: boolean) =>
    act(async () => {
        window.dispatchEvent(new KeyboardEvent(altKey ? 'keydown' : 'keyup', { key: 'Alt', altKey }));
    });

const itemOf = (anchor: string) => {
    const item = document.querySelector<HTMLElement>(`[data-search-anchor="${anchor}"]`);
    if (!item) throw new Error(`no ${anchor} on the board`);
    return item;
};

// Lifts one item and carries it over another, and hands back the drop, so a test can do something in between.
async function carry(from: string, over: string): Promise<() => Promise<void>> {
    const item = itemOf(from);
    const start = item.getBoundingClientRect();
    const end = itemOf(over).getBoundingClientRect();
    const [x, y] = [start.left + 10, start.top + 10];
    const [toX, toY] = [x + end.left - start.left, y + end.top - start.top];
    // A column is dragged by its title.
    await mouse('mousedown', from.startsWith('column:') ? (item.firstElementChild ?? item) : item, x, y);
    await mouse('mousemove', document, x + 10, y);
    await mouse('mousemove', document, toX, toY);
    return () => mouse('mouseup', document, toX, toY);
}
const drag = async (from: string, over: string) => (await carry(from, over))();

// The cards of each column in the document, in the board's order.
const shown = () => {
    const { columns, columnOrder } = readBoard(doc);
    return columnOrder.map((id) => [id, ...columns[id].taskIds].join(' '));
};
const title = () => columnOf(doc, 'todo').column.get('title');
const undo = () => act(async () => void undoManager.undo());
const START = ['todo a b c', 'doing d e', 'done'];

// An edit of your own, just before the drop or just after it, that the drop's undo step must not hold.
const rename = (title: string) => act(async () => void columnOf(doc, 'todo').column.set('title', title));

test.each([
    ['on a card of another column takes its place', 'card:a', 'card:e', ['todo b c', 'doing d a e', 'done']],
    ['on an empty column goes into it', 'card:a', 'column:done', ['todo b c', 'doing d e', 'done a']],
    ['further down its own column', 'card:a', 'card:c', ['todo b c a', 'doing d e', 'done']],
    ['further up its own column', 'card:c', 'card:a', ['todo c a b', 'doing d e', 'done']],
    ['by its title on another column', 'column:todo', 'column:done', ['doing d e', 'done', 'todo a b c']],
])('a drop %s, and one undo takes back only that', async (_, from, over, after) => {
    await openBoard();
    await rename('First things');
    await drag(from, over);
    await rename('Later');
    expect(shown()).toEqual(after);

    await undo();
    expect([title(), ...shown()]).toEqual(['First things', ...after]);
    await undo();
    expect([title(), ...shown()]).toEqual(['First things', ...START]);
});

test('a card dropped in another column is in the history, and one moved in its own is not', async () => {
    await openBoard();
    await drag('card:a', 'card:c');
    await drag('card:a', 'card:e');
    expect(recorded).toEqual([
        { eventType: 'card-moved', details: { card: 'Card a', toColumn: 'doing', cardId: 'a' } },
    ]);
});

test('a card let go where it was lifted writes nothing', async () => {
    await openBoard();
    let updates = 0;
    doc.on('update', () => updates++);
    await drag('card:b', 'card:b');
    expect([updates, undoManager.canUndo()]).toEqual([0, false]);
    // The same drag to another card does write, so the first one was a drag too.
    await drag('card:b', 'card:c');
    expect(updates).toBe(1);
});

test('an Alt-drop leaves the card and puts a copy with a thread of its own in one undo step', async () => {
    await openBoard();
    await rename('First things');
    const drop = await carry('card:a', 'card:e');
    await holdAlt(true);
    await drop();
    await holdAlt(false);
    await waitUntil(() => recorded.length === 1, 'the copy');

    const [copyId] = columnOf(doc, 'doing').cards.toArray().slice(1);
    expect(shown()).toEqual(['todo a b c', `doing d ${copyId} e`, 'done']);
    const read = (id: string) => {
        const card = getItemMapRoot(doc, 'tasks').get(id);
        return card instanceof Y.Map ? [card.get('title'), card.get('chatName')] : undefined;
    };
    expect([read('a'), read(copyId)]).toEqual([
        ['Card a', 'a.eigenchat'],
        ['Card a', 'new-1.eigenchat'],
    ]);

    expect(recorded).toEqual([
        { eventType: 'card-added', details: { card: 'Card a', toColumn: 'doing', cardId: copyId } },
    ]);

    await rename('Later');
    await undo();
    expect([title(), read(copyId)]).toEqual(['First things', ['Card a', 'new-1.eigenchat']]);
    await undo();
    expect([title(), ...shown()]).toEqual(['First things', ...START]);
    expect(read(copyId)).toBeUndefined();
});

// A colleague's tab on the same document. What it does arrives here when it says so.
function colleague() {
    const theirs = new Y.Doc();
    Y.applyUpdate(theirs, Y.encodeStateAsUpdate(doc));
    const arrive = () =>
        act(async () => {
            Y.applyUpdate(doc, Y.encodeStateAsUpdate(theirs, Y.encodeStateVector(doc)), 'colleague');
        });
    return { theirs, arrive };
}

// The card added above pushes the others down, so another card is under the mouse at the drop.
test('a drop lands on the card under the mouse when a colleague changes both columns during the drag, and undo keeps theirs', async () => {
    await openBoard();
    const drop = await carry('card:b', 'card:e');
    const { theirs, arrive } = colleague();
    addCard(theirs, 'doing', 'x', 0);
    columnOf(theirs, 'todo').cards.delete(0, 1);
    columnOf(theirs, 'done').cards.push(['a']);
    await arrive();
    await drop();
    expect(shown()).toEqual(['todo c', 'doing x b d e', 'done a']);

    await undo();
    expect(shown()).toEqual(['todo b c', 'doing x d e', 'done a']);
});

test('a card you and a colleague moved at once is in one column again after the next drop', async () => {
    await openBoard();
    const { theirs, arrive } = colleague();
    columnOf(theirs, 'todo').cards.delete(0, 1);
    columnOf(theirs, 'done').cards.push(['a']);
    await drag('card:a', 'card:d');
    await arrive();
    expect(shown()).toEqual(['todo b c', 'doing a d e', 'done a']);

    await drag('card:c', 'card:b');
    expect(shown()).toEqual(['todo c b', 'doing d e', 'done a']);
});
