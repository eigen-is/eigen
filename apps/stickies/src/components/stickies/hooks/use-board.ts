// A Stickies board's Yjs doc as the state its components read: readBoard lists the columns and their card ids, and
// the hook opens the doc and adds a column. For someone who may write the board it also runs the shared ref repair on
// sync, seeds a new board and gives each card stored without a thread its own. The board component calls it; the
// cards themselves go through the shared comment-card code.

import { useMyReference } from '@workspace/lib/auth';
import type { CollabDoc } from '@workspace/lib/collab';
import { getIdArray, getIdArrayRoot, getItemMapRoot, useCollabDoc, writeCardToDoc } from '@workspace/lib/collab';
import { isCommentCard } from '@workspace/lib/comments';
import { EIGEN_STICKIES_COLORS } from '@workspace/lib/constants';
import { useCreateDriveItem } from '@workspace/lib/drive';
import type { Reference } from '@workspace/lib/types/owner';
import { nanoid } from 'nanoid';
import { useCallback, useRef, useState } from 'react';
import * as Y from 'yjs';
import { normalizeBoard } from '../normalize-board';
import type { BoardData, ColumnItem } from '../types';

// Not the undo manager's null origin, so ⌘Z never takes a card's thread back.
const THREAD_REPAIR_ORIGIN = Symbol('card-thread-repair');
const DEFAULT_COLUMNS = ['To Do', 'In Progress', 'Done'];
const WELCOME_CARD = {
    title: 'Welcome to stickies!',
    description:
        'Drag this card to another column to get started. You can add more cards with the "Add a card" button.',
};

// Reuse the previous column object when its fields are unchanged, so memoized columns skip re-rendering when an edit
// elsewhere on the board rebuilds state.
function sameColumn(a: ColumnItem, b: ColumnItem): boolean {
    return (
        a.title === b.title && a.taskIds.length === b.taskIds.length && a.taskIds.every((id, i) => id === b.taskIds[i])
    );
}

// Lists only the columns it could read and the card ids that name a map, as the server's in-use rule does. The board
// joins those ids with the cards it reads, so a card that read skips drops out there.
export function readBoard(doc: Y.Doc): BoardData {
    const tasksMap = getItemMapRoot(doc, 'tasks');
    const columns: Record<string, ColumnItem> = {};
    for (const [id, columnMap] of getItemMapRoot(doc, 'columns')) {
        if (!(columnMap instanceof Y.Map)) continue;
        // A peer's non-string title would crash the column's render and the board's search.
        const title = columnMap.get('title');
        columns[id] = {
            id,
            title: typeof title === 'string' ? title : '',
            taskIds: (getIdArray(columnMap, 'taskIds')?.toArray() ?? []).filter(
                (taskId) => tasksMap.get(taskId) instanceof Y.Map,
            ),
        };
    }
    const columnOrder = getIdArrayRoot(doc, 'columnOrder')
        .toArray()
        .filter((id) => Object.hasOwn(columns, id));
    return { columns, columnOrder };
}

type UseBoardResult = Pick<
    CollabDoc,
    | 'provider'
    | 'undoManager'
    | 'offline'
    | 'loaded'
    | 'storageUnavailable'
    | 'storageGone'
    | 'loadError'
    | 'unsyncedEdits'
> & {
    board: BoardData;
    yjsDoc: Y.Doc | null;
    isAddColumnDialogOpen: boolean;
    setIsAddColumnDialogOpen: (open: boolean) => void;
    handleAddColumn: (title: string) => void;
    deleteCardFromBoard: (cardId: string) => void;
};

export const useBoard = (
    ownerId: string,
    mountId: string,
    pathId: string,
    chatFolderId: string | null,
    canWrite: boolean,
): UseBoardResult => {
    const [board, setBoard] = useState<BoardData>({ columns: {}, columnOrder: [] });
    const [isAddColumnDialogOpen, setIsAddColumnDialogOpen] = useState(false);

    // The sync-time repairs and the seed run once per doc, not on every reconnect's 'sync'.
    const initializedRef = useRef(false);

    // A ref, because an auth change must not tear down the live board: the doc is keyed on its path alone.
    const me = useMyReference();
    const meRef = useRef(me);
    meRef.current = me;
    const createChat = useCreateDriveItem('chat');
    const createChatRef = useRef(createChat);
    createChatRef.current = createChat;
    const chatFolderIdRef = useRef(chatFolderId);
    chatFolderIdRef.current = chatFolderId;
    const canWriteRef = useRef(canWrite);
    canWriteRef.current = canWrite;

    const createCardChat = useCallback(async (): Promise<string | undefined> => {
        const folderId = chatFolderIdRef.current;
        if (!folderId) return undefined;
        const result = await createChatRef.current
            .mutateAsync({
                ownerId,
                mountId,
                parentId: folderId,
                fileName: `comment-${Date.now()}-${nanoid(6)}`,
            })
            .catch(() => undefined);
        return result?.name;
    }, [ownerId, mountId]);

    const initializeDefaultBoard = useCallback(
        async (doc: Y.Doc, creator: Reference | undefined) => {
            const columnsMap = getItemMapRoot(doc, 'columns');
            const chatName = await createCardChat();
            // Every card has its thread, so a board whose first thread failed stays empty until it opens again.
            if (!chatName || columnsMap.size > 0) return;

            doc.transact(() => {
                const columnOrderArray = getIdArrayRoot(doc, 'columnOrder');

                const taskId = `task-${nanoid(10)}`;
                writeCardToDoc(doc, 'tasks', {
                    id: taskId,
                    title: WELCOME_CARD.title,
                    description: WELCOME_CARD.description,
                    color: EIGEN_STICKIES_COLORS[0][1].value,
                    chatName,
                    creator,
                    createdAt: Date.now(),
                });

                const columnIds: string[] = [];
                for (const [index, title] of DEFAULT_COLUMNS.entries()) {
                    const columnId = `column-${nanoid(10)}`;
                    columnIds.push(columnId);
                    const columnYMap = new Y.Map();
                    columnYMap.set('id', columnId);
                    columnYMap.set('title', title);
                    const taskIds = new Y.Array();
                    if (index === 0) taskIds.push([taskId]);
                    columnYMap.set('taskIds', taskIds);
                    if (creator) columnYMap.set('creator', creator);
                    columnsMap.set(columnId, columnYMap);
                }

                columnOrderArray.insert(0, columnIds);
            });
        },
        [createCardChat],
    );

    // A card without a thread shows nowhere, so a writer's open gives it one.
    const repairCardThreads = useCallback(
        async (doc: Y.Doc) => {
            const tasksMap = getItemMapRoot(doc, 'tasks');
            const threadless = [...tasksMap]
                .filter(([, task]) => task instanceof Y.Map && !isCommentCard(task))
                .map(([id]) => id);
            const chatNames = await Promise.all(threadless.map(() => createCardChat()));
            // A peer may have given a card its thread meanwhile, and that one stays.
            doc.transact(() => {
                for (const [i, id] of threadless.entries()) {
                    const task = tasksMap.get(id);
                    const chatName = chatNames[i];
                    if (chatName && task instanceof Y.Map && !isCommentCard(task)) task.set('chatName', chatName);
                }
            }, THREAD_REPAIR_ORIGIN);
        },
        [createCardChat],
    );

    const {
        docRef,
        provider,
        undoManager,
        doc: yjsDoc,
        offline,
        loaded,
        storageUnavailable,
        storageGone,
        loadError,
        unsyncedEdits,
    } = useCollabDoc({
        ownerId,
        mountId,
        pathId,
        undoScope: (doc) => [doc.getMap('columns'), doc.getMap('tasks'), doc.getArray('columnOrder')],
        onInit: ({ doc }) => {
            initializedRef.current = false;
            const columnsMap = getItemMapRoot(doc, 'columns');
            const tasksMap = getItemMapRoot(doc, 'tasks');
            const columnOrderArray = getIdArrayRoot(doc, 'columnOrder');

            const updateReactState = () => {
                setBoard((prev) => {
                    const next = readBoard(doc);
                    for (const id in next.columns) {
                        if (prev.columns[id] && sameColumn(prev.columns[id], next.columns[id]))
                            next.columns[id] = prev.columns[id];
                    }
                    return next;
                });
            };

            // tasks shallow: a card's own edits don't change which ids the board lists.
            columnsMap.observeDeep(updateReactState);
            tasksMap.observe(updateReactState);
            columnOrderArray.observe(updateReactState);
            updateReactState();

            return () => {
                columnsMap.unobserveDeep(updateReactState);
                tasksMap.unobserve(updateReactState);
                columnOrderArray.unobserve(updateReactState);
            };
        },
        onSync: ({ doc }, synced) => {
            if (!synced || initializedRef.current) return;
            initializedRef.current = true;
            // The server drops a reader's writes, so a reader repairs nothing, seeds nothing and creates no thread in
            // the sharer's drive.
            if (!canWriteRef.current) return;
            normalizeBoard(doc);
            repairCardThreads(doc).catch(console.error);
            if (doc.getMap('columns').size === 0) {
                initializeDefaultBoard(doc, meRef.current).catch(console.error);
            }
        },
    });

    // A stopCapturing bracket seals a column add or a card delete as its own undo step, or Y.UndoManager merges it
    // into the previous one within its 500 ms captureTimeout. A ref, so the `[]`-deps callback reads the live manager.
    const undoManagerRef = useRef(undoManager);
    undoManagerRef.current = undoManager;

    const handleAddColumn = (title: string) => {
        if (!docRef.current) return;
        const doc = docRef.current;
        undoManagerRef.current?.stopCapturing();
        doc.transact(() => {
            const columnId = `column-${nanoid(10)}`;
            const columnsMap = getItemMapRoot(doc, 'columns');
            const columnOrderArray = getIdArrayRoot(doc, 'columnOrder');
            const newColumnMap = new Y.Map();
            newColumnMap.set('id', columnId);
            newColumnMap.set('title', title);
            newColumnMap.set('taskIds', new Y.Array());
            if (me) newColumnMap.set('creator', me);
            columnsMap.set(columnId, newColumnMap);
            columnOrderArray.push([columnId]);
        });
        undoManagerRef.current?.stopCapturing();
        setIsAddColumnDialogOpen(false);
    };

    const deleteCardFromBoard = useCallback((cardId: string) => {
        if (!docRef.current) return;
        const doc = docRef.current;
        // One transaction, so ⌘Z restores both. The card's chat and comments.db row stay for an undo or a revert.
        undoManagerRef.current?.stopCapturing();
        doc.transact(() => {
            const columnsMap = getItemMapRoot(doc, 'columns');
            for (const [, columnMap] of columnsMap) {
                const taskIds = getIdArray(columnMap, 'taskIds');
                if (!taskIds) continue;
                const idx = taskIds.toArray().indexOf(cardId);
                if (idx !== -1) {
                    taskIds.delete(idx, 1);
                    break;
                }
            }
            doc.getMap('tasks').delete(cardId);
        });
        undoManagerRef.current?.stopCapturing();
    }, []);

    return {
        board,
        offline,
        loaded,
        storageUnavailable,
        storageGone,
        loadError,
        unsyncedEdits,
        isAddColumnDialogOpen,
        setIsAddColumnDialogOpen,
        handleAddColumn,
        deleteCardFromBoard,
        yjsDoc,
        undoManager,
        provider,
    };
};
