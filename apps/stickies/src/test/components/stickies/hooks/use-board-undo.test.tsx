// A column added and a card deleted are each their own undo step, so ⌘Z takes back that one thing and leaves the edits
// made just before and after it, also once the board has switched to another document.
import { afterAll, expect, mock, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import * as Y from 'yjs';

installHappyDom();

const { act, createElement, useState } = await import('react');
const realCollab = { ...(await import('@workspace/lib/collab')) };
const realAuth = { ...(await import('@workspace/lib/auth')) };
const { readBoard } = realCollab;

// One column with one card. The undo manager merges every edit nothing seals off, however slow the run.
function storedBoard() {
    const doc = new Y.Doc();
    doc.getMap('tasks').set('t1', new Y.Map([['chatName', 'thread.eigenchat']]));
    const column = new Y.Map<unknown>([['taskIds', Y.Array.from(['t1'])]]);
    doc.getMap('columns').set('c1', column);
    doc.getArray('columnOrder').push(['c1']);
    const scope = [doc.getMap('columns'), doc.getMap('tasks'), doc.getArray('columnOrder')];
    return {
        doc,
        undoManager: new Y.UndoManager(scope, { captureTimeout: Number.POSITIVE_INFINITY }),
        rename: (title: string) => column.set('title', title),
    };
}

let open = storedBoard();
// The real hook hands out one ref for as long as the board is on screen.
const docRef = { current: open.doc };
mock.module('@workspace/lib/collab', () => ({
    ...realCollab,
    useCollabDoc: () => {
        docRef.current = open.doc;
        return { doc: open.doc, docRef, undoManager: open.undoManager, loaded: true };
    },
}));
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useMyReference: () => 'ann'.padEnd(32, '0') }));
afterAll(() => {
    mock.module('@workspace/lib/collab', () => realCollab);
    mock.module('@workspace/lib/auth', () => realAuth);
});

const { useBoard } = await import('../../../../components/stickies/hooks/use-board');

// The columns' titles in order, then the first column's cards.
function shown() {
    const { columns, columnOrder } = readBoard(open.doc);
    return [columnOrder.map((id) => columns[id].title), columns.c1.taskIds];
}

test('a column add and a card delete are each their own undo step, also after a switch of documents', async () => {
    let board: Partial<ReturnType<typeof useBoard>> = {};
    let switchTo = (_pathId: string) => {};
    function Board() {
        const [pathId, setPathId] = useState('board-1');
        switchTo = setPathId;
        board = useBoard('owner-1', 'default', pathId, 'chats-1', true);
        return null;
    }
    await renderInDocument(createElement(Board));

    const expectOwnSteps = async () => {
        open.rename('First');
        await act(async () => board.handleAddColumn?.('Added'));
        open.rename('Second');
        await act(async () => board.deleteCardFromBoard?.('t1'));
        open.rename('Third');
        expect(shown()).toEqual([['Third', 'Added'], []]);

        open.undoManager.undo();
        expect(shown()).toEqual([['Second', 'Added'], []]);
        open.undoManager.undo();
        expect(shown()).toEqual([['Second', 'Added'], ['t1']]);
        open.undoManager.undo();
        expect(shown()).toEqual([['First', 'Added'], ['t1']]);
        open.undoManager.undo();
        expect(shown()).toEqual([['First'], ['t1']]);
    };
    await expectOwnSteps();

    open = storedBoard();
    await act(async () => switchTo('board-2'));
    await expectOwnSteps();
});
