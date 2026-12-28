// The Sheets editor page the sheet route renders for one open workbook: the Workbook grid over its collab document,
// with the toolbar, find and replace, and the workbook's right slot, which holds one panel at a time, such as the
// comments column, the rules panel or the selected image's.
// The grid edits, and replace and File › Import are offered, where the person may write. An image goes in once its
// upload has settled, so the sheet never stores a name that is not yet a file, and its upload chip shows it meanwhile.

import { useAuth } from '@workspace/lib/auth';
import { materializeClipboardSvg, needsReUpload, reUploadImage } from '@workspace/lib/clipboard';
import { useCommentFilter, useCommentHover } from '@workspace/lib/comments';
import { useCopyToMediaFolder, useMediaResolver, useUploadFile } from '@workspace/lib/drive';
import { useDocCommentSearchHalf } from '@workspace/lib/search';
import type { FloatingRecordItem } from '@workspace/lib/sheets';
import { columnIndexToLabel, isMediaName } from '@workspace/lib/sheets';
import type { AttachmentDraft } from '@workspace/lib/types/chat';
import type { EigenClipboardImageItem } from '@workspace/lib/types/clipboard';
import type { CardFormPatch, CommentCard } from '@workspace/lib/types/comments';
import type { DrivePath } from '@workspace/lib/types/drive';
import { isImageMime } from '@workspace/lib/types/file-kinds';
import type { Reference } from '@workspace/lib/types/owner';
import type { ImageSize } from '@workspace/lib/vector';
import { fitImageSize } from '@workspace/lib/vector';
import type { ChartPanelState, RuleKind, WorkbookInstance } from '@workspace/sheet';
import { ChartPanelSections, ImagePanelSection, RulesPanel, Workbook } from '@workspace/sheet';
import type { Book } from '@workspace/sheet/engine';
import { CardFormDialog } from '@workspace/ui/components/cards';
import { FollowedPointer, useFollow, useFollowMouse } from '@workspace/ui/components/collab';
import type { CommentContextMenuItem } from '@workspace/ui/components/comments';
import {
    CommentHoverCard,
    CommentLifecycleDialogs,
    CommentsColumn,
    useCommentsColumn,
} from '@workspace/ui/components/comments';
import { useContextMenu } from '@workspace/ui/components/context-menu';
import { DrivePickerWithUpload } from '@workspace/ui/components/drive';
import { FileDropOverlay } from '@workspace/ui/components/file-drop-overlay';
import { CollabDocumentGate, PhoneDetail, UnsyncedEditsGuard, useLayout } from '@workspace/ui/components/layout/app';
import { DocumentShareCluster } from '@workspace/ui/components/layout/toolbar';
import { readImageSizeFromUrl } from '@workspace/ui/components/media';
import type { TransformFields } from '@workspace/ui/components/properties-panel';
import { useAspectLock } from '@workspace/ui/components/properties-panel';
import { useUpload } from '@workspace/ui/components/upload-provider';
import { useFileDropTarget } from '@workspace/ui/hooks/use-file-drop-target';
import { Image as ImageIcon } from 'lucide-react';
import { startTransition, useCallback, useMemo, useRef, useState } from 'react';
import type { AnchoredComments } from './comment-anchors';
import { anchoredComments, sameAnchors, stripCommentCard } from './comment-anchors';
import { FloatingObjectPanel } from './floating-object-panel';
import { usePresence } from './hooks/use-presence';
import { useSheet } from './hooks/use-sheet';
import type { SheetSearchHandle } from './sheet-search';
import { SheetSearch } from './sheet-search';
import { sheetView } from './sheet-view';
import { ToolbarLeftItems } from './toolbar';

const NO_COMMENTS = anchoredComments([], '');

type SheetEditorProps = {
    path: DrivePath;
    canWrite: boolean;
    mediaFolderId: string | null;
    chatFolderId: string | null;
    onAccessDialogOpen: () => void;
    initialSearchTerm?: string;
};

export function SheetEditor({
    path,
    canWrite,
    mediaFolderId,
    chatFolderId,
    onAccessDialogOpen,
    initialSearchTerm,
}: SheetEditorProps) {
    const { ownerId } = path;
    const workbookRef = useRef<WorkbookInstance>(null);
    // The pane's box is the space a new image is fitted into. Sheets has no zoom, so a pixel of the pane
    // is a pixel of the sheet.
    const paneRef = useRef<HTMLDivElement>(null);
    const [imagePickerOpen, setImagePickerOpen] = useState(false);
    // The panel checkbox and the grips both read Keep aspect ratio, so it lives here, one level above both.
    const [activeObject, setActiveObject] = useState<FloatingRecordItem | null>(null);
    const [aspectLocked, setAspectLocked] = useAspectLock(
        activeObject ? [activeObject.id] : [],
        activeObject?.kind === 'image',
    );
    const [chartPanel, setChartPanel] = useState<ChartPanelState | null>(null);
    const [rulesPanel, setRulesPanel] = useState<RuleKind | null>(null);
    // Closed for good, so it does not come back by itself with the access.
    if (rulesPanel && !canWrite) setRulesPanel(null);

    const {
        stored,
        synced,
        offline,
        loaded,
        storageUnavailable,
        storageGone,
        loadError,
        unsyncedEdits,
        docRef,
        provider,
    } = useSheet(ownerId, path.mountId, path.id);

    const auth = useAuth();
    const { view, mouseAt, placeMouse } = sheetView(workbookRef, provider);
    const follow = useFollow(provider, view);
    const mouseHandlers = useFollowMouse(provider, follow.publishes, mouseAt);
    const publishSelection = usePresence(provider, workbookRef, auth.user, synced, follow.follows);
    const { mutateAsync: copyToMediaFolder } = useCopyToMediaFolder(ownerId, path.mountId);
    const uploadFile = useUploadFile(ownerId, path.mountId);
    const { resolveMediaUrlByPath } = useMediaResolver();
    const uploads = useUpload();
    const { isMobile } = useLayout();
    const [addOpen, setAddOpen] = useState(false);
    const [addInitialTitle, setAddInitialTitle] = useState('');
    const [addTargetCell, setAddTargetCell] = useState<{ r: number; c: number } | null>(null);
    const searchRef = useRef<SheetSearchHandle>(null);
    // Null until the workbook hands over a book it loaded.
    const [anchored, setAnchored] = useState<AnchoredComments | null>(null);
    const [currentSheetId, setCurrentSheetId] = useState('');
    // A version that moved no comment keeps the anchors it had, so an edit of a cell doesn't render this whole editor.
    const handleWorkbookChange = useCallback((book: Book, sheetId: string) => {
        searchRef.current?.showBook(book);
        const next = anchoredComments(book.sheets(), sheetId);
        startTransition(() => {
            setAnchored((held) => (held && sameAnchors(held, next) ? held : next));
            setCurrentSheetId(sheetId);
        });
    }, []);
    const activeComments = anchored ?? NO_COMMENTS;
    const { lifecycle, column } = useCommentsColumn({
        ownerId,
        mountId: path.mountId,
        pathId: path.id,
        chatFolderId,
        mediaFolderId,
        doc: docRef.current,
        activeCardIds: activeComments.ids,
        // The workbook hands its book over once it loaded, so the active set counts from then. A document it could
        // not load hands none: its blank cells anchor nothing, so every comment would read as deleted.
        ready: anchored !== null,
        provider,
        follow,
        // A list row, an activity row and a landing jump to the comment's first cell. The jump centers the cell, so it
        // stays in view as a thread narrows the grid.
        reveal: (cardId) => {
            const cell = activeComments.firstCells.get(cardId);
            if (cell) workbookRef.current?.revealSearchMatch(cell);
        },
    });
    const { allComments, cards, createCard, members, assignedCount } = lifecycle;
    // The filter lives here, so it survives closing and opening the column.
    const commentFilter = useCommentFilter('open');
    const commentContextMenu = useContextMenu<CommentContextMenuItem>();
    const commentHover = useCommentHover();
    const commentSearchHalf = useDocCommentSearchHalf(ownerId, path.mountId, path.id);
    // A new object on each render, which the palette's publisher stabilizes, so a hit sees the current cards.
    const commentSearch = { ...commentSearchHalf, reveal: column.openChat };

    const deleteCard = useCallback((cardId: string) => {
        if (workbookRef.current) stripCommentCard(workbookRef.current, cardId);
    }, []);

    const addComment = useCallback((r: number, c: number) => {
        setAddTargetCell({ r, c });
        setAddInitialTitle(`Cell ${columnIndexToLabel(c)}${r + 1}`);
        setAddOpen(true);
    }, []);

    // A new image keeps its natural size when that fits in the visible pane, and shrinks to fit when it
    // does not. An image whose size can't be read gets the shared default box.
    const fitToPane = useCallback((intrinsic: ImageSize | null): ImageSize => {
        const rect = paneRef.current?.getBoundingClientRect();
        return fitImageSize(intrinsic, { width: rect?.width ?? 0, height: rect?.height ?? 0 });
    }, []);

    // The upload shows in the corner's chip with its progress and a cancel, since the image goes in only once it
    // settles. A grid that takes no edit by then, as while a sort waits or the document loads again, fails the chip.
    const handleImageFile = useCallback(
        async (file: File) => {
            if (!mediaFolderId || !file.type.startsWith('image/')) return;
            const controller = new AbortController();
            const chip = uploads.createUpload(file.name, () => controller.abort());
            const upload = uploadFile
                .mutateAsync({
                    parentId: mediaFolderId,
                    file,
                    onProgress: chip.updateProgress,
                    signal: controller.signal,
                })
                .catch(() => null);
            // A drop or a pick awaits none of this, so a throw while placing the image must still settle the chip.
            try {
                const bitmap = await createImageBitmap(file).catch(() => null);
                const intrinsic = bitmap ? { width: bitmap.width, height: bitmap.height } : null;
                bitmap?.close();
                const { width, height } = fitToPane(intrinsic);
                const stored = await upload;
                if (!stored) chip.error();
                else if (workbookRef.current?.insertImages([{ mediaName: stored.name, width, height }]))
                    chip.complete();
                else chip.error('Not added to the sheet');
            } catch {
                chip.error('Not added to the sheet');
            }
        },
        [mediaFolderId, uploads, uploadFile.mutateAsync, fitToPane],
    );

    // A copied image lands at the size and angle it had. One from another document goes in once its copy into this
    // sheet's media folder settles; a name a stored image can't hold is forged, and is dropped.
    const handlePasteEigenImages = useCallback(
        (items: EigenClipboardImageItem[]) => {
            if (!mediaFolderId) return;
            const near: EigenClipboardImageItem[] = [];
            for (const item of items) {
                const { sourcePathId, sourceOwnerId, sourceMountId, mediaName } = item;
                if (!isMediaName(mediaName)) continue;
                if (!needsReUpload(item.sourceParentId, mediaFolderId)) {
                    near.push(item);
                    continue;
                }
                void reUploadImage(
                    sourcePathId,
                    sourceOwnerId,
                    sourceMountId,
                    mediaFolderId,
                    uploadFile.mutateAsync,
                    mediaName,
                ).then((copy) => {
                    if (copy) workbookRef.current?.insertImages([{ ...item, mediaName: copy.mediaName }]);
                });
            }
            workbookRef.current?.insertImages(near);
        },
        [mediaFolderId, uploadFile.mutateAsync],
    );

    // A pasted Vector drawing refers to its images by name. Each image is copied into this sheet's media
    // folder and the SVG is rewritten to point at the copies, before it is inserted as one image.
    const handlePasteSvgFile = useCallback(
        async (svg: string, imageItems: EigenClipboardImageItem[]) => {
            if (!mediaFolderId) return;
            const file = await materializeClipboardSvg(svg, imageItems, mediaFolderId, uploadFile.mutateAsync);
            await handleImageFile(file);
        },
        [mediaFolderId, uploadFile.mutateAsync, handleImageFile],
    );

    const handleImageFromDevice = useCallback(
        (files: readonly File[]) => {
            const file = files[0];
            if (file) handleImageFile(file);
        },
        [handleImageFile],
    );

    // A file dropped from the desktop goes the same way as Insert image. handleImageFile skips anything
    // that is not an image.
    const { targetProps: imageDropProps, isDragging } = useFileDropTarget(
        handleImageFromDevice,
        canWrite && !!mediaFolderId,
    );

    const handleImagePickFromDrive = useCallback(
        async (paths: readonly DrivePath[]) => {
            if (!mediaFolderId || paths.length === 0) return;
            const copied = (await copyToMediaFolder({ paths: [paths[0]], mediaFolderId }).catch(() => null))?.[0];
            if (!copied) return;
            // Measure through the copy's own path. A lookup by name reads the media listing from before
            // the copy, misses the new file, and would size the image from the default box.
            const intrinsic = await readImageSizeFromUrl(resolveMediaUrlByPath(copied));
            const { width, height } = fitToPane(intrinsic);
            workbookRef.current?.insertImages([{ mediaName: copied.name, width, height }]);
        },
        [mediaFolderId, copyToMediaFolder, resolveMediaUrlByPath, fitToPane],
    );

    const handleSaveNew = useCallback(
        async (patch: CardFormPatch, attachments?: AttachmentDraft[], assignee?: Reference | null) => {
            if (!addTargetCell || !workbookRef.current) return false;
            const cell = addTargetCell;
            const card = await createCard({ title: addInitialTitle, ...patch, attachments, assignee }, ({ id }) => {
                if (!workbookRef.current?.anchorComment(cell.r, cell.c, id)) return false;
            });
            // A grid that took no anchor, as while an undo or a sort waits, keeps the dialog open with what was typed.
            if (!card) return false;
        },
        [addTargetCell, addInitialTitle, createCard],
    );

    // Each edit is one op. The workbook then reports the written object again through onActiveObjectChange.
    const handleObjectTransform = useCallback(
        (fields: TransformFields) => {
            if (activeObject) {
                workbookRef.current?.updateFloatingBox({ kind: activeObject.kind, id: activeObject.id }, fields);
            }
        },
        [activeObject],
    );
    const objectHistory = useMemo(
        () => ({ undo: () => workbookRef.current?.undo(), redo: () => workbookRef.current?.redo() }),
        [],
    );
    const beginObjectGesture = useCallback(() => workbookRef.current?.beginGesture() ?? (() => {}), []);

    // Open comments cover the rules panel, so they close for it to be seen.
    const openRules = (kind: RuleKind) => {
        setRulesPanel(kind);
        if (column.open) column.close();
    };

    const leftItems = useMemo(
        () => <ToolbarLeftItems path={path} canWrite={canWrite} onAccessDialogOpen={onAccessDialogOpen} />,
        [path, canWrite, onAccessDialogOpen],
    );

    const rightItems = (
        <DocumentShareCluster
            canWrite={canWrite}
            offline={offline}
            storageUnavailable={storageUnavailable}
            onAccessDialogOpen={onAccessDialogOpen}
            onToggleComments={column.toggleComments}
            commentsOpen={column.commentsOpen}
            onToggleActivity={column.toggleActivity}
            activityOpen={column.activityOpen}
            assignedCommentCount={assignedCount}
            watchTarget={{ ownerId: path.ownerId, mountId: path.mountId, pathId: path.id }}
        />
    );

    const commentsColumn = column.open && (
        <CommentsColumn
            column={column}
            lifecycle={lifecycle}
            path={path}
            canWrite={canWrite}
            filter={commentFilter}
            activeComments={activeComments}
            commentContextMenu={commentContextMenu}
        />
    );
    const objectPanel = activeObject && !rulesPanel && (
        <FloatingObjectPanel
            item={activeObject}
            canWrite={canWrite}
            aspectLocked={aspectLocked}
            onAspectLockChange={setAspectLocked}
            onChange={handleObjectTransform}
            onArrange={(op) =>
                workbookRef.current?.reorderFloatingObject({ kind: activeObject.kind, id: activeObject.id }, op)
            }
            history={objectHistory}
            beginGesture={beginObjectGesture}
        >
            {activeObject.kind === 'image' && <ImagePanelSection />}
            {chartPanel && <ChartPanelSections key={chartPanel.id} panel={chartPanel} workbook={workbookRef} />}
        </FloatingObjectPanel>
    );
    // The comments column takes the panels' place while it is open, and the rules panel stays mounted under it so a
    // rule being typed survives. On a phone the column covers the whole workbook, and the object panel has no room.
    const rightSlot = (
        <>
            {rulesPanel && <RulesPanel kind={rulesPanel} onKindChange={setRulesPanel} hidden={column.open} />}
            {!isMobile && (commentsColumn || objectPanel)}
        </>
    );
    const panelWidth = column.open ? column.width : rulesPanel || activeObject ? 'panel' : undefined;

    return (
        <CollabDocumentGate
            collab={{ loaded, storageUnavailable, storageGone, loadError }}
            path={path}
            canWrite={canWrite}
        >
            <UnsyncedEditsGuard active={unsyncedEdits} />
            {mediaFolderId && (
                <DrivePickerWithUpload
                    open={imagePickerOpen}
                    onOpenChange={setImagePickerOpen}
                    title="Insert image"
                    canPick={(item) => isImageMime(item.mimeType)}
                    onPickFromDrive={handleImagePickFromDrive}
                    onPickFromDevice={handleImageFromDevice}
                    accept="image/*"
                />
            )}
            <div className="flex h-full w-full flex-col overflow-hidden">
                <div className="flex min-h-0 w-full flex-1 overflow-hidden">
                    {/* On a phone the column covers the workbook, which stays mounted so its document survives the
                        visit. The find bar floats in this wrapper, so it hides with the workbook. */}
                    <PhoneDetail detail={commentsColumn}>
                        <div className="flex-1 overflow-hidden">
                            <SheetSearch
                                ref={searchRef}
                                workbookRef={workbookRef}
                                canWrite={canWrite}
                                commentSearch={commentSearch}
                                initialSearchTerm={initialSearchTerm}
                                onOpenChange={column.onSearchOpenChange}
                                barClassName="top-[calc(var(--app-toolbar-h)+2rem)]"
                                rightSlot={isMobile ? undefined : panelWidth}
                                onUndo={() => workbookRef.current?.undo()}
                                onRedo={() => workbookRef.current?.redo()}
                            >
                                <div ref={paneRef} className="relative h-full w-full" {...imageDropProps}>
                                    <FileDropOverlay visible={isDragging} label="Drop images to add" icon={ImageIcon} />
                                    {/* Set by the same sync that latches `loaded`; the check only narrows the type. */}
                                    {stored && (
                                        <Workbook
                                            ref={workbookRef}
                                            stored={stored}
                                            onChange={handleWorkbookChange}
                                            allowEdit={canWrite}
                                            toolbarLeftItems={leftItems}
                                            toolbarRightItems={rightItems}
                                            rightSlot={rightSlot}
                                            gridHandlers={mouseHandlers}
                                            gridLayer={
                                                <FollowedPointer
                                                    provider={provider}
                                                    follow={follow}
                                                    place={placeMouse}
                                                />
                                            }
                                            aspectLocked={aspectLocked}
                                            commentCards={cards}
                                            hooks={{
                                                afterSelectionChange: (sheetId, selection) => {
                                                    const r = selection.row_focus ?? selection.row?.[0];
                                                    const c = selection.column_focus ?? selection.column?.[0];
                                                    if (r != null && c != null) publishSelection(sheetId, r, c);
                                                },
                                                onActiveObjectChange: setActiveObject,
                                                onChartPanelChange: setChartPanel,
                                                ...(canWrite && mediaFolderId
                                                    ? {
                                                          onInsertImage: () => setImagePickerOpen(true),
                                                          onPasteEigenImages: handlePasteEigenImages,
                                                          onPasteImageFile: handleImageFile,
                                                          onPasteSvgFile: handlePasteSvgFile,
                                                      }
                                                    : {}),
                                                ...(canWrite && chatFolderId
                                                    ? {
                                                          onAddComment: addComment,
                                                      }
                                                    : {}),
                                                commentLifecycle: lifecycle,
                                                ...(canWrite
                                                    ? {
                                                          onDeleteComment: (card: CommentCard) => {
                                                              deleteCard(card.id);
                                                              lifecycle.closeDeleted(card.chatName);
                                                          },
                                                          onOpenRules: openRules,
                                                      }
                                                    : {}),
                                                getCommentInfo: (r: number, c: number) => {
                                                    const sheet = workbookRef.current?.book().sheet(currentSheetId);
                                                    const cardId = sheet?.comments(r, c)[0];
                                                    const card = cardId ? cards[cardId] : undefined;
                                                    if (!card) return null;
                                                    const entry = allComments.find(
                                                        (comment) => comment.chatName === card.chatName,
                                                    );
                                                    return { card, entry };
                                                },
                                                onCommentHover: commentHover.report,
                                                commentCardHeld: commentHover.held,
                                            }}
                                        />
                                    )}
                                </div>
                            </SheetSearch>
                        </div>
                    </PhoneDetail>
                </div>
            </div>

            <CardFormDialog
                open={addOpen}
                onOpenChange={(open) => {
                    setAddOpen(open);
                    if (!open) setAddTargetCell(null);
                }}
                initialTitle={addInitialTitle}
                onSave={handleSaveNew}
                allowAttachments={!!mediaFolderId}
                members={members}
                dialogTitle="New comment"
                submitLabel="Add comment"
            />

            <CommentHoverCard
                hover={commentHover}
                cards={cards}
                entries={allComments}
                side="right"
                isCardDeleted={lifecycle.isCardDeleted}
                onOpenCard={lifecycle.setOpenCardId}
            />

            <CommentLifecycleDialogs
                lifecycle={lifecycle}
                canWrite={canWrite}
                commentContextMenu={commentContextMenu}
                onDelete={deleteCard}
            />
        </CollabDocumentGate>
    );
}
