// The Workbook: the sheet editor's root component and the context every part of the grid reads. It loads the host's
// document into a Session as it mounts, and runs the new one a Session hands it when the document loads again, and
// React renders the Context the Session commits. A change of the view or an edit runs as a recipe through setContext,
// at the call, and undo and redo are a press the Session takes. The grid edits where the host allows it once the
// document has loaded: one that could not be loaded shows blank and read-only under a banner that says why. A host's
// hooks stay in a ref read at call time, so a host render writes nothing. It also owns the clipboard listeners, the
// imperative API a host reaches through its ref, and the menu bar over the grid with a host's pane, such as comments.

import { formatWithLabels, matchesKeyboardEvent } from '@tanstack/react-hotkeys';
import { isSketchCapped, readChartSpec } from '@workspace/lib/charts';
import {
    buildImageClipboardItem,
    buildTextClipboardItem,
    classifyPaste,
    clipboardTextItemHasContent,
    svgToImageFile,
    writeEigenClipboard,
} from '@workspace/lib/clipboard';
import { useMediaResolver } from '@workspace/lib/drive';
import type { FloatingRecordItem } from '@workspace/lib/sheets';
import { cellFontSize } from '@workspace/lib/sheets';
import type { ChartRecord, ImageRecord } from '@workspace/lib/sheets/ops';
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
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
} from 'react';
import { WorkbookContext } from '../../context';
import { ModalProvider } from '../../context/modal';
import type { Book } from '../../engine/book/handle';
import { sheetNames } from '../../engine/book/handle';
import { resolveRangeChartData, seriesName } from '../../engine/chart-data';
import type { ChartPanelState, Context, GlobalCache, Hooks, RefValues, Settings } from '../../state';
import {
    COPY_ACTION_TABLE_MARKER,
    cancelNormalSelected,
    createFilterOptions,
    defaultContext,
    handleGlobalKeyDown,
    SHEET_HOTKEYS,
    sheetChartClipboardItem,
} from '../../state';
import { consumePendingCopy } from '../../state/modules/clipboard';
import type { Recipe } from '../../state/session';
import { mayEdit, Session } from '../../state/session';
import { deleteFloatingObject, pasteCharts } from '../../state/writers/objects';
import { pasteCells } from '../../state/writers/paste/paste';
import { FilterMenu } from '../ContextMenu/FilterMenu';
import { FxEditor } from '../FxEditor';
import { WorkbookMenuBar } from '../MenuBar';
import { Sheet } from '../Sheet';
import { SheetTab } from '../SheetTab';
import { generateAPIs } from './api';
import { ComputingChip } from './computing-chip';

export type WorkbookInstance = ReturnType<typeof generateAPIs>;

type AdditionalProps = {
    // The book after each change, with the sheet the tab shows. A document that could not be loaded hands none.
    onChange?: (book: Book, currentSheetId: string) => void;
    toolbarLeftItems?: React.ReactNode;
    toolbarRightItems?: React.ReactNode;
    // A host's pane, such as its comments, under the menu bar and beside the grid. Its keys are its own.
    rightSlot?: React.ReactNode;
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
            width: ctx.visibledatacolumn[c2] - (c1 === 0 ? 0 : ctx.visibledatacolumn[c1 - 1]),
            height: ctx.visibledatarow[r2] - (r1 === 0 ? 0 : ctx.visibledatarow[r1 - 1]),
        },
        typography: { fontSize: cellFontSize(ctx.book.sheet(ctx.currentSheetId)?.look(r1, c1).fs) },
    });
}

// The image or chart the person selected on the current sheet, for the app's panels and the copy. A record keeps its
// reference while it is unchanged.
function activeFloating(ctx: Context): { image?: Readonly<ImageRecord>; chart?: Readonly<ChartRecord> } {
    const { activeObject } = ctx;
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    return {
        image: activeObject?.kind === 'image' ? sheet?.records('image').get(activeObject.id) : undefined,
        chart: activeObject?.kind === 'chart' ? sheet?.records('chart').get(activeObject.id) : undefined,
    };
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
            stored,
            allowEdit = true,
            hooks,
            commentCards,
            aspectLocked = false,
        },
        ref,
    ) => {
        const hooksRef = useRef<Hooks>({});
        hooksRef.current = hooks ?? {};
        const { resolveMediaPath } = useMediaResolver();
        const globalCache = useRef<GlobalCache>({
            scrollLeft: 0,
            scrollTop: 0,
            scrollListeners: new Set(),
        });
        const cellInput = useRef<HTMLDivElement>(null);
        const fxInput = useRef<HTMLDivElement>(null);
        const canvas = useRef<HTMLCanvasElement>(null);
        const cellArea = useRef<HTMLDivElement>(null);
        const workbookContainer = useRef<HTMLDivElement>(null);
        const menuBar = useRef<HTMLDivElement>(null);
        const slot = useRef<HTMLDivElement>(null);

        const refs: RefValues = useMemo(
            () => ({
                globalCache: globalCache.current,
                cellInput,
                fxInput,
                canvas,
                cellArea,
                workbookContainer,
                hooks: hooksRef,
            }),
            [],
        );

        // The document loads in the worker the grid's mount starts, and loads again in the new Session, and new
        // worker, that a Session hands over in its place.
        const [session, setSession] = useState(() => Session.load({ ...defaultContext(refs), commentCards }, stored));
        useEffect(() => session.run(setSession), [session]);
        // The workbook as it was last rendered. `getContext` holds every change so far: a change lands there at its
        // call and React renders it a moment later, so a read outside render sees a change made just before.
        const context = useSyncExternalStore(session.subscribe, session.context);
        const getContext = session.context;

        const setContext = session.step;
        const handleUndo = useCallback(() => session.undo(false), [session]);
        const handleRedo = useCallback(() => session.undo(true), [session]);

        // A changed right or a card's new color takes a new context, which every reader and the painter follow, so
        // the grid's controls open or close and the corner mark repaints. No grid edits a document that has yet to
        // load, and a filter shows its buttons only on a grid that may edit. A right taken mid-edit closes the edit,
        // which could never be written.
        const editable = mayEdit(context, allowEdit);
        useEffect(() => {
            setContext((ctx) => {
                ctx.commentCards = commentCards;
                if (ctx.allowEdit === editable) return;
                ctx.allowEdit = editable;
                if (!editable) cancelNormalSelected(ctx);
                createFilterOptions(ctx);
            });
        }, [editable, commentCards, setContext]);

        useEffect(() => {
            if (context.selections != null) {
                hooksRef.current.afterSelectionChange?.(context.currentSheetId, context.selections[0]);
            }
        }, [context.currentSheetId, context.selections]);

        // Tells the app which image or chart is selected, for its properties panel. The item is memoized on the record,
        // so the app's setState bails out when nothing moved.
        const { image: imageRecord, chart: chartRecord } = activeFloating(context);
        const activeId = context.activeObject?.id;
        const activeItem = useMemo((): FloatingRecordItem | null => {
            if (activeId === undefined) return null;
            if (imageRecord) return { kind: 'image', id: activeId, object: imageRecord };
            if (chartRecord) return { kind: 'chart', id: activeId, object: chartRecord };
            return null;
        }, [activeId, imageRecord, chartRecord]);
        useEffect(() => {
            hooksRef.current.onActiveObjectChange?.(activeItem);
        }, [activeItem]);

        // Rebuilt on every sheet change while a chart is selected: a renamed sheet renames its data range,
        // and an edited cell its slices. Memoized, so the app's setState bails out when nothing changed.
        const chartPanel = useMemo((): ChartPanelState | null => {
            if (activeId === undefined || !chartRecord) return null;
            const { spec } = readChartSpec(chartRecord);
            const data = spec?.data;
            const resolved = data?.source === 'range' ? resolveRangeChartData(data, context.book) : data;
            return {
                id: activeId,
                chart: chartRecord,
                sheetId: context.currentSheetId,
                sheets: sheetNames(context.book),
                categories: typeof resolved === 'object' ? resolved.categories : [],
                seriesNames: data?.source === 'range' ? data.series.map((s) => seriesName(s.name, context.book)) : [],
                sketchCapped: spec !== null && typeof resolved === 'object' && isSketchCapped(spec, resolved),
            };
        }, [activeId, chartRecord, context.currentSheetId, context.book]);
        useEffect(() => {
            hooksRef.current.onChartPanelChange?.(chartPanel);
        }, [chartPanel]);

        // One paste of what the clipboard holds, from a paste event or from a menu row that read the clipboard. A
        // read-only grid pastes nothing, so no hook uploads an image that can't land.
        const pasteClipboard = useCallback(
            (clipboardData: DataTransfer) => {
                if (!getContext().allowEdit) return;
                const hooks = hooksRef.current;
                const toCells = (cells: DataTransfer) =>
                    setContext((ctx, apply) => pasteCells(ctx, apply, cells, hooks.onPasteImageFile));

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
                        const copied = globalCache.current.copiedChart;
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
            [getContext, setContext],
        );

        const providerValue = useMemo(
            () => ({
                context,
                getContext,
                setContext,
                aspectLocked,
                handleUndo,
                handleRedo,
                pasteClipboard,
                refs,
            }),
            [context, getContext, aspectLocked, handleUndo, handleRedo, pasteClipboard, refs, setContext],
        );

        useEffect(() => {
            if (context.refusal === undefined) onChange?.(context.book, context.currentSheetId);
        }, [context.book, context.currentSheetId, context.refusal, onChange]);

        const onKeyDown = useCallback(
            (e: React.KeyboardEvent<HTMLDivElement>) => {
                // A portalled menu, popover or dialog renders outside this div, but its keydown still bubbles here
                // through the React tree, where it would move the selection and take the focus out of the menu.
                if (!(e.target instanceof Node && e.currentTarget.contains(e.target))) return;
                if (slot.current?.contains(e.target)) return;
                const { nativeEvent } = e;
                // The bar sits inside this div, and its other keys are its own: the Enter or Space that opens one of
                // its menus would open the cell editor too.
                if (menuBar.current?.contains(e.target)) return;
                setContext((draftCtx, apply) => {
                    const input = cellInput.current;
                    if (!input) return;
                    handleGlobalKeyDown(draftCtx, apply, input, nativeEvent, allowEdit);
                });
            },
            [setContext, allowEdit],
        );

        // Undo and redo are the Session's, not a recipe's, so they are caught on the page before any handler: from the
        // grid, from a control of the workbook, and from the page a closed control left the focus on, such as the font
        // size box after Enter. A text field, the open cell editor included, keeps its own.
        const onUndoKey = useCallback(
            (e: KeyboardEvent) => {
                const { undo, redo, redoAlt } = SHEET_HOTKEYS;
                const again = [redo, redoAlt].some((keys) => matchesKeyboardEvent(e, keys));
                if (!again && !matchesKeyboardEvent(e, undo)) return;
                const { activeElement } = document;
                const onGrid = activeElement === cellInput.current && getContext().editingCellPosition.length === 0;
                const inWorkbook =
                    !isTypingTarget() &&
                    (activeElement === document.body || !!workbookContainer.current?.contains(activeElement));
                if (!onGrid && !inWorkbook) return;
                e.preventDefault();
                e.stopPropagation();
                if (again) handleRedo();
                else handleUndo();
            },
            [getContext, handleUndo, handleRedo],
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
                    !workbookContainer.current?.contains(activeElement);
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
                    writeEigenClipboard(e, { version: 1, items: [item] });
                    globalCache.current.copiedChart = { inline: item.parts, chart };
                    if (e.type === 'cut') setContext(cutActiveObject);
                    return;
                }
                // A selected image wins over the pending cell copy. It goes out as the Eigen clipboard item alone, as
                // Vector's does, since a native copy event can't wait for the image's file to load.
                if (image && floating) {
                    const source = resolveMediaPath(image.mediaName);
                    if (source) {
                        e.preventDefault();
                        // Drop any cell table the keyboard copy staged, so a later native-menu copy
                        // with no image active can't emit this stale table.
                        consumePendingCopy();
                        const item = buildImageClipboardItem({
                            mediaName: image.mediaName,
                            source,
                            box: { width: image.width, height: image.height, angle: image.angle },
                        });
                        writeEigenClipboard(e, { version: 1, items: [item] });
                        if (e.type === 'cut') setContext(cutActiveObject);
                        return;
                    }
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
            [getContext, resolveMediaPath, setContext],
        );

        const onPaste = useCallback(
            (e: ClipboardEvent) => {
                // With more than one workbook on a page, only the focused one takes the paste. A selected image or
                // chart holds the focus too. The open cell editor pastes into itself, as text.
                const { activeElement } = document;
                if (
                    (cellInput.current === activeElement ||
                        activeElement?.className === 'sheet-overlay' ||
                        (activeElement?.matches('[data-floating-id]') &&
                            workbookContainer.current?.contains(activeElement))) &&
                    e.clipboardData &&
                    getContext().editingCellPosition.length === 0
                ) {
                    e.preventDefault();
                    pasteClipboard(e.clipboardData);
                }
            },
            [getContext, pasteClipboard],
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

        useImperativeHandle(
            ref,
            () => generateAPIs(getContext, setContext, handleUndo, handleRedo, session.beginGesture),
            [getContext, setContext, handleUndo, handleRedo, session],
        );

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
                                <li>Toggle sheet focus lock: {formatWithLabels(SHEET_HOTKEYS.focusLock)}.</li>
                                <li>Select range: Shift, arrow keys.</li>
                                <li>Fill down from the first cell: {formatWithLabels(SHEET_HOTKEYS.fillDown)}.</li>
                                <li>Fill right from the first cell: {formatWithLabels(SHEET_HOTKEYS.fillRight)}.</li>
                                <li>Bold text: {formatWithLabels(SHEET_HOTKEYS.bold)}.</li>
                                <li>Italic text: {formatWithLabels(SHEET_HOTKEYS.italic)}.</li>
                                <li>Underline text: {formatWithLabels(SHEET_HOTKEYS.underline)}.</li>
                                <li>Clear formatting: {formatWithLabels(SHEET_HOTKEYS.clearFormatting)}.</li>
                                <li>Select all: {formatWithLabels(SHEET_HOTKEYS.selectAll)}.</li>
                                <li>Cut: {formatWithLabels(SHEET_HOTKEYS.cut)}.</li>
                                <li>Copy: {formatWithLabels(SHEET_HOTKEYS.copy)}.</li>
                                <li>Paste: {formatWithLabels(SHEET_HOTKEYS.paste)}.</li>
                                <li>Undo: {formatWithLabels(SHEET_HOTKEYS.undo)}.</li>
                                <li>Redo: {formatWithLabels(SHEET_HOTKEYS.redo)}.</li>
                                <li>Delete cell content: Delete or Backspace.</li>
                                <li>Confirm cell edit and move down: Enter.</li>
                                <li>Move right: Tab.</li>
                                <li>Move left: Shift, Tab.</li>
                            </ul>
                        </section>
                        {context.refusal !== undefined && (
                            <div className="flex shrink-0 items-center justify-center gap-2 border-b bg-destructive/10 app-gutter-x py-1.5 text-xs text-destructive">
                                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                                <span>
                                    {REFUSAL_NOTICE[context.refusal]} It is shown blank and read-only, so nothing gets
                                    overwritten.
                                </span>
                            </div>
                        )}
                        <WorkbookMenuBar ref={menuBar} leftItems={toolbarLeftItems} rightItems={toolbarRightItems} />
                        <div className="flex min-h-0 flex-1">
                            <div className="relative flex min-w-0 flex-1 flex-col">
                                <FxEditor />
                                <Sheet />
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
            </WorkbookContext.Provider>
        );
    },
);
