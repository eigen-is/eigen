// The box a Docs figure draws in inside the editor, such as an image's or a chart's: the node view's wrapper that the
// page's figure rules lay out, its selection ring, its grips and its comment mark. A figure in front of or behind the
// text is that wrapper placed at its offsets, with its grips in a sibling above every layer, where a press drags it.
// Its plugins handle a click beside the box and a drag out of its paragraph, and keep what lasts while a figure stays
// selected, such as its crop mode. Each node view draws inside.

import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { EditorState, Transaction } from '@tiptap/pm/state';
import { NodeSelection, Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Mapping } from '@tiptap/pm/transform';
import type { Decoration as PMDecoration } from '@tiptap/pm/view';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { NodeViewProps, ReactNodeViewRendererOptions } from '@tiptap/react';
import { NodeViewWrapper } from '@tiptap/react';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import type { FigureFrameAttrs, FigureFrameNode, FigureLayout } from '@workspace/lib/docs/eigendoc';
import {
    cmText,
    figureLayoutStyle,
    figurePlacement,
    heightAtWidth,
    isPositioned,
    pxToMm,
    readFigureAttrs,
    readFigureFrameAttrs,
    readFrameSide,
} from '@workspace/lib/docs/eigendoc';
import type { Box } from '@workspace/lib/vector';
import { CommentIndicator } from '@workspace/ui/components/comments';
import type { CoupledSize } from '@workspace/ui/components/properties-panel';
import type { ObjectTransformProps } from '@workspace/ui/components/transform/object-transform';
import { ObjectTransform } from '@workspace/ui/components/transform/object-transform';
import { cn } from '@workspace/ui/lib/utils';
import type React from 'react';
import type { ReactNode } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { cornerMarkOf, SHOWN_CARD_ATTRIBUTE } from './comment-mark';
import type { PaperRoom } from './positioned-figure';
import { roomOnPaper } from './positioned-figure';
import { pageScale, pageWidths, textColumnWidth } from './text-column';

// The resize floor of a figure, in px. An image has none but a pixel a side, so a thin divider or a small icon keeps its
// shape. A chart keeps 100 px a side, as an axis and its labels need the room.
const IMAGE_FLOOR: FigureSize = { width: 1, height: 1 };
export const CHART_FLOOR: FigureSize = { width: 100, height: 100 };

// The widest a resize makes a figure. A page-less doc reads the page map, never the reader's own text width, so a block
// figure there may grow past the reader's column up to the paper.
export function figureMaxWidth(editor: Editor, layout: FigureLayout | null | undefined) {
    const { paper, column, pageless } = pageWidths(editor);
    const wrap = layout === 'wrap-left' || layout === 'wrap-right';
    if (isPositioned(layout) || (pageless && !wrap)) return paper;
    const fullWidth = pageless ? column : (textColumnWidth(editor.view.dom) ?? Infinity);
    return wrap ? fullWidth * 0.5 : fullWidth;
}

// The whole width a resize writes, such as a grip's or Shift and an arrow's.
export function clampFigureWidth(width: number, maxWidth: number, minWidth: number = IMAGE_FLOOR.width) {
    return Math.round(Math.max(minWidth, Math.min(maxWidth, width)));
}

// A figure's drawn box, such as an image's, a chart's or a text box's, in page px.
export type FigureSize = { width: number; height: number };

// A size the panel asks for, fitted to `maxWidth`. A side it leaves out stays out, so an unlocked edit of one side
// never moves the other, and unlike a grip's it stays unrounded, as a typed cm gives a fraction of a px.
export function fitFigureSize(size: CoupledSize, maxWidth: number, floor: FigureSize = IMAGE_FLOOR): CoupledSize {
    const { width, height } = size;
    if (width === undefined) return height === undefined ? {} : { height: Math.max(floor.height, height) };
    const fitted = Math.max(floor.width, Math.min(maxWidth, width));
    if (height === undefined) return { width: fitted };
    return { width: fitted, height: Math.max(floor.height, heightAtWidth({ width, height }, fitted)) };
}

// A dragged box fitted to the column. With a ratio the width is the one the box allows at it, so a box whose top
// stopped at the paper's caps the width too.
export function fitFigureBox(
    next: Box,
    maxWidth: number,
    ratio: number | null,
    floor: FigureSize = IMAGE_FLOOR,
): FigureSize {
    if (ratio === null) {
        return {
            width: clampFigureWidth(next.width, maxWidth, floor.width),
            height: Math.round(Math.max(floor.height, next.height)),
        };
    }
    const width = clampFigureWidth(Math.min(next.width, next.height * ratio), maxWidth, floor.width);
    return { width, height: width / ratio };
}

// A wrap halves the cap, so a switch to one shrinks a wider figure in the same write, or nothing wraps beside it. A
// place in front of or behind the text keeps the figure where it is drawn instead.
export function setFigureLayout(
    editor: Editor,
    attributes: FigureFrameAttrs,
    { width, height }: { width?: number | null; height?: number | null },
    write: (attributes: FigureFrameAttrs & { width?: number; height?: number }) => boolean,
): boolean {
    const { layout } = attributes;
    if (isPositioned(layout)) return editor.commands.positionFigure(layout);
    const maxWidth = layout ? figureMaxWidth(editor, layout) : Infinity;
    if (!width || width <= maxWidth) return write(attributes);
    const fitted = clampFigureWidth(width, maxWidth);
    return write({
        ...attributes,
        width: fitted,
        ...(height && { height: Math.round(heightAtWidth({ width, height }, fitted)) }),
    });
}

export const setImageLayout = (editor: Editor, attributes: FigureFrameAttrs) =>
    setFigureLayout(editor, attributes, readFigureAttrs(editor.getAttributes('figure')), (written) =>
        editor.commands.updateFigure(written),
    );

// Left and width go as custom properties, because in a page-less doc a prose rule clamps them into the column and the
// strip beside it, and the stored place draws unchanged when the doc goes back to pages.
const placeStyle = (top: number, left: number, width: number | undefined): Record<string, string | number> => ({
    top,
    '--figure-left': `${left}px`,
    ...(width !== undefined && { '--figure-width': `${width}px` }),
});

// A grip's readout, in cm as Docs' fields show a size.
export const figureSize = ({ width, height }: Box) => `${cmText(pxToMm(width), 1)} × ${cmText(pxToMm(height), 1)} cm`;

// TipTap re-renders a React node view only when its node changes, and a comment mark's color arrives as a decoration,
// so this re-renders on every update. True keeps the view, where false would make ProseMirror draw a new one.
export const RERENDER_ON_DECORATIONS: Partial<ReactNodeViewRendererOptions> = {
    update: ({ updateProps }) => {
        updateProps();
        return true;
    },
};

export type FigureFrameOptions = {
    // The host decides whether a menu opens, so a figure with no rows keeps the browser's own. `cardId` is the card its
    // corner mark shows.
    onContextMenu: (node: PMNode, pos: number, event: React.MouseEvent, cardId: string | undefined) => void;
    onOpenComment: (cardId: string) => void;
};

// How far a grip moved a box's left and top edges, in page px. A west or a north grip moves them, as the opposite edge
// stays put, which a figure in front of or behind the text follows with its offsets.
type FigureShift = { dx: number; dy: number };

// The offsets of a positioned figure whose grip moved its edges by `shift`; none for a figure in the flow.
export function shiftedOffsets({ layout, offsetX, offsetY }: FigureFrameAttrs, { dx, dy }: FigureShift) {
    if (!isPositioned(layout) || (dx === 0 && dy === 0)) return {};
    return { offsetX: Math.round((offsetX ?? 0) + dx), offsetY: Math.round((offsetY ?? 0) + dy) };
}

// The fitted size keeps the edges opposite the grip where they were.
const shiftOf = (next: Box, start: Box, size: FigureSize): FigureShift => ({
    dx: next.x === start.x ? 0 : start.width - size.width,
    dy: next.y === start.y ? 0 : start.height - size.height,
});

// The dragged box with its west, east and north edges no further out than `room` from where they were pressed.
export function keptOnPaper(next: Box, start: Box, room: PaperRoom | null): Box {
    if (!room) return next;
    const left = Math.max(next.x, start.x - room.west);
    const right = Math.min(next.x + next.width, start.x + start.width + room.east);
    const top = Math.max(next.y, start.y - room.north);
    return { ...next, x: left, y: top, width: right - left, height: next.y + next.height - top };
}

// A grip's gesture on a figure: its preview, which the view draws while it runs, and the transform's handlers.
export type FigureResize<T extends FigureSize = FigureSize> = {
    preview: { size: T; shift: FigureShift } | null;
    onTransform: (next: Box) => void;
    onCommit: (next: Box, start: Box) => void;
    onGestureEnd: () => void;
};

// A resize previews locally and writes once, at the commit. `fit` turns a dragged box into the fitted size, and `stored`
// picks what the node keeps of it, which the commit writes with the offsets a west or a north grip moved.
export function useFigureResize<T extends FigureSize>({
    editor,
    getPos,
    node,
    getMaxWidth,
    fit,
    stored,
}: Pick<NodeViewProps, 'editor' | 'getPos' | 'node'> & {
    getMaxWidth: () => number;
    fit: (box: Box, maxWidth: number) => T;
    stored: (size: T) => Partial<FigureSize>;
}): FigureResize<T> {
    const [preview, setPreview] = useState<{ size: T; shift: FigureShift } | null>(null);
    // ObjectTransform has no onStart, so the first onTransform of a gesture, the box as pressed, latches the start, the
    // max width and a positioned figure's room on the paper: a forced layout per move costs too much.
    const gestureStart = useRef<Box | null>(null);
    const gestureMaxWidth = useRef(Number.POSITIVE_INFINITY);
    const gestureRoom = useRef<PaperRoom | null>(null);

    const onTransform = useCallback(
        (next: Box) => {
            if (!gestureStart.current) {
                gestureStart.current = next;
                // A hidden surface reports <=0, which the fit's floor wins over.
                gestureMaxWidth.current = getMaxWidth();
                const pos = getPos();
                gestureRoom.current = pos === undefined ? null : roomOnPaper(editor, pos, next.width);
            }
            const box = keptOnPaper(next, gestureStart.current, gestureRoom.current);
            const size = fit(box, gestureMaxWidth.current);
            setPreview({ size, shift: shiftOf(box, gestureStart.current, size) });
        },
        [editor, getPos, getMaxWidth, fit],
    );

    const onCommit = useCallback(
        (next: Box, start: Box) => {
            const box = keptOnPaper(next, start, gestureRoom.current);
            const size = fit(box, gestureMaxWidth.current);
            const offsets = shiftedOffsets(readFigureFrameAttrs(node.attrs), shiftOf(box, start, size));
            const pos = getPos();
            if (pos !== undefined) editor.commands.resizeFigure(pos, { ...stored(size), ...offsets });
        },
        [editor, getPos, node.attrs, fit, stored],
    );

    // Every gesture ends here, an Escape or a click that commits nothing too, and a deselect mid-drag unmounts the
    // transform, which ends it as well.
    const onGestureEnd = useCallback(() => {
        gestureStart.current = null;
        setPreview(null);
    }, []);

    return { preview, onTransform, onCommit, onGestureEnd };
}

// How far, in screen px, a press travels before it is a drag rather than a click.
const CLICK_SLOP = 3;

// A drag of a figure in front of or behind the text previews its travel in page px and writes once, at the release.
// With `onClick`, a press that travels no further than a click's slop moves nothing and is a click.
function useFigureMove({ editor, getPos, selected }: Pick<NodeViewProps, 'editor' | 'getPos' | 'selected'>): {
    travel: FigureShift | null;
    startMove: (e: React.PointerEvent, onClick?: (e: React.PointerEvent) => void) => void;
} {
    const [travel, setTravel] = useState<FigureShift | null>(null);
    // The gesture's document listeners end with it, or with the view.
    const gesture = useRef<AbortController | null>(null);
    useEffect(() => () => gesture.current?.abort(), []);

    const startMove = (e: React.PointerEvent, onClick?: (e: React.PointerEvent) => void) => {
        const pos = getPos();
        if (e.button !== 0 || !editor.isEditable || pos === undefined) return;
        // A finger on an image that isn't selected scrolls the page.
        if (e.pointerType === 'touch' && !selected) return;
        // ProseMirror then sees no mousedown, so it neither selects text nor starts the browser's drag.
        e.preventDefault();
        if (!selected) {
            editor.view.focus();
            editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)));
        }
        const scale = pageScale(editor.view.dom);
        const { clientX, clientY, pointerId } = e;
        let moved: FigureShift | null = null;
        gesture.current?.abort();
        const controller = new AbortController();
        gesture.current = controller;
        const end = (commit: boolean) => {
            controller.abort();
            setTravel(null);
            const at = getPos();
            if (commit && moved && at !== undefined) editor.commands.moveFigure(at, moved);
            else if (commit && onClick) onClick(e);
        };
        const { signal } = controller;
        document.addEventListener(
            'pointermove',
            (me) => {
                if (me.pointerId !== pointerId) return;
                const still = Math.hypot(me.clientX - clientX, me.clientY - clientY) <= CLICK_SLOP;
                if (onClick && !moved && still) return;
                moved = { dx: (me.clientX - clientX) / scale, dy: (me.clientY - clientY) / scale };
                setTravel(moved);
            },
            { signal },
        );
        document.addEventListener('pointerup', (pe) => pe.pointerId === pointerId && end(true), { signal });
        document.addEventListener('pointercancel', (pe) => pe.pointerId === pointerId && end(false), { signal });
        // Ahead of the editor's keymap, whose Escape would put the caret beside the figure mid-drag.
        document.addEventListener(
            'keydown',
            (ke) => {
                if (ke.key !== 'Escape') return;
                ke.preventDefault();
                ke.stopPropagation();
                end(false);
            },
            { signal, capture: true },
        );
    };

    return { travel, startMove };
}

type FigureFrameProps = Pick<NodeViewProps, 'node' | 'selected' | 'editor' | 'extension' | 'getPos' | 'decorations'> & {
    // The box the transform chrome resizes; none shows the plain ring on a selected figure.
    box: Box | null;
    // The grips' gesture. A positioned box draws at its preview's shift, as a west or a north grip moves its edges.
    resize: FigureResize;
    resizeMode: 'aspect' | 'free';
    label: string;
    keyShortcuts?: string;
    className?: string;
    // A text box's: a move, a drag or a selection starts on a band along its edge alone, in the border and padding of
    // `text`, and a press inside goes to `onInsidePress`, or to its open editor when there is none.
    dragSurface?: { onInsidePress: ((e: React.PointerEvent) => void) | null; text: HTMLElement | null };
    // A picture's crop mode, drawn in place of the grips, which holds the figure where it is.
    cropChrome?: (screenDeltaToScene: ObjectTransformProps['screenDeltaToScene']) => ReactNode;
    onDoubleClick?: () => void;
    children: ReactNode;
};

// How close to a box's edge, in screen px, a press moves or drags it instead of reaching its text.
const EDGE_BAND = 6;

// The band never reaches the text: on a side with less border and padding than the band, it is that border and padding.
function inEdgeBand(edge: Element, text: HTMLElement | null, { clientX: x, clientY: y }: React.PointerEvent) {
    const { left, right, top, bottom, width } = edge.getBoundingClientRect();
    const style = text && getComputedStyle(text);
    // The padding is in the page's px, which a page drawn scaled draws smaller.
    const scale = text && text.offsetWidth > 0 ? width / text.offsetWidth : 1;
    const band = (side: 'left' | 'right' | 'top' | 'bottom') => {
        if (!style) return EDGE_BAND;
        const inset = parseFloat(style.getPropertyValue(`padding-${side}`)) || 0;
        const border = parseFloat(style.getPropertyValue(`border-${side}-width`)) || 0;
        return Math.min(EDGE_BAND, (inset + border) * scale);
    };
    return x < left + band('left') || x > right - band('right') || y < top + band('top') || y > bottom - band('bottom');
}

// The grips fill the frame, which already draws at the box's size.
const fillFrame = (): React.CSSProperties => ({ inset: 0 });

// A selected positioned figure's chrome is a sibling at the same place above both layers, so text over a behind image
// never covers its grips.
export function FigureFrame({
    node,
    selected,
    editor,
    extension,
    getPos,
    decorations,
    box,
    resize,
    resizeMode,
    label,
    keyShortcuts,
    className,
    dragSurface,
    cropChrome,
    onDoubleClick,
    children,
}: FigureFrameProps) {
    const { onContextMenu, onOpenComment }: FigureFrameOptions = extension.options;
    const { cardId, color } = cornerMarkOf(decorations);
    const caption = node.attrs.caption || '';
    const isEditable = editor.isEditable;
    const frame = readFigureFrameAttrs(node.attrs);
    const placement = figurePlacement(frame);
    // A figure draws smaller than its stored size on a page drawn scaled, or when wider than its room, so a grip's
    // delta divides by its drawn width over its stored one, measured as it is pressed.
    const scale = useRef(1);
    const screenDeltaToScene = useCallback(
        (dx: number, dy: number) => ({ dx: dx / scale.current, dy: dy / scale.current }),
        [],
    );
    const contentRef = useRef<HTMLDivElement | null>(null);
    const measureScale = () => {
        const drawn = contentRef.current?.getBoundingClientRect().width ?? 0;
        scale.current = box && box.width > 0 && drawn > 0 ? drawn / box.width : pageScale(editor.view.dom);
    };

    const { travel, startMove } = useFigureMove({ editor, getPos, selected });
    const shift = resize.preview?.shift;
    // Where a positioned box draws; none for a figure in the flow.
    const place = figureLayoutStyle({
        ...frame,
        offsetX: (frame.offsetX ?? 0) + (shift?.dx ?? 0) + (travel?.dx ?? 0),
        offsetY: (frame.offsetY ?? 0) + (shift?.dy ?? 0) + (travel?.dy ?? 0),
        width: box?.width ?? readFrameSide(node.attrs.width),
    });
    const chrome = place && box;

    const grips = box && (
        <ObjectTransform
            box={box}
            boxToStyle={fillFrame}
            screenDeltaToScene={screenDeltaToScene}
            showRotate={false}
            resizeMode={resizeMode}
            formatSize={figureSize}
            // The default minSize of 1 stays: in aspect mode the component floors both sides, so a floor of
            // 100 would force a 4:1 banner to 400 px wide. The host's fit clamps the size instead.
            onTransform={resize.onTransform}
            onCommit={resize.onCommit}
            onGestureEnd={resize.onGestureEnd}
        />
    );
    const transform = cropChrome ? cropChrome(screenDeltaToScene) : grips;
    // After the transform, whose top-right grip would cover it. A button, so ProseMirror selects no node, and a
    // prevented press keeps the focus in the editor and starts no drag.
    const comment = cardId && !cropChrome && (
        <button
            type="button"
            className="absolute top-0 right-0"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onOpenComment(cardId)}
            aria-label="Open comment"
            {...{ [SHOWN_CARD_ATTRIBUTE]: cardId }}
        >
            <CommentIndicator color={color} className="block" />
        </button>
    );

    // A box with no padding and no outline has no band, so a drag inside a selected positioned one moves it too, as in
    // Google Docs, and only a click goes to its text.
    const press =
        (move: ((e: React.PointerEvent, onClick?: (e: React.PointerEvent) => void) => void) | undefined) =>
        (e: React.PointerEvent) => {
            // A grip took this press, or the comment mark's button does.
            if (e.defaultPrevented || (e.target instanceof Element && e.target.closest('button'))) return;
            const edge = contentRef.current;
            const inside = dragSurface?.onInsidePress;
            if (!dragSurface || !edge || inEdgeBand(edge, dragSurface.text, e)) move?.(e);
            else if (e.button === 0 && inside) {
                if (move && selected) move(e, inside);
                else inside(e);
            }
        };

    // ProseMirror never sees a node view's right-click (stopEvent), so the figure asks here.
    const openMenu = (e: React.MouseEvent) => {
        const pos = getPos();
        if (pos !== undefined) onContextMenu(node, pos, e, cardId);
    };

    return (
        <>
            <NodeViewWrapper
                as="span"
                className={cn('figure', className)}
                data-layout={placement.layout}
                data-alignment={placement.alignment}
                // A text box is draggable only from its edge, which ProseMirror's own press makes draggable, as WebKit
                // starts the browser's drag from a draggable box even inside its open editor.
                data-drag-handle={place ? undefined : ''}
                draggable={!place && isEditable && !dragSurface && !cropChrome}
                style={
                    place
                        ? placeStyle(place.top, place.left, place.width)
                        : { cursor: isEditable && !dragSurface && !cropChrome ? 'grab' : undefined }
                }
                onPointerDown={(place && !cropChrome) || dragSurface ? press(place ? startMove : undefined) : undefined}
                onContextMenu={openMenu}
            >
                {/* Shrink-wraps the content so the inset-0 ObjectTransform ring lands exactly on it. It takes no focus:
                    the editor's keymap resizes the selected figure, and a press stays free to start a drag. */}
                <div
                    ref={contentRef}
                    // Above the figures and stories after it, which the cut-off part of a picture being cropped lies over.
                    className={cn(
                        'relative',
                        className,
                        selected && !box && 'eigen-selection-ring',
                        cropChrome && 'z-2',
                    )}
                    onPointerDownCapture={measureScale}
                    onDoubleClick={onDoubleClick}
                    role={selected && isEditable ? 'group' : undefined}
                    aria-label={selected && isEditable ? label : undefined}
                    aria-keyshortcuts={selected && isEditable ? keyShortcuts : undefined}
                >
                    {children}
                    {!chrome && transform}
                    {!chrome && comment}
                </div>
                {caption && <span className="figcaption">{caption}</span>}
            </NodeViewWrapper>
            {chrome && (
                // Why: the grips sit above the front layer's 1, the Docs figure layer of the z-index scale, and the
                // paragraph makes no stacking context, so both stack in the page's.
                <span
                    className="absolute z-2 cursor-move touch-none"
                    data-figure-chrome=""
                    style={{
                        ...placeStyle(place.top, place.left, box.width),
                        aspectRatio: `${box.width} / ${box.height}`,
                    }}
                    onPointerDownCapture={measureScale}
                    onPointerDown={cropChrome ? undefined : press(startMove)}
                    onDoubleClick={onDoubleClick}
                    onContextMenu={openMenu}
                >
                    {transform}
                    {comment}
                </span>
            )}
        </>
    );
}

// Keep aspect ratio, by default on for a picture alone, as on a slide. A choice lasts while its figure stays selected,
// as a node has no id to remember it by.
const ASPECT_LOCKED_BY_DEFAULT: Record<FigureFrameNode, boolean> = { figure: true, chart: false, textBox: false };
// `turn` counts the selections, so it changes when another figure is selected. A null `locked` is the kind's default.
// `cropping` names the picture in crop mode, so the mode ends when a peer or Replace image puts another in its place.
type SelectedFigure = { pos: number | null; turn: number; locked: boolean | null; cropping: string | null };
type SelectedFigureChange = Partial<Pick<SelectedFigure, 'locked' | 'cropping'>>;
const SELECTED_FIGURE_KEYS: Record<FigureFrameNode, PluginKey<SelectedFigure>> = {
    figure: new PluginKey('selectedFigure'),
    chart: new PluginKey('selectedChart'),
    textBox: new PluginKey('selectedTextBox'),
};

export const selectedFigureAt = (state: EditorState, name: FigureFrameNode) =>
    state.selection instanceof NodeSelection && state.selection.node.type.name === name ? state.selection.from : null;

export const isAspectLocked = (state: EditorState, name: FigureFrameNode): boolean =>
    SELECTED_FIGURE_KEYS[name].getState(state)?.locked ?? ASPECT_LOCKED_BY_DEFAULT[name];

// A React key for the selected figure's panel rows, which keeps their state while the same figure stays selected.
export const selectedFigureTurn = (state: EditorState, name: FigureFrameNode): number | undefined =>
    SELECTED_FIGURE_KEYS[name].getState(state)?.turn;

export const setAspectLocked = (editor: Editor, name: FigureFrameNode, locked: boolean) =>
    editor.view.dispatch(editor.state.tr.setMeta(SELECTED_FIGURE_KEYS[name], { locked }));

// The name of a figure's picture in the document, or the address of one from elsewhere.
export const pictureOf = ({ attrs }: PMNode): string | null => attrs.mediaName ?? attrs.src ?? null;

export const isCropping = (state: EditorState): boolean => !!SELECTED_FIGURE_KEYS.figure.getState(state)?.cropping;

export const setCropping = (tr: Transaction, picture: string | null) =>
    tr.setMeta(SELECTED_FIGURE_KEYS.figure, { cropping: picture });

export const croppingIn = (decorations: readonly PMDecoration[]): boolean =>
    decorations.some((d) => d.spec.cropping === true);

// The lock a node view's grips follow, which the selected figure carries as a decoration.
export function aspectLockedIn(decorations: readonly PMDecoration[], name: FigureFrameNode): boolean {
    const lock = decorations.find((d) => 'aspectLocked' in d.spec);
    return lock ? lock.spec.aspectLocked === true : ASPECT_LOCKED_BY_DEFAULT[name];
}

// The state follows its figure through an edit around it. A peer's change replaces the whole doc, which maps every
// position away, while the selection survives it, so the state survives it too.
function selectedFigurePlugin(name: FigureFrameNode): Plugin<SelectedFigure> {
    const key = SELECTED_FIGURE_KEYS[name];
    return new Plugin<SelectedFigure>({
        key,
        state: {
            init: () => ({ pos: null, turn: 0, locked: null, cropping: null }),
            apply(tr, last, _oldState, state) {
                const pos = selectedFigureAt(state, name);
                if (pos === null) return { pos, turn: last.turn, locked: null, cropping: null };
                const same = last.pos !== null && (tr.getMeta(ySyncPluginKey) || tr.mapping.map(last.pos) === pos);
                const change: SelectedFigureChange = tr.getMeta(key) ?? {};
                const { locked = null, cropping = null } = { ...(same && last), ...change };
                const node = state.doc.nodeAt(pos);
                return {
                    pos,
                    turn: same ? last.turn : last.turn + 1,
                    locked,
                    cropping: node && pictureOf(node) === cropping ? cropping : null,
                };
            },
        },
        props: {
            decorations(state) {
                const at = selectedFigureAt(state, name);
                if (at === null) return null;
                const spec = { aspectLocked: isAspectLocked(state, name), cropping: !!key.getState(state)?.cropping };
                return DecorationSet.create(state.doc, [Decoration.node(at, at + 1, {}, spec)]);
            },
        },
    });
}

// A click beside a block figure's content, a drag out of its paragraph and the selected figure, for the figure node
// named `name`.
export function figureFramePlugins(name: FigureFrameNode): Plugin[] {
    return [
        selectedFigurePlugin(name),
        new Plugin({
            key: new PluginKey('figureClickBeside'),
            props: {
                // A block figure's box is the column's width, so a click in the empty space beside the content lands
                // on the box: it puts the caret on that side, where ProseMirror would select the node.
                handleClickOn(view, _pos, node, nodePos, event, direct) {
                    const box = view.nodeDOM(nodePos)?.firstChild;
                    if (
                        !direct ||
                        node.type.name !== name ||
                        isPositioned(node.attrs.layout) ||
                        event.target !== box ||
                        !(box instanceof Element)
                    )
                        return false;
                    const content = box.firstElementChild?.getBoundingClientRect();
                    if (!content) return false;
                    const at = event.clientX < content.left + content.width / 2 ? nodePos : nodePos + node.nodeSize;
                    view.focus();
                    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
                    return true;
                },
            },
        }),
        dragOutOfParagraph(name),
    ];
}

// An inline atom named `name`, such as a figure or an equation, dragged out of a paragraph of its own takes the
// paragraph with it, where the paragraph's parent can do without it. ProseMirror's drop moves the selected node.
export function dragOutOfParagraph(name: string): Plugin {
    return new Plugin({
        key: new PluginKey(`${name}DragOut`),
        appendTransaction(transactions, oldState, newState) {
            const dragged = oldState.selection;
            if (
                !transactions.some((tr) => tr.getMeta('uiEvent') === 'drop') ||
                !(dragged instanceof NodeSelection) ||
                dragged.node.type.name !== name
            )
                return null;
            const mapping = new Mapping();
            for (const tr of transactions) mapping.appendMapping(tr.mapping);
            const $start = newState.doc.resolve(mapping.map(dragged.$from.before(), 1));
            const paragraph = $start.nodeAfter;
            if (
                !paragraph?.isTextblock ||
                paragraph.content.size > 0 ||
                !$start.parent.canReplace($start.index(), $start.index() + 1)
            )
                return null;
            return newState.tr.delete($start.pos, $start.pos + paragraph.nodeSize);
        },
    });
}
