// The Workbook: the sheet editor's root component. It runs the Session a host's document loads into and provides
// the grid's parts the way to read and write it; each part subscribes to the fields it shows, so the Workbook renders
// only for a refusal, a Session handed over in its place and the host's props. An edit runs as a recipe through
// setContext, and undo and redo are a press the Session takes. A document that could not be loaded shows blank and
// read-only under a banner. It also owns the clipboard listeners, the imperative API and the menu bar over the grid.

import type { HotkeyChord } from '@tanstack/react-hotkeys';
import { formatForDisplay, matchesKeyboardEvent } from '@tanstack/react-hotkeys';
import {
    buildImageClipboardItem,
    buildTextClipboardItem,
    classifyPaste,
    clipboardTextItemHasContent,
    svgToImageFile,
    writeEigenClipboard,
} from '@workspace/lib/clipboard';
import { useMediaResolver } from '@workspace/lib/drive';
import { cellFontSize } from '@workspace/lib/sheets';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import type {
    EigenClipboardChartItem,
    EigenClipboardData,
    EigenClipboardImageItem,
    EigenClipboardTextItem,
} from '@workspace/lib/types/clipboard';
import { isTypingTarget } from '@workspace/ui/hooks/is-typing-target';
import { AlertTriangle } from 'lucide-react';
import React, {
    useCallback,
    useEffect,
    useImperativeHandle,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
} from 'react';
import { WorkbookContext, workbookRefs } from '../../context';
import { ModalProvider } from '../../context/modal';
import type { Book } from '../../engine/book/handle';
import type { Context, Hooks, RefValues, Settings } from '../../state';
import {
    activeFloating,
    COPY_ACTION_TABLE_MARKER,
    defaultContext,
    handleGlobalKeyDown,
    isValuesPaste,
    lineEdges,
    SHEET_HOTKEYS,
    sheetChartClipboardItem,
} from '../../state';
import { consumePendingCopy, copyChart } from '../../state/modules/clipboard';
import { NO_FILE } from '../../state/notices';
import type { Recipe } from '../../state/session';
import { Session } from '../../state/session';
import { deleteFloatingObject, pasteCharts } from '../../state/writers/objects';
import { pasteCells } from '../../state/writers/paste/paste';
import { saveEditThen } from '../../state/writers/typing';
import { FilterMenu } from '../ContextMenu/FilterMenu';
import { FxEditor } from '../FxEditor';
import { WorkbookMenuBar } from '../MenuBar';
import { Sheet } from '../Sheet';
import { SheetTab } from '../SheetTab';
import { generateAPIs } from './api';
import { ComputingChip } from './computing-chip';
import { HostReports } from './host-reports';

// A hotkey in words, such as Shift+Cmd+Z, for the shortcut list a screen reader reads out.
const spokenKeys = (hotkey: HotkeyChord) => formatForDisplay(hotkey, { useSymbols: false });

export type WorkbookInstance = ReturnType<typeof generateAPIs>;

type AdditionalProps = {
    // The book after each change, with the sheet the tab shows. A document that could not be loaded hands none.
    onChange?: (book: Book, currentSheetId: string) => void;
    toolbarLeftItems?: React.ReactNode;
    toolbarRightItems?: React.ReactNode;
    // A host's pane, such as its comments, under the menu bar and beside the grid. Its keys are its own.
    rightSlot?: React.ReactNode;
    // What a host lays over the cells and their headers, such as another person's mouse, and the pointer's moves there.
    gridLayer?: React.ReactNode;
    gridHandlers?: Pick<React.HTMLAttributes<HTMLDivElement>, 'onPointerMove' | 'onPointerLeave'>;
};

// Why a document could not be loaded, as the banner over the blank grid says it.
const REFUSAL_NOTICE: Record<RefusalKey, string> = {
    unreadable: 'This spreadsheet was saved in a format this version of Eigen cannot read.',
    'too-many-cells': 'This spreadsheet has more cells than Eigen can open.',
    'too-many-formats': 'This spreadsheet has more cell formatting than Eigen can open.',
    'too-much-text': 'This spreadsheet holds more text than Eigen can open.',
    'too-many-records':
        'This spreadsheet has more merged cells, rules, comments, images or charts on one sheet than Eigen can open.',
    'too-many-sheets': 'This spreadsheet has more sheets than Eigen can open.',
    'grid-end': 'This spreadsheet has cells past the last row or column Eigen can open.',
    'key-too-long': 'This spreadsheet has a text that is longer than Eigen can open.',
    'merge-overlap': 'This spreadsheet has merged cells that overlap.',
    'merge-cut': 'This spreadsheet has merged cells that are cut in two.',
    'id-in-use': 'This spreadsheet has two items with the same name inside the file.',
    'last-sheet': 'This spreadsheet has no sheet to show.',
};

// The copied cells as a text item, its box in pixels from the row and column edges. The first cell's font size goes
// along, so an app that keeps the box, such as slides, draws the text at that size and doesn't clip it.
function buildCellRangeClipboardItem(ctx: Context, text: string): EigenClipboardTextItem {
    const [r1, r2] = ctx.selections?.[0]?.row ?? [0, 0];
    const [c1, c2] = ctx.selections?.[0]?.column ?? [0, 0];
    return buildTextClipboardItem({
        text,
        box: {
            width: ctx.visibledatacolumn[c2] - lineEdges(c1, ctx.visibledatacolumn)[0],
            height: ctx.visibledatarow[r2] - lineEdges(r1, ctx.visibledatarow)[0],
        },
        typography: { fontSize: cellFontSize(ctx.book.sheet(ctx.currentSheetId)?.look(r1, c1).fs) },
    });
}

// A cut of the selected image or chart, once the copy listener has written it to the clipboard.
const cutActiveObject: Recipe = (ctx, apply) => {
    if (ctx.activeObject) deleteFloatingObject(ctx, apply, ctx.activeObject);
};

export const Workbook = React.forwardRef<WorkbookInstance, Settings & AdditionalProps>(
    (
        {
            onChange,
            toolbarLeftItems,
            toolbarRightItems,
            rightSlot,
            gridLayer,
            gridHandlers,
            stored,
            allowEdit = true,
            hooks,
            commentCards,
            aspectLocked = false,
        },
        ref,
    ) => {
        const hooksRef = useRef<Hooks>(hooks ?? {});
        // Before any effect, so a report a child's effect makes reaches the hooks of this render.
        useLayoutEffect(() => {
            hooksRef.current = hooks ?? {};
        }, [hooks]);
        const [refs] = useState((): RefValues => ({ ...workbookRefs(), hooks: hooksRef }));
        const { workbookContainer } = refs;
        const { resolveMediaPath } = useMediaResolver();
        const menuBar = useRef<HTMLDivElement>(null);
        const slot = useRef<HTMLDivElement>(null);
        // Whether the last key asked for a values paste, as the browser's paste event names no key.
        const valuesKey = useRef(false);

        // The document loads in the worker the grid's mount starts, and loads again in the new Session, and new
        // worker, that a Session hands over in its place.
        const [session, setSession] = useState(() =>
            Session.load({ ...defaultContext(refs), commentCards, aspectLocked }, stored),
        );
        useEffect(() => session.run(setSession), [session]);
        const { subscribe, beginGesture } = session;
        const refusal = useSyncExternalStore(subscribe, () => session.context().refusal);
        const getContext = session.context;

        const setContext = session.step;
        const saveThen = useCallback((recipe: Recipe) => saveEditThen(session.step, recipe), [session]);
        const handleUndo = useCallback(() => session.undo(false), [session]);
        const handleRedo = useCallback(() => session.undo(true), [session]);

        // One paste of what the clipboard holds, from a paste event or from a menu row that read the clipboard. A
        // read-only grid pastes nothing, so no hook uploads an image that can't land.
        const pasteClipboard = useCallback(
            (clipboardData: DataTransfer, valuesOnly: boolean) => {
                if (!getContext().allowEdit) return;
                const hooks = hooksRef.current;
                const toCells = (cells: DataTransfer) =>
                    saveThen((ctx, apply, derive) =>
                        pasteCells(ctx, apply, derive, cells, valuesOnly, hooks.onPasteImageFile),
                    );

                // A copy of cells marks its HTML with COPY_ACTION_TABLE_MARKER, and the classifier then reports no
                // Eigen or SVG content, so the paste goes to the cells, which know their own copy.
                const paste = classifyPaste(clipboardData, { internalMarkerText: COPY_ACTION_TABLE_MARKER });

                // An SVG goes before the split into Eigen items, so a Vector selection lands as one image.
                // One with images names them as eigen-media references, so onPasteSvgFile stores them first.
                if (paste.svg) {
                    const svgImageItems = paste.svg.items.filter(
                        (item): item is EigenClipboardImageItem => item.type === 'image',
                    );
                    const { onPasteSvgFile, onPasteImageFile } = hooks;
                    if (onPasteSvgFile) {
                        // It goes there even without image items, so a forged or dangling eigen-media reference is
                        // stripped before the SVG is stored, as in Docs and Slides.
                        onPasteSvgFile(paste.svg.svg, svgImageItems);
                        return;
                    }
                    if (onPasteImageFile) {
                        onPasteImageFile(svgToImageFile(paste.svg.svg));
                        return;
                    }
                }

                if (paste.eigen) {
                    // Image and chart items become floating objects and text items land in cells, in one paste.
                    // The app inserts the images itself, so they paste only when its hook is set.
                    const { onPasteEigenImages } = hooks;
                    const imageItems = onPasteEigenImages
                        ? paste.eigen.items.filter((item): item is EigenClipboardImageItem => item.type === 'image')
                        : [];
                    // Empty carriers must not paste as blank cells over existing content.
                    const texts = paste.eigen.items
                        .filter(
                            (item): item is EigenClipboardTextItem =>
                                item.type === 'text' && clipboardTextItemHasContent(item),
                        )
                        .map((item) => item.text);
                    const charts = paste.eigen.items.filter(
                        (item): item is EigenClipboardChartItem => item.type === 'chart',
                    );
                    if (imageItems.length > 0 || charts.length > 0 || texts.length > 0) {
                        if (imageItems.length > 0) onPasteEigenImages?.(imageItems);
                        // This workbook's own copy keeps the ranges it was copied with.
                        const copied = refs.globalCache.copiedChart;
                        if (charts.length > 0) setContext((ctx, apply) => pasteCharts(ctx, apply, charts, copied));
                        if (texts.length > 0) {
                            const text = new DataTransfer();
                            text.setData('text/plain', texts.join('\n'));
                            toCells(text);
                        }
                        return;
                    }
                }

                toCells(clipboardData);
            },
            [getContext, setContext, saveThen, refs],
        );

        const providerValue = useMemo(
            () => ({
                subscribe,
                getContext,
                setContext,
                saveThen,
                handleUndo,
                handleRedo,
                beginGesture,
                pasteClipboard,
                refs,
            }),
            [subscribe, getContext, handleUndo, handleRedo, beginGesture, pasteClipboard, refs, setContext, saveThen],
        );

        const onKeyDown = useCallback(
            (e: React.KeyboardEvent<HTMLDivElement>) => {
                // A portalled menu, popover or dialog renders outside this div, but its keydown still bubbles here
                // through the React tree, where it would move the selection and take the focus out of the menu.
                if (!(e.target instanceof Node && e.currentTarget.contains(e.target))) return;
                if (slot.current?.contains(e.target)) return;
                const { nativeEvent } = e;
                valuesKey.current = isValuesPaste(nativeEvent);
                // The bar sits inside this div, and its other keys are its own: the Enter or Space that opens one of
                // its menus would open the cell editor too.
                if (menuBar.current?.contains(e.target)) return;
                setContext((draftCtx, apply) => {
                    const input = refs.cellInput.current;
                    if (!input) return;
                    handleGlobalKeyDown(draftCtx, apply, input, nativeEvent, allowEdit);
                });
            },
            [setContext, allowEdit, refs],
        );

        // Undo and redo are caught on the page before any handler, so they reach the Session from the grid and from a
        // control that left the focus on the page. A text field, the cell editor included, keeps its own.
        const onUndoKey = useCallback(
            (e: KeyboardEvent) => {
                const { undo, redo, redoAlt } = SHEET_HOTKEYS;
                const again = [redo, redoAlt].some((keys) => matchesKeyboardEvent(e, keys));
                if (!again && !matchesKeyboardEvent(e, undo)) return;
                const { activeElement } = document;
                const onGrid =
                    activeElement === refs.cellInput.current && getContext().editingCellPosition.length === 0;
                const inWorkbook =
                    !isTypingTarget() &&
                    (activeElement === document.body || !!refs.workbookContainer.current?.contains(activeElement));
                if (!onGrid && !inWorkbook) return;
                e.preventDefault();
                e.stopPropagation();
                if (again) handleRedo();
                else handleUndo();
            },
            [getContext, handleUndo, handleRedo, refs],
        );

        useEffect(() => {
            document.addEventListener('keydown', onUndoKey, true);
            return () => document.removeEventListener('keydown', onUndoKey, true);
        }, [onUndoKey]);

        const onCopy = useCallback(
            (e: ClipboardEvent) => {
                // Text selected in the right slot, such as a comment thread, copies itself, but only while the focus
                // is outside the workbook: a press on a chart or the grid can leave that selection behind.
                const inSlot = (node: Node | null | undefined) => !!node && !!slot.current?.contains(node);
                const { activeElement } = document;
                const selection = document.getSelection();
                const selectedInSlot =
                    !!selection &&
                    !selection.isCollapsed &&
                    inSlot(selection.anchorNode) &&
                    !refs.workbookContainer.current?.contains(activeElement);
                if (inSlot(activeElement) || selectedInSlot) return;
                // A text field beside a selected chart or image (the chart panel's title, the image panel's
                // width) copies its own text.
                const floating = !isTypingTarget();
                const ctx = getContext();
                const { chart, image } = activeFloating(ctx);
                // A selected chart copies itself with its ranges read into inline data, which every other app can draw,
                // and a paste here keeps the ranges. One that draws #REF! or too much data copies nothing.
                if (chart && floating) {
                    const item = sheetChartClipboardItem(ctx, chart);
                    if (!item) return;
                    e.preventDefault();
                    copyChart(e, refs.globalCache, item, chart);
                    if (e.type === 'cut') setContext(cutActiveObject);
                    return;
                }
                // A selected image wins over the pending cell copy. It goes out as the Eigen clipboard item alone, as
                // Vector's does, since a native copy event can't wait for the image's file to load.
                if (image && floating) {
                    // A cell table the keyboard copy staged would go out with a later copy from the browser's menu.
                    consumePendingCopy();
                    const source = resolveMediaPath(image.mediaName);
                    if (!source) {
                        setContext((draft) => {
                            draft.warning = NO_FILE;
                        });
                        return;
                    }
                    e.preventDefault();
                    const item = buildImageClipboardItem({
                        mediaName: image.mediaName,
                        source,
                        box: { width: image.width, height: image.height, angle: image.angle },
                        crop: image.crop,
                        flipH: image.flipH === 1,
                        flipV: image.flipV === 1,
                    });
                    writeEigenClipboard(e, { version: 1, items: [item] });
                    if (e.type === 'cut') setContext(cutActiveObject);
                    return;
                }

                const pending = consumePendingCopy();
                if (!pending) return;

                e.preventDefault();

                // The cells go out as an Eigen text item under its own MIME type, which a same-origin read picks up.
                // The sheet's HTML table follows the marker span, so an app outside Eigen still pastes a real table.
                const eigenData: EigenClipboardData = {
                    version: 1,
                    items: [buildCellRangeClipboardItem(ctx, pending.cellText)],
                };
                writeEigenClipboard(e, eigenData, pending.plainText, pending.html);
            },
            [getContext, resolveMediaPath, setContext, refs],
        );

        const onPaste = useCallback(
            (e: ClipboardEvent) => {
                // With more than one workbook on a page, only the focused one takes the paste. The open cell editor
                // pastes into itself, as text, and a range pick on the grid only selects.
                const { activeElement } = document;
                const { editingCellPosition, pickingRange } = getContext();
                if (
                    (refs.cellInput.current === activeElement ||
                        activeElement?.className === 'sheet-overlay' ||
                        (activeElement?.matches('[data-floating-id]') &&
                            refs.workbookContainer.current?.contains(activeElement))) &&
                    e.clipboardData &&
                    editingCellPosition.length === 0 &&
                    !pickingRange
                ) {
                    e.preventDefault();
                    pasteClipboard(e.clipboardData, valuesKey.current);
                }
            },
            [getContext, pasteClipboard, refs],
        );

        useEffect(() => {
            document.addEventListener('copy', onCopy);
            document.addEventListener('cut', onCopy);
            document.addEventListener('paste', onPaste);
            return () => {
                document.removeEventListener('copy', onCopy);
                document.removeEventListener('cut', onCopy);
                document.removeEventListener('paste', onPaste);
            };
        }, [onCopy, onPaste]);

        useImperativeHandle(ref, () => generateAPIs(getContext, setContext, handleUndo, handleRedo, beginGesture), [
            getContext,
            setContext,
            handleUndo,
            handleRedo,
            beginGesture,
        ]);

        return (
            <WorkbookContext.Provider value={providerValue}>
                <ModalProvider>
                    <div
                        className="flex flex-col w-full h-full m-0 p-0 font-[inherit] bg-background relative overflow-hidden"
                        ref={workbookContainer}
                        onKeyDown={onKeyDown}
                    >
                        <section
                            aria-labelledby="shortcuts-heading"
                            id="shortcut-list"
                            className="sr-only"
                            tabIndex={0}
                            aria-live="polite"
                        >
                            <h2 id="shortcuts-heading">Keyboard shortcuts</h2>
                            <ul>
                                <li>Toggle sheet focus lock: {spokenKeys(SHEET_HOTKEYS.focusLock)}.</li>
                                <li>Select range: Shift, arrow keys.</li>
                                <li>Fill down from the first cell: {spokenKeys(SHEET_HOTKEYS.fillDown)}.</li>
                                <li>Fill right from the first cell: {spokenKeys(SHEET_HOTKEYS.fillRight)}.</li>
                                <li>Bold text: {spokenKeys(SHEET_HOTKEYS.bold)}.</li>
                                <li>Italic text: {spokenKeys(SHEET_HOTKEYS.italic)}.</li>
                                <li>Underline text: {spokenKeys(SHEET_HOTKEYS.underline)}.</li>
                                <li>Clear formatting: {spokenKeys(SHEET_HOTKEYS.clearFormatting)}.</li>
                                <li>Select all: {spokenKeys(SHEET_HOTKEYS.selectAll)}.</li>
                                <li>Cut: {spokenKeys(SHEET_HOTKEYS.cut)}.</li>
                                <li>Copy: {spokenKeys(SHEET_HOTKEYS.copy)}.</li>
                                <li>Paste: {spokenKeys(SHEET_HOTKEYS.paste)}.</li>
                                <li>Paste values only: {spokenKeys(SHEET_HOTKEYS.pasteValues)}.</li>
                                <li>Undo: {spokenKeys(SHEET_HOTKEYS.undo)}.</li>
                                <li>Redo: {spokenKeys(SHEET_HOTKEYS.redo)}.</li>
                                <li>Delete cell content: Delete or Backspace.</li>
                                <li>Confirm cell edit and move down: Enter.</li>
                                <li>Move right: Tab.</li>
                                <li>Move left: Shift, Tab.</li>
                            </ul>
                        </section>
                        {refusal !== undefined && (
                            <div className="flex shrink-0 items-center justify-center gap-2 border-b bg-destructive/10 app-gutter-x py-1.5 text-xs text-destructive">
                                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                                <span>
                                    {REFUSAL_NOTICE[refusal]} It is shown blank and read-only, so nothing gets
                                    overwritten.
                                </span>
                            </div>
                        )}
                        <WorkbookMenuBar ref={menuBar} leftItems={toolbarLeftItems} rightItems={toolbarRightItems} />
                        <div className="flex min-h-0 flex-1">
                            <div className="relative isolate flex min-w-0 flex-1 flex-col">
                                <FxEditor />
                                <div className="relative flex min-h-0 flex-1 flex-col" {...gridHandlers}>
                                    <Sheet />
                                    {gridLayer}
                                </div>
                                <SheetTab />
                                <ComputingChip />
                            </div>
                            <div ref={slot} className="contents">
                                {rightSlot}
                            </div>
                        </div>
                        <FilterMenu />
                    </div>
                </ModalProvider>
                <HostReports
                    onChange={onChange}
                    allowEdit={allowEdit}
                    commentCards={commentCards}
                    aspectLocked={aspectLocked}
                />
            </WorkbookContext.Provider>
        );
    },
);
