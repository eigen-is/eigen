// The canvas's clipboard: the ⌘C, ⌘X and ⌘V document listeners, the menu's copy, cut and paste, and the order a paste
// tries its flavors in: our items, then our SVG's embedded items, then OS files, then plain text. buildSelectionData
// builds what a copy writes, and the paste planners decide what a paste adds. This hook owns the events and the writes.

import { onMutationError } from '@workspace/lib/api-error';
import {
    classifyPaste,
    EIGEN_CLIPBOARD_RENDER_ATTR,
    extractClipboardSvgMetadata,
    inlineClipboardSvgMedia,
    pasteFromClipboard,
    reUploadImage,
    svgToImageDataUri,
    svgToImageFile,
    writeEigenClipboard,
    writeEigenClipboardAsync,
} from '@workspace/lib/clipboard';
import type { useMediaResolver } from '@workspace/lib/drive';
import { textToParagraphHtml } from '@workspace/lib/html';
import { htmlToPlainText, readDominantTextAlign } from '@workspace/lib/html-dom';
import type { EigenClipboardImageItem, EigenClipboardItem } from '@workspace/lib/types/clipboard';
import type { DrivePath } from '@workspace/lib/types/drive';
import type {
    NewVectorElement,
    Point,
    StyleDefaults,
    VectorElement,
    VectorElementPatch,
    VectorMeta,
} from '@workspace/lib/vector';
import {
    isTextBox,
    pasteAnchorOffset,
    readElementsClipboardItem,
    reanchorElements,
    textBoxFitHeight,
} from '@workspace/lib/vector';
import { sealed } from '@workspace/ui/components/properties-panel';
import { useCallback, useEffect, useRef } from 'react';
import { toast } from 'sonner';
import type * as Y from 'yjs';
import { isTypingTarget } from '../../../hooks/is-typing-target';
import { downloadCanvasImage } from '../canvas-image';
import { isVectorFontLoaded, measureLoadedVectorText } from '../text-measure';
import { remapPastedArrows } from '../tools/binding';
import { buildSelectionData, selectionPlainText } from '../tools/clipboard';
import type { PastePlan } from '../tools/paste-elements';
import { planElementsPaste, planForeignPaste, planTextPaste, textBoxWidth } from '../tools/paste-elements';
import { deleteSelection } from './selection-ops';

// Any web page can write the payload, so a paste must not start hundreds of fetches and uploads together.
const REUPLOAD_CONCURRENCY = 4;

// The fields of a text box that its measured width depends on.
const FONT_FIELDS = ['fontSize', 'fontFamily', 'fontWeight', 'letterSpacing'] as const;

type CanvasClipboardParams = {
    canEdit: boolean;
    // Whether the canvas has the keyboard, and with it the native clipboard. The menu's Cut and Paste ask only canEdit.
    keysEnabled: boolean;
    // The canvas surface. A text run selected outside it, such as in a comment, owns copy and cut.
    containerRef: { current: HTMLDivElement | null };
    viewport: 'infinite' | 'frame';
    frameId: string;
    // What a new element looks like, such as Excalifont 20 in a drawing. A pasted text box is one too.
    styleDefaults: StyleDefaults;
    // The scene in z-order, its background and the selection: what a copy writes.
    ordered: readonly VectorElement[];
    meta: VectorMeta;
    selectedIds: readonly string[];
    setSelectedIds: (ids: string[]) => void;
    // Stamps the active frame, so a pasted element never lands in the frame it was copied from.
    addElements: (partials: NewVectorElement[]) => string[];
    updateElements: (patches: { id: string; fields: VectorElementPatch }[]) => void;
    updateElementsUntracked: (patches: { id: string; fields: VectorElementPatch }[]) => void;
    deleteElements: (ids: string[]) => void;
    deleteImagesUntracked: (mediaName: string) => void;
    undoManager: Y.UndoManager | null;
    viewportCenterScene: () => Point;
    // OS files on the clipboard go through the canvas's own image insert.
    insertImageFiles: (files: File[], anchor: Point) => Promise<void>;
    mediaFolderId: string | null;
    resolveMediaPath: (name: string) => DrivePath | undefined;
    resolveMediaUrl: (name: string) => string | null;
    uploadFile: (args: { parentId: string; file: File }) => Promise<DrivePath | null>;
    removeUnlessStored: ReturnType<typeof useMediaResolver>['removeUnlessStored'];
};

export function useCanvasClipboard(params: CanvasClipboardParams) {
    const { canEdit, keysEnabled, containerRef, viewport, frameId, styleDefaults, ordered, meta } = params;
    const { selectedIds, setSelectedIds, addElements, updateElements, updateElementsUntracked } = params;
    const { deleteElements, deleteImagesUntracked, undoManager, viewportCenterScene } = params;
    const { insertImageFiles, mediaFolderId, resolveMediaPath, resolveMediaUrl, uploadFile, removeUnlessStored } =
        params;

    // The latest rendered scene, for a paste's text boxes measured again after the render that added them.
    const orderedRef = useRef(ordered);
    orderedRef.current = ordered;

    // A deck converts a text item's size at its own width, and a drawing at 96 dpi.
    const slideWidth = viewport === 'frame' ? meta.slideWidth : undefined;
    const buildData = useCallback(
        () => buildSelectionData(ordered, selectedIds, meta, frameId, resolveMediaPath, slideWidth),
        [ordered, selectedIds, meta, frameId, resolveMediaPath, slideWidth],
    );
    const plainText = useCallback(() => selectionPlainText(ordered, selectedIds), [ordered, selectedIds]);

    const fetchMediaBlob = useCallback(
        async (name: string): Promise<Blob | null> => {
            const url = resolveMediaUrl(name);
            if (!url) return null;
            try {
                const res = await fetch(url, { credentials: 'include' });
                return res.ok ? await res.blob() : null;
            } catch {
                return null;
            }
        },
        [resolveMediaUrl],
    );
    // Our SVG names its images, which another app draws blank, so the menu's copy adds a picture with them inlined. ⌘C
    // can't: a copy event waits for no fetch.
    const foreignImgHtml = useCallback(
        async (svg: string | undefined): Promise<string | undefined> => {
            if (!svg) return undefined;
            const inlined = await inlineClipboardSvgMedia(svg, fetchMediaBlob);
            // Unmarked, the img would read as rich HTML, and a host without media would store the SVG as a figure.
            return inlined
                ? `<img ${EIGEN_CLIPBOARD_RENDER_ATTR}="" src="${await svgToImageDataUri(inlined)}">`
                : undefined;
        },
        [fetchMediaBlob],
    );

    // One paste is one undo step, so what follows it, a failed image's delete and measured text, is written untracked.
    const commitPaste = useCallback(
        (plan: PastePlan): boolean => {
            if (!plan.partials.length) return false;
            const ids = sealed(undoManager, () => {
                const added = addElements(plan.partials);
                const remap = remapPastedArrows(plan.arrowRemaps, plan.cloneIds, added);
                if (remap.length) updateElements(remap);
                return added;
            });
            if (!ids.length) return false;
            setSelectedIds(ids);

            // A box measured before its font loaded holds the fallback font's size, so it is measured again after.
            // One edited or resized since keeps its size. All are written at once, as each write is a broadcast of its own.
            const unloaded = plan.measuredText.filter(({ text, font }) => !isVectorFontLoaded(text, font));
            const measures = Promise.allSettled(unloaded.map(({ text, font }) => measureLoadedVectorText(text, font)));
            measures.then((results) => {
                const byId = new Map(orderedRef.current.map((el) => [el.id, el]));
                const patches: { id: string; fields: VectorElementPatch }[] = [];
                for (const [i, { index, text, font, width }] of unloaded.entries()) {
                    const result = results[i];
                    const el = byId.get(ids[index]);
                    if (result.status === 'rejected' || !el || !isTextBox(el)) continue;
                    if (el.html !== textToParagraphHtml(text) || el.width !== width) continue;
                    if (!FONT_FIELDS.every((field) => el[field] === font[field])) continue;
                    // Measured from no height, as the fit only grows and the fallback may have wrapped the text.
                    const healed = {
                        width: textBoxWidth(result.value.width),
                        height: textBoxFitHeight({ ...el, height: 0 }, result.value.height) ?? el.height,
                    };
                    if (healed.width !== el.width || healed.height !== el.height) {
                        patches.push({ id: el.id, fields: healed });
                    }
                }
                if (patches.length > 0) updateElementsUntracked(patches);
            });

            // An image from another media folder is uploaded into ours, and dropped when it didn't get there.
            const waiting = [...plan.crossMount];
            const drain = async (): Promise<void> => {
                const next = waiting.shift();
                if (!next || !mediaFolderId) return;
                const { sourcePathId, sourceOwnerId, sourceMountId } = next.item;
                const stored = await reUploadImage(
                    sourcePathId,
                    sourceOwnerId,
                    sourceMountId,
                    mediaFolderId,
                    uploadFile,
                    next.mediaName,
                );
                if (!stored) await removeUnlessStored(next.mediaName, deleteImagesUntracked);
                return drain();
            };
            for (let i = 0; i < Math.min(REUPLOAD_CONCURRENCY, plan.crossMount.length); i += 1) void drain();
            return true;
        },
        [
            addElements,
            updateElements,
            setSelectedIds,
            undoManager,
            mediaFolderId,
            uploadFile,
            updateElementsUntracked,
            deleteImagesUntracked,
            removeUnlessStored,
        ],
    );

    // Returns whether anything was placed. A payload may place nothing, such as a forged one, and then the clipboard's
    // other flavors get their turn.
    const pasteEigenItems = useCallback(
        (items: EigenClipboardItem[]): boolean => {
            if (!items.length) return false;
            const native = readElementsClipboardItem(items);
            if (!native?.elements.length) {
                return commitPaste(
                    planForeignPaste(items, viewportCenterScene(), mediaFolderId, styleDefaults, slideWidth),
                );
            }
            const { dx, dy } = pasteAnchorOffset(
                native.elements,
                native.sourceFrameId,
                viewport === 'frame' ? frameId : '',
                viewportCenterScene(),
            );
            const imageItems = items.filter((i): i is EigenClipboardImageItem => i.type === 'image');
            return commitPaste(planElementsPaste(reanchorElements(native.elements, dx, dy), imageItems, mediaFolderId));
        },
        [commitPaste, viewport, frameId, viewportCenterScene, mediaFolderId, styleDefaults, slideWidth],
    );

    // False for another app's SVG, which the caller inserts as an image.
    const pasteSvgText = useCallback(
        (svg: string): boolean => {
            const restored = extractClipboardSvgMetadata(svg);
            return restored ? pasteEigenItems(restored.items) : false;
        },
        [pasteEigenItems],
    );

    // Places the first flavor that can be, and returns whether one was. ⌘V leaves OS files to the container's own paste
    // target, which a menu's Paste never reaches.
    const placePaste = (clipboardData: DataTransfer, fromMenu: boolean): boolean => {
        const paste = classifyPaste(clipboardData);
        if (paste.eigen && pasteEigenItems(paste.eigen.items)) return true;
        if (paste.svg && pasteSvgText(paste.svg.svg)) return true;
        const images = paste.svg ? [svgToImageFile(paste.svg.svg)] : fromMenu ? paste.imageFiles : [];
        // An image needs a media folder to upload into; without one the text gets its turn.
        if (images.length > 0 && mediaFolderId) {
            void insertImageFiles(images, viewportCenterScene());
            return true;
        }
        if (!fromMenu && paste.files.length > 0) return false;
        const text = paste.text || htmlToPlainText(paste.html);
        if (text.trim()) {
            const textAlign = (paste.html && readDominantTextAlign(paste.html)) || 'left';
            commitPaste(planTextPaste(text, textAlign, viewportCenterScene(), styleDefaults));
            return true;
        }
        if (paste.eigen) toast.info('Nothing in this paste could be placed on the canvas');
        return false;
    };

    // The document's listeners bind once and read the scene and writers through this ref, so a canvas render, such as
    // a drag preview, never rebinds them.
    const handlers = {
        keysEnabled,
        selectedIds,
        buildData,
        plainText,
        placePaste,
        deleteElements,
        setSelectedIds,
        undoManager,
    };
    const live = useRef(handlers);
    live.current = handlers;

    useEffect(() => {
        const blocked = () => isTypingTarget() || !live.current.keysEnabled;
        const textSelectedOutside = () => outsideTextSelection(containerRef.current) !== null;
        const onCopyEvent = (e: ClipboardEvent) => {
            const { selectedIds, buildData, plainText } = live.current;
            if (blocked() || textSelectedOutside() || selectedIds.length === 0) return;
            const { data } = buildData();
            if (!data.items.length) return;
            e.preventDefault();
            writeEigenClipboard(e, data, plainText());
        };
        const onCutEvent = (e: ClipboardEvent) => {
            const { selectedIds, buildData, plainText, deleteElements, setSelectedIds, undoManager } = live.current;
            if (blocked() || textSelectedOutside() || selectedIds.length === 0) return;
            const { data, serializedIds, pendingImages } = buildData();
            if (!data.items.length) {
                // Only images still uploading: nothing is copied, so nothing is cut, and the toast says why.
                if (!pendingImages) return;
                e.preventDefault();
                warnPartialCut(pendingImages);
                return;
            }
            e.preventDefault();
            writeEigenClipboard(e, data, plainText());
            // Only what the payload carries: an image still uploading was left out, and a cut would lose its one copy.
            deleteSelection(serializedIds, deleteElements, setSelectedIds, undoManager);
            warnPartialCut(pendingImages);
        };
        const onPasteEvent = (e: ClipboardEvent) => {
            if (blocked() || !e.clipboardData) return;
            if (!live.current.placePaste(e.clipboardData, false)) return;
            e.preventDefault();
            e.stopPropagation();
        };
        document.addEventListener('copy', onCopyEvent);
        document.addEventListener('cut', onCutEvent);
        document.addEventListener('paste', onPasteEvent, true);
        return () => {
            document.removeEventListener('copy', onCopyEvent);
            document.removeEventListener('cut', onCutEvent);
            document.removeEventListener('paste', onPasteEvent, true);
        };
    }, [containerRef]);

    // The menu's rows have no clipboard event, so they go through the async clipboard.
    const onMenuCopy = () => {
        const { data } = buildData();
        if (!data.items.length) return;
        // The inliner's promise goes straight into the writer, because Safari and Firefox let a clipboard write start
        // only inside the user's gesture, not once the media fetch resolves.
        void writeEigenClipboardAsync(data, plainText(), foreignImgHtml(data.svg)).catch(() => {});
    };
    const onMenuCut = () => {
        if (!canEdit) return;
        const { data, serializedIds, pendingImages } = buildData();
        if (!data.items.length) {
            warnPartialCut(pendingImages);
            return;
        }
        // The delete waits for the write, as a denied one would leave the selection nowhere but the undo stack.
        void writeEigenClipboardAsync(data, plainText(), foreignImgHtml(data.svg))
            .then(() => {
                deleteSelection(serializedIds, deleteElements, setSelectedIds, undoManager);
                warnPartialCut(pendingImages);
            })
            .catch(() => {});
    };
    const onMenuPaste = () => {
        if (!canEdit) return;
        void pasteFromClipboard((clipboardData) => placePaste(clipboardData, true));
    };

    const downloadImage = useCallback(
        (name: string, elements: VectorElement[], background?: string) => {
            downloadCanvasImage(elements, { name, background, fetchMedia: fetchMediaBlob }).catch(onMutationError);
        },
        [fetchMediaBlob],
    );

    return { onMenuCopy, onMenuCut, onMenuPaste, pasteSvgText, downloadImage };
}

// Called as the pointer lands on the canvas, which is `select-none`, so nothing else collapses a selection made in, say,
// a comment. It would keep ⌘C and ⌘X from the elements clicked next.
export function dropOutsideTextSelection(container: HTMLElement | null): void {
    outsideTextSelection(container)?.removeAllRanges();
}

function warnPartialCut(pendingImages: number) {
    if (pendingImages <= 0) return;
    toast.info(
        pendingImages === 1
            ? 'One image is still uploading, so it stayed in the drawing'
            : `${pendingImages} images are still uploading, so they stayed in the drawing`,
    );
}

// A text run selected outside the canvas, such as in a comment, which then owns copy and cut.
function outsideTextSelection(container: HTMLElement | null): Selection | null {
    const selection = container?.ownerDocument.getSelection() ?? null;
    if (!selection || selection.isCollapsed || selection.toString().trim() === '') return null;
    const node = selection.anchorNode;
    return node && container?.contains(node) ? null : selection;
}
