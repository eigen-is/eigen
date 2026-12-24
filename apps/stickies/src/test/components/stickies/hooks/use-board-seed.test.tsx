// A board whose doc syncs empty gets the default columns and a welcome card with its own thread, and a card stored
// without a thread gets one, but only for someone who may write it. A reader of a shared board would try to create the
// thread in the sharer's drive and write a board only their own screen shows. The same holds for the repair of a card
// no column lists.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import * as Y from 'yjs';

installHappyDom();

const createChat = mock(async (_input: { parentId: string; fileName: string }) => ({ name: 'task-chat' }));
const { isCommentCard } = await import('@workspace/lib/comments');
const { readBoard } = await import('@workspace/lib/collab');
let doc = new Y.Doc();

const { act, createElement, useEffect, useState } = await import('react');
const realCollab = { ...(await import('@workspace/lib/collab')) };
const realDrive = { ...(await import('@workspace/lib/drive')) };
const realAuth = { ...(await import('@workspace/lib/auth')) };
// What the open board's doc runs on a sync, which here comes only when a test asks for one.
let onDocSync = (_synced: boolean) => {};
mock.module('@workspace/lib/collab', () => ({
    ...realCollab,
    useCollabDoc: ({
        onInit,
        onSync,
    }: {
        onInit: (state: { doc: Y.Doc }) => () => void;
        onSync: (state: { doc: Y.Doc }, synced: boolean) => void;
    }) => {
        onDocSync = (synced) => onSync({ doc }, synced);
        useEffect(() => onInit({ doc }), []);
        // It stays true while the socket is down, so it doesn't say the tab is up to date.
        return { doc, loaded: true };
    },
}));
mock.module('@workspace/lib/drive', () => ({ ...realDrive, useCreateDriveItem: () => ({ mutateAsync: createChat }) }));
const ANN = 'ann'.padEnd(32, '0');
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => ({ user: { id: ANN, email: 'ann@example.com' } }),
    useIsGuest: () => false,
}));
afterAll(() => {
    mock.module('@workspace/lib/collab', () => realCollab);
    mock.module('@workspace/lib/drive', () => realDrive);
    mock.module('@workspace/lib/auth', () => realAuth);
});

const { useBoard } = await import('../../../../components/stickies/hooks/use-board');

let unmount = async () => {};
afterEach(async () => {
    await unmount();
    createChat.mockClear();
});

// One sync of the open board's doc, or the word that its socket dropped, with the threads it creates.
async function sync(synced = true) {
    await act(async () => {
        onDocSync(synced);
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

// Opens the board up to its first sync. Returns what gives its person write, with no sync after it.
async function openBoard(opensWithWrite: boolean) {
    let setCanWrite = (_canWrite: boolean) => {};
    function Board() {
        const [canWrite, setWrite] = useState(opensWithWrite);
        setCanWrite = setWrite;
        useBoard('owner-1', 'default', 'board-1', 'chats-1', canWrite);
        return null;
    }
    ({ unmount } = await renderInDocument(createElement(Board)));
    await sync();
    return () => act(async () => setCanWrite(true));
}

function addColumn(id: string) {
    const column = new Y.Map<unknown>();
    column.set('title', 'To Do');
    column.set('taskIds', new Y.Array<string>());
    doc.getMap('columns').set(id, column);
    doc.getArray<string>('columnOrder').push([id]);
}

// One column, and a card no column lists, which the repair puts in the first column.
function boardWithStrayCard() {
    doc = new Y.Doc();
    addColumn('c1');
    doc.getMap('tasks').set('t1', new Y.Map());
}

async function openEmptyBoard(canWrite: boolean) {
    doc = new Y.Doc();
    return openBoard(canWrite);
}

// A board whose one card was stored without a thread, under the undo manager the real doc builds.
function boardWithThreadlessCard(): { card: Y.Map<unknown>; undoManager: Y.UndoManager } {
    doc = new Y.Doc();
    const card = new Y.Map<unknown>();
    card.set('title', 'Old card');
    doc.getMap('tasks').set('card-1', card);
    const column = new Y.Map<unknown>();
    column.set('taskIds', Y.Array.from(['card-1']));
    doc.getMap('columns').set('col', column);
    doc.getArray('columnOrder').push(['col']);
    return {
        card,
        undoManager: new Y.UndoManager([doc.getMap('columns'), doc.getMap('tasks'), doc.getArray('columnOrder')]),
    };
}

test('a writer opening an empty board seeds the default columns and the welcome card with its thread', async () => {
    await openEmptyBoard(true);
    expect(createChat).toHaveBeenCalledTimes(1);
    expect(createChat.mock.calls[0][0].parentId).toBe('chats-1');
    const board = readBoard(doc);
    expect(board.columnOrder.map((id) => board.columns[id].title)).toEqual(['To Do', 'In Progress', 'Done']);
    expect(doc.getMap('tasks').size).toBe(1);
    // The writer is the creator of the welcome card and the columns, by id.
    const creators = [...doc.getMap('tasks').values(), ...doc.getMap('columns').values()].map((entry) =>
        entry instanceof Y.Map ? entry.get('creator') : undefined,
    );
    expect(creators).toEqual([ANN, ANN, ANN, ANN]);
});

test('a reader opening an empty board creates no thread and seeds nothing', async () => {
    await openEmptyBoard(false);
    expect(createChat).not.toHaveBeenCalled();
    expect(doc.getMap('columns').size).toBe(0);
    expect(doc.getMap('tasks').size).toBe(0);
});

test('a writer opening a board with a stray card files it in the first column', async () => {
    boardWithStrayCard();
    await openBoard(true);
    expect(readBoard(doc).columns.c1.taskIds).toEqual(['t1']);
});

test("a reader's board with a stray card stays as stored, since the server drops a reader's repair", async () => {
    boardWithStrayCard();
    let updates = 0;
    doc.on('update', () => updates++);
    await openBoard(false);
    expect(updates).toBe(0);
    expect(readBoard(doc).columns.c1.taskIds).toEqual([]);
});

test('a writer opening a board gives a card stored without a thread its own, which undo keeps', async () => {
    const { card, undoManager } = boardWithThreadlessCard();
    await openBoard(true);
    expect(createChat).toHaveBeenCalledTimes(1);
    expect(createChat.mock.calls[0][0].parentId).toBe('chats-1');
    expect(card.get('chatName')).toBe('task-chat');
    expect(isCommentCard(card)).toBe(true);
    undoManager.undo();
    expect(card.get('chatName')).toBe('task-chat');
});

test('a reader opening a board with a card stored without a thread writes nothing', async () => {
    const { card } = boardWithThreadlessCard();
    let updates = 0;
    doc.on('update', () => updates++);
    await openBoard(false);
    expect(createChat).not.toHaveBeenCalled();
    expect(updates).toBe(0);
    expect(card.has('chatName')).toBe(false);
});

test('a thread that fails to create leaves its card as it is', async () => {
    const { card } = boardWithThreadlessCard();
    createChat.mockImplementationOnce(async () => {
        throw new Error('quota');
    });
    await openBoard(true);
    expect(createChat).toHaveBeenCalledTimes(1);
    expect(card.has('chatName')).toBe(false);
});

test("a card a peer gives a thread while ours is created keeps the peer's", async () => {
    const { card } = boardWithThreadlessCard();
    createChat.mockImplementationOnce(async () => {
        card.set('chatName', 'peer-chat');
        return { name: 'task-chat' };
    });
    await openBoard(true);
    expect(card.get('chatName')).toBe('peer-chat');
});

test('a reader who gets write seeds the empty board on the next sync, and never again', async () => {
    const giveWrite = await openEmptyBoard(false);
    await giveWrite();
    await sync();
    expect(createChat).toHaveBeenCalledTimes(1);
    expect(doc.getMap('columns').size).toBe(3);

    // Columns someone deleted stay deleted when the tab reconnects.
    await act(async () => doc.getMap('columns').clear());
    await sync();
    expect(createChat).toHaveBeenCalledTimes(1);
    expect(doc.getMap('columns').size).toBe(0);
});

test('a reader who gets write files a stray card and gives it its thread on the next sync', async () => {
    boardWithStrayCard();
    const giveWrite = await openBoard(false);
    await giveWrite();
    await sync();
    expect(readBoard(doc).columns.c1.taskIds).toEqual(['t1']);
    expect(createChat).toHaveBeenCalledTimes(1);
});

test('write that arrives in a tab that is behind adds no default columns to a board a peer filled', async () => {
    const giveWrite = await openEmptyBoard(false);
    await giveWrite();
    await sync(false);
    expect(createChat).not.toHaveBeenCalled();
    expect(doc.getMap('columns').size).toBe(0);

    await act(async () => addColumn('c1'));
    await sync();
    expect(createChat).not.toHaveBeenCalled();
    expect([...doc.getMap('columns').keys()]).toEqual(['c1']);
});
