// A Stickies board: its columns of cards, dragging cards and columns into a new order, the dialogs that add, edit and
// delete cards and columns, and the activity column under the toolbar, which the URL names as ?panel=activity. A card
// opens in the board's dialog, from the board and the activity alike. The board route shows it for one board file.

import { DndContext, DragOverlay, MouseSensor, TouchSensor, useSensor, useSensors } from '@dnd-kit/core';
import { horizontalListSortingStrategy, SortableContext } from '@dnd-kit/sortable';
import { useAuth, useMyReference } from '@workspace/lib/auth';
import { useUnreadCommentChatNames } from '@workspace/lib/chat';
import { getIdArray, getItemMapRoot, useYjsUndoHotkeys } from '@workspace/lib/collab';
import { matchesCommentFilter, useCommentFilter } from '@workspace/lib/comments';
import { DRAG_THRESHOLD_PX } from '@workspace/lib/constants/drag';
import { useRecordHistory } from '@workspace/lib/drive';
import { useDocCommentSearchHalf } from '@workspace/lib/search';
import type { CardAttachmentDraft, CardFormPatch, CommentCard } from '@workspace/lib/types/comments';
import { commentMapName } from '@workspace/lib/types/comments';
import type { DocCommentSearch } from '@workspace/lib/types/doc-search';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_TYPE_STICKIES } from '@workspace/lib/types/drive';
import type { Reference } from '@workspace/lib/types/owner';
import { CardFormDialog } from '@workspace/ui/components/cards';
import { FollowedPointer } from '@workspace/ui/components/collab';
import type { CommentContextMenuItem } from '@workspace/ui/components/comments';
import {
    ActivityPanel,
    CommentCardDialog,
    CommentCardTile,
    CommentLifecycleDialogs,
    useCommentHost,
    useFollowComments,
} from '@workspace/ui/components/comments';
import { useContextMenu } from '@workspace/ui/components/context-menu';
import { useEigenDocEditorSearch } from '@workspace/ui/components/drive';
import {
    CollabDocumentGate,
    ColumnLayout,
    DetailColumn,
    Column as LayoutColumn,
    PhoneDetail,
    UnsyncedEditsGuard,
    useLayout,
} from '@workspace/ui/components/layout/app';
import { DocSearchProvider } from '@workspace/ui/components/search/doc-search-provider';
import { useDialogOpen } from '@workspace/ui/hooks/use-dialog-open';
import { useDialogValue } from '@workspace/ui/hooks/use-dialog-value';
import { useFocusInDetail } from '@workspace/ui/hooks/use-focus-in-detail';
import { useCallback, useMemo, useRef, useState } from 'react';
import { AddColumnDialog } from './add-column-dialog';
import { Column } from './column';
import { ColumnSettingsDialog } from './column-settings-dialog';
import { useBoard } from './hooks/use-board';
import { useBoardFollow } from './hooks/use-board-follow';
import { useDragAndDrop } from './hooks/use-drag-and-drop';
import { useEdgePaging } from './hooks/use-edge-paging';
import { useStickiesDocSearch } from './hooks/use-stickies-doc-search';
import { useCardPresence, useStickiesPresence } from './hooks/use-stickies-presence';
import { Toolbar } from './toolbar';

// A finger that moves before this hold scrolls the board or a column instead of dragging.
const TOUCH_DRAG_DELAY_MS = 250;
// dnd-kit draws every card again when it gets new sensors, so what they are made of stays the same.
const MOUSE_DRAG = { activationConstraint: { distance: DRAG_THRESHOLD_PX } };
const TOUCH_DRAG = { activationConstraint: { delay: TOUCH_DRAG_DELAY_MS, tolerance: DRAG_THRESHOLD_PX } };
const NO_SENSORS: never[] = [];

type StickiesBoardProps = {
    path: DrivePath;
    canWrite: boolean;
    chatFolderId: string | null;
    mediaFolderId: string | null;
    onAccessDialogOpen: () => void;
    initialSearchTerm?: string;
};

export function StickiesBoard({
    path,
    canWrite,
    chatFolderId,
    mediaFolderId,
    onAccessDialogOpen,
    initialSearchTerm,
}: StickiesBoardProps) {
    const { ownerId } = path;
    const { panel, chat } = useEigenDocEditorSearch();
    const {
        board,
        isAddColumnDialogOpen,
        setIsAddColumnDialogOpen,
        handleAddColumn,
        deleteCardFromBoard,
        offline,
        loaded,
        storageUnavailable,
        storageGone,
        loadError,
        unsyncedEdits,
        yjsDoc,
        undoManager,
        provider,
    } = useBoard(ownerId, path.mountId, path.id, chatFolderId, canWrite);
    const { user } = useAuth();
    const me = useMyReference();

    // A card is in use while a column lists it, the rule the server's sweep reads too.
    const activeCardIds = useMemo(
        () => new Set(Object.values(board.columns).flatMap((column) => column.taskIds)),
        [board.columns],
    );

    // A card opens in the board's dialog, so closing it goes back to the activity or closes, never to a list.
    const { lifecycle, openedBy, hasDraft, showList, close, openFollowed } = useCommentHost({
        ownerId,
        mountId: path.mountId,
        pathId: path.id,
        chatFolderId,
        mediaFolderId,
        doc: yjsDoc,
        activeCardIds,
        listPanel: panel,
        mapName: commentMapName(DRIVE_TYPE_STICKIES),
        ready: loaded,
    });
    const { allComments, cards, createCard, members, setOpenCardId, openChat, openCard } = lifecycle;

    // The command palette's search in comments. It is a new object each render, and usePaletteDocSearch keeps it
    // stable itself, so the reveal closure always sees the current cards.
    const commentSearchHalf = useDocCommentSearchHalf(ownerId, path.mountId, path.id);
    const commentSearch: DocCommentSearch = {
        ...commentSearchHalf,
        reveal: openChat,
    };

    const recordHistory = useRecordHistory(ownerId, path.mountId, path.id);
    const { dragState, handleDragStart, handleDragEnd, handleDragCancel } = useDragAndDrop({
        board,
        cards,
        yjsDoc,
        undoManager,
        createCard,
        onRecordEvent: recordHistory.mutate,
    });

    const entryByChatName = useMemo(() => new Map(allComments.map((entry) => [entry.chatName, entry])), [allComments]);
    const entryOf = useCallback((card: CommentCard) => entryByChatName.get(card.chatName), [entryByChatName]);
    const unreadChatNames = useUnreadCommentChatNames(user?.id ?? '', path.id);

    // The undo keys are off while a dialog, such as the card editor, or the activity column has the focus, so ⌘Z
    // there never undoes the board.
    const dialogOpen = useDialogOpen();
    const focusInDetail = useFocusInDetail();
    useYjsUndoHotkeys(undoManager, canWrite && !dialogOpen && !focusInDetail);

    const { isMobile } = useLayout();
    const columnSettings = useDialogValue<string>();
    const editColumnId = columnSettings.value;
    const commentFilter = useCommentFilter('all');
    const isCardVisible = useCallback(
        (card: CommentCard) => matchesCommentFilter(card, entryOf(card), commentFilter.filter, me),
        [entryOf, commentFilter.filter, me],
    );
    const activityOpen = panel === 'activity';
    const activityColumn = activityOpen ? (
        <DetailColumn width="panel" rightSlot title="Activity" onClose={close} fill>
            <div className="h-full overflow-y-auto">
                <ActivityPanel path={path} onOpenCard={setOpenCardId} onOpenChat={openChat} />
            </div>
        </DetailColumn>
    ) : null;
    const cardContextMenu = useContextMenu<CommentContextMenuItem>();

    const boardScrollRef = useRef<HTMLDivElement>(null);
    const columnRowRef = useRef<HTMLDivElement>(null);
    // On a phone a drag pages the board a column at a time, so dnd-kit's edge scroll keeps to the columns' own lists.
    useEdgePaging(boardScrollRef, isMobile && dragState.activeId !== null);
    const {
        controller: docSearchController,
        highlightedCardIds,
        highlightedColumnIds,
    } = useStickiesDocSearch({
        board,
        cards,
        isCardVisible,
        boardScrollRef,
    });

    const [addOpen, setAddOpen] = useState(false);
    const [addTargetColumn, setAddTargetColumn] = useState<string | null>(null);
    // Bumped after each successful add so the target column scrolls its newly-inserted top card into view.
    const [scrollToTopOf, setScrollToTopOf] = useState<{ columnId: string; n: number } | null>(null);

    const onSaveNew = useCallback(
        async (patch: CardFormPatch, attachments?: CardAttachmentDraft[], assignee?: Reference | null) => {
            if (!yjsDoc || !addTargetColumn) return;
            const targetColumnId = addTargetColumn;
            const card = await createCard({ ...patch, attachments, assignee }, (card) => {
                getIdArray(getItemMapRoot(yjsDoc, 'columns').get(targetColumnId), 'taskIds')?.insert(0, [card.id]);
            });
            recordHistory.mutate({
                eventType: 'card-added',
                details: {
                    card: patch.title ?? '',
                    toColumn: board.columns[targetColumnId]?.title ?? '',
                    cardId: card?.id ?? '',
                },
            });
            setScrollToTopOf((prev) => ({ columnId: targetColumnId, n: (prev?.n ?? 0) + 1 }));
            setAddTargetColumn(null);
            setAddOpen(false);
        },
        [yjsDoc, addTargetColumn, createCard, recordHistory.mutate, board.columns],
    );

    const handleAddCard = useCallback((columnId: string) => {
        setAddTargetColumn(columnId);
        setAddOpen(true);
    }, []);

    const { handleContextMenu } = cardContextMenu;
    const handleCardContextMenu = useCallback(
        (e: React.MouseEvent, card: CommentCard) => {
            handleContextMenu(e, { card, entry: entryOf(card) });
        },
        [handleContextMenu, entryOf],
    );

    // A column shows the ids it lists that the card read holds. It keeps its array while those cards and the filter
    // stay the same, so a memoized column renders again only for its own changes.
    const prevColumnCardsRef = useRef<Record<string, CommentCard[]>>({});
    const columnCards = useMemo(() => {
        const next: Record<string, CommentCard[]> = {};
        for (const columnId of board.columnOrder) {
            const fresh = board.columns[columnId].taskIds
                .filter((taskId) => Object.hasOwn(cards, taskId))
                .map((taskId) => cards[taskId])
                .filter(isCardVisible);
            const prev = prevColumnCardsRef.current[columnId];
            next[columnId] =
                prev && prev.length === fresh.length && fresh.every((card, i) => card === prev[i]) ? prev : fresh;
        }
        prevColumnCardsRef.current = next;
        return next;
    }, [board, cards, isCardVisible]);
    const { follow, snaps, mouseHandlers, placeMouse } = useBoardFollow({
        provider,
        scrollerRef: boardScrollRef,
        rowRef: columnRowRef,
        board,
        columnCards,
    });
    useFollowComments({
        provider,
        follow,
        open: chat ? { chat } : null,
        show: (theirs) => {
            // A move would lose an unsent reply.
            if (hasDraft) return;
            if (theirs?.chat) openFollowed(theirs.chat);
            else if (chat && !lifecycle.chatMissing) setOpenCardId(null);
        },
    });

    // The card this user works on: the card open in the dialog, else the card being dragged. Peers see it outlined
    // in this user's color, with their name.
    const workingCardId = openCard?.id ?? (dragState.activeType === 'task' ? dragState.activeId : null);
    const presenceCardIds = useMemo(() => (workingCardId ? [workingCardId] : []), [workingCardId]);
    useStickiesPresence(provider, user, presenceCardIds, follow.follows);
    const cardPresence = useCardPresence(provider);

    const shownCards = Object.values(columnCards).reduce((sum, column) => sum + column.length, 0);

    const sensors = useSensors(useSensor(MouseSensor, MOUSE_DRAG), useSensor(TouchSensor, TOUCH_DRAG));

    const getActiveComponent = () => {
        if (dragState.activeType === 'task') {
            const card = dragState.activeItem;
            return (
                <CommentCardTile
                    card={card}
                    entry={entryOf(card)}
                    title={card.title}
                    unread={unreadChatNames.has(card.chatName)}
                    className={isMobile ? 'w-full' : 'w-[254px]'}
                />
            );
        }

        if (dragState.activeType === 'column') {
            const column = dragState.activeItem;
            return (
                <Column
                    column={column}
                    cards={columnCards[column.id]}
                    entryByChatName={entryByChatName}
                    unreadChatNames={unreadChatNames}
                    canWrite={canWrite}
                    onAddCard={handleAddCard}
                    onEditColumn={columnSettings.openDialog}
                    isMobile={isMobile}
                />
            );
        }

        return null;
    };

    // `loaded` stays true once set, so a dropped connection keeps the board mounted.
    return (
        <CollabDocumentGate
            collab={{ loaded, storageUnavailable, storageGone, loadError }}
            path={path}
            canWrite={canWrite}
        >
            <UnsyncedEditsGuard active={unsyncedEdits} />
            <ColumnLayout>
                <PhoneDetail detail={activityColumn}>
                    <div className="flex-1 min-w-0 h-full">
                        <DocSearchProvider
                            controller={docSearchController}
                            commentSearch={commentSearch}
                            initialSearchTerm={initialSearchTerm}
                            onOpenChange={(open) => {
                                if (open && isMobile && activityOpen) close();
                            }}
                            rightSlot={activityOpen && !isMobile ? 'panel' : undefined}
                        >
                            <LayoutColumn
                                id="board"
                                width="flex"
                                toolbarBorder="always"
                                toolbar={
                                    <Toolbar
                                        path={path}
                                        canWrite={canWrite}
                                        offline={offline}
                                        storageUnavailable={storageUnavailable}
                                        undoManager={undoManager}
                                        onAccessDialogOpen={onAccessDialogOpen}
                                        onAddColumn={() => setIsAddColumnDialogOpen(true)}
                                        filter={commentFilter}
                                        filterCount={commentFilter.isActive ? shownCards : undefined}
                                        members={members}
                                        // A visitor without a login gets no activity, since it lists the history.
                                        onToggleActivity={
                                            user ? () => (activityOpen ? close() : showList('activity')) : undefined
                                        }
                                        activityOpen={activityOpen}
                                    />
                                }
                            >
                                <div className="h-full w-full flex overflow-hidden">
                                    <div className="relative min-w-0 flex-1">
                                        <div
                                            ref={boardScrollRef}
                                            className="h-full overflow-x-auto overflow-y-hidden"
                                            style={
                                                board.columnOrder.length > 0
                                                    ? {
                                                          padding: 0,
                                                          ...(snaps && {
                                                              scrollSnapType: 'x mandatory',
                                                              scrollBehavior: 'smooth',
                                                          }),
                                                      }
                                                    : {
                                                          visibility: 'hidden',
                                                      }
                                            }
                                        >
                                            <DndContext
                                                sensors={canWrite ? sensors : NO_SENSORS}
                                                onDragStart={handleDragStart}
                                                onDragEnd={handleDragEnd}
                                                onDragCancel={handleDragCancel}
                                                autoScroll={{
                                                    enabled: true,
                                                    canScroll: (element) =>
                                                        !isMobile || element !== boardScrollRef.current,
                                                    threshold: { x: 0.2, y: 0.2 },
                                                    acceleration: 10,
                                                    interval: 10,
                                                    layoutShiftCompensation: false,
                                                }}
                                            >
                                                {/* The dialogs below stay out of it, since a mouse on a dialog isn't on the board. */}
                                                <div className="h-full w-max min-w-full bg-muted" {...mouseHandlers}>
                                                    <div ref={columnRowRef} className="flex gap-0 h-full">
                                                        <SortableContext
                                                            items={board.columnOrder}
                                                            strategy={horizontalListSortingStrategy}
                                                        >
                                                            {board.columnOrder.map((columnId) => {
                                                                const column = board.columns[columnId];
                                                                return (
                                                                    <Column
                                                                        key={column.id}
                                                                        column={column}
                                                                        cards={columnCards[columnId]}
                                                                        entryByChatName={entryByChatName}
                                                                        unreadChatNames={unreadChatNames}
                                                                        canWrite={canWrite}
                                                                        onAddCard={handleAddCard}
                                                                        onEditColumn={columnSettings.openDialog}
                                                                        onCardOpen={setOpenCardId}
                                                                        onCardContextMenu={
                                                                            canWrite ? handleCardContextMenu : undefined
                                                                        }
                                                                        highlighted={highlightedColumnIds.has(
                                                                            column.id,
                                                                        )}
                                                                        highlightedCardIds={highlightedCardIds}
                                                                        cardPresence={cardPresence}
                                                                        isMobile={isMobile}
                                                                        scrollToTopSignal={
                                                                            scrollToTopOf?.columnId === column.id
                                                                                ? scrollToTopOf.n
                                                                                : undefined
                                                                        }
                                                                    />
                                                                );
                                                            })}
                                                        </SortableContext>
                                                    </div>

                                                    <DragOverlay adjustScale={false}>
                                                        {getActiveComponent()}
                                                    </DragOverlay>
                                                </div>
                                            </DndContext>

                                            <CardFormDialog
                                                open={addOpen}
                                                onOpenChange={(open) => {
                                                    setAddOpen(open);
                                                    if (!open) setAddTargetColumn(null);
                                                }}
                                                onSave={onSaveNew}
                                                allowAttachments={!!mediaFolderId}
                                                members={members}
                                                dialogTitle="Add card"
                                                submitLabel="Add card"
                                            />

                                            <AddColumnDialog
                                                open={isAddColumnDialogOpen}
                                                onOpenChange={setIsAddColumnDialogOpen}
                                                onAddColumn={handleAddColumn}
                                            />

                                            {editColumnId && (
                                                <ColumnSettingsDialog
                                                    key={editColumnId}
                                                    open={columnSettings.open}
                                                    onOpenChange={columnSettings.setOpen}
                                                    columnId={editColumnId}
                                                    columnTitle={board.columns[editColumnId]?.title ?? ''}
                                                    cardCount={board.columns[editColumnId]?.taskIds.length ?? 0}
                                                    yjsDoc={yjsDoc}
                                                    undoManager={undoManager}
                                                />
                                            )}

                                            <CommentCardDialog
                                                lifecycle={lifecycle}
                                                path={path}
                                                canWrite={canWrite}
                                                autoFocus={openedBy !== 'follow'}
                                            />

                                            <CommentLifecycleDialogs
                                                lifecycle={lifecycle}
                                                canWrite={canWrite}
                                                commentContextMenu={cardContextMenu}
                                                onDelete={(cardId) => {
                                                    const removed = cards[cardId];
                                                    deleteCardFromBoard(cardId);
                                                    recordHistory.mutate({
                                                        eventType: 'card-removed',
                                                        details: { card: removed?.title ?? '', cardId },
                                                    });
                                                }}
                                                noun="card"
                                            />
                                        </div>
                                        <FollowedPointer provider={provider} follow={follow} place={placeMouse} />
                                    </div>
                                    {!isMobile && activityColumn}
                                </div>
                            </LayoutColumn>
                        </DocSearchProvider>
                    </div>
                </PhoneDetail>
            </ColumnLayout>
        </CollabDocumentGate>
    );
}
