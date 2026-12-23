// Crop mode on a Docs picture: how it starts and ends, its keys, and what is drawn over the picture meanwhile. The
// selected figure's plugin state says which picture is cropped, so the mode ends with the selection. The page holds
// still during a drag: the overlay lies over the figure's own box, and each drop writes the frame and the crop at once,
// after which the text flows again. ProseMirror keeps the focus and the keys all the while.

import type { Editor } from '@tiptap/core';
import { Extension } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import type { NodeViewProps } from '@tiptap/react';
import type { FigureAttrs } from '@workspace/lib/docs/eigendoc';
import { MAX_PAPER_PX, readFigureAttrs } from '@workspace/lib/docs/eigendoc';
import type { Box, CropChange, CropDraft } from '@workspace/lib/vector';
import { applyCropChange, clamp, NO_CROP, parseCrop, serializeCrop } from '@workspace/lib/vector';
import { CropOverlay } from '@workspace/ui/components/transform/crop-overlay';
import type { ObjectTransformProps } from '@workspace/ui/components/transform/object-transform';
import { useRef, useState } from 'react';
import type { FigureSize } from './figure-frame';
import {
    figureSize,
    isCropping,
    keptOnPaper,
    pictureOf,
    selectedFigureAt,
    setCropping,
    shiftedOffsets,
} from './figure-frame';
import { FramedPicture } from './framed-picture';
import type { PaperRoom } from './positioned-figure';
import { roomOnPaper } from './positioned-figure';

// How far an arrow key moves the picture under its frame (px), and with Shift, as on a canvas.
const NUDGE = 1;
const BIG_NUDGE = 10;
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as const;

function figureImage(view: EditorView, pos: number): HTMLImageElement | null {
    const dom = view.nodeDOM(pos);
    return dom instanceof Element ? dom.querySelector('img') : null;
}

// The whole picture's own ratio, not its crop's, off its <img>: its natural size, or as drawn for an SVG that has none.
// None before it draws. A stored height stretches such an SVG as drawn, so ask only of a figure without one.
export function pictureRatio(view: EditorView, pos: number): number | null {
    const img = figureImage(view, pos);
    if (!img) return null;
    if (img.naturalWidth > 0 && img.naturalHeight > 0) return img.naturalWidth / img.naturalHeight;
    return img.clientWidth > 0 && img.clientHeight > 0 ? img.clientWidth / img.clientHeight : null;
}

// Whether the figure at `pos` can be cropped: its picture has loaded and has a width to cut from.
export function canCrop(editor: Editor, pos: number): boolean {
    const node = editor.state.doc.nodeAt(pos);
    if (node?.type.name !== 'figure' || !editor.isEditable || !editor.storage.figure.crop) return false;
    return !!readFigureAttrs(node.attrs).width && (figureImage(editor.view, pos)?.naturalWidth ?? 0) > 0;
}

export function startCropping(editor: Editor, pos: number): boolean {
    const { doc, tr } = editor.state;
    const node = doc.nodeAt(pos);
    if (!node || !canCrop(editor, pos)) return false;
    editor.view.dispatch(setCropping(tr.setSelection(NodeSelection.create(doc, pos)), pictureOf(node)));
    // The mode's keys are the editor's, and a panel's button took the focus.
    editor.view.focus();
    return true;
}

export function endCropping(editor: Editor): boolean {
    if (!isCropping(editor.state)) return false;
    editor.view.dispatch(setCropping(editor.state.tr, null));
    return true;
}

const flipsOf = ({ flipH, flipV }: FigureAttrs) => ({ flipH: !!flipH, flipV: !!flipV });

// The frame and the crop a figure drawn at `size` is cropped from. A figure stores no side past the largest paper, so a
// taller picture starts cut there.
function cropStart(figure: FigureAttrs, { width, height }: FigureSize): CropDraft {
    const frame = { x: 0, y: 0, width, height, angle: 0 };
    const next = { ...frame, height: Math.min(height, MAX_PAPER_PX) };
    return applyCropChange(
        { frame, crop: parseCrop(figure.crop) ?? NO_CROP },
        { kind: 'frame', next },
        flipsOf(figure),
    );
}

// Writes only what changed since `start`, so a drag of the picture keeps a peer's resize done meanwhile, and one that
// changes nothing is no undo step. A crop on a figure that stores no height gets its frame's.
function writeCrop(editor: Editor, pos: number, start: CropDraft, { frame, crop }: CropDraft) {
    const figure = readFigureAttrs(editor.state.doc.nodeAt(pos)?.attrs ?? {});
    const cropped = serializeCrop(crop) !== serializeCrop(start.crop);
    const wider = frame.width !== start.frame.width;
    const taller = frame.height !== start.frame.height;
    if (!cropped && !wider && !taller) return;
    editor.commands.resizeFigure(pos, {
        ...(cropped && { crop: serializeCrop(crop) || null }),
        ...(wider && { width: frame.width }),
        ...((taller || !figure.height) && { height: frame.height }),
        ...shiftedOffsets(figure, { dx: frame.x - start.frame.x, dy: frame.y - start.frame.y }),
    });
}

function nudgePicture(editor: Editor, pos: number, dx: number, dy: number) {
    const figure = readFigureAttrs(editor.state.doc.nodeAt(pos)?.attrs ?? {});
    const { width } = figure;
    const ratio = pictureRatio(editor.view, pos);
    const height = figure.height ?? (width && ratio ? width / ratio : null);
    if (!width || !height) return;
    const start = cropStart(figure, { width, height });
    writeCrop(editor, pos, start, applyCropChange(start, { kind: 'photo', dx, dy }, flipsOf(figure)));
}

export const CropKeys = Extension.create({
    name: 'cropKeys',

    // Ahead of PositionedFigures, whose arrows and Escape leave the figure, and of the Escape that leaves a band or a note.
    priority: 1001,

    addKeyboardShortcuts() {
        const { editor } = this;
        const nudge = (dx: number, dy: number) => () => {
            const pos = selectedFigureAt(editor.state, 'figure');
            if (pos === null || !isCropping(editor.state)) return false;
            nudgePicture(editor, pos, dx, dy);
            return true;
        };
        const arrows = Object.entries(ARROWS).flatMap(([key, [x, y]]) => [
            [key, nudge(x * NUDGE, y * NUDGE)],
            [`Shift-${key}`, nudge(x * BIG_NUDGE, y * BIG_NUDGE)],
        ]);
        return {
            ...Object.fromEntries(arrows),
            Escape: () => endCropping(editor),
            Enter: () => {
                const pos = selectedFigureAt(editor.state, 'figure');
                return endCropping(editor) || (pos !== null && startCropping(editor, pos));
            },
        };
    },
});

// A dragged frame within the page: no wider than `maxWidth`, unless it was already. What it loses comes off the edges
// that moved, so an edge the drag left alone stays put.
function fitCropFrame(next: Box, start: Box, maxWidth: number): Box {
    const width = clamp(next.width, 1, Math.max(Math.min(maxWidth, MAX_PAPER_PX), start.width));
    const height = clamp(next.height, 1, MAX_PAPER_PX);
    const west = (start.x - next.x) / (next.width - start.width || 1);
    const north = (start.y - next.y) / (next.height - start.height || 1);
    return {
        ...next,
        x: next.x + (next.width - width) * west,
        y: next.y + (next.height - height) * north,
        width,
        height,
    };
}

type FigureCropProps = Pick<NodeViewProps, 'editor' | 'getPos'> & {
    figure: FigureAttrs;
    src: string;
    // The figure's box on the page, which this fills and which stays as it is until the drop.
    size: FigureSize;
    getMaxWidth: () => number;
    screenDeltaToScene: ObjectTransformProps['screenDeltaToScene'];
};

export function FigureCrop({ editor, getPos, figure, src, size, getMaxWidth, screenDeltaToScene }: FigureCropProps) {
    const [preview, setPreview] = useState<CropDraft | null>(null);
    // Measured once per drag: a forced layout per move costs too much.
    const limits = useRef<{ maxWidth: number; room: PaperRoom | null } | null>(null);
    const draft = preview ?? cropStart(figure, size);
    const flips = flipsOf(figure);

    const applied = (change: CropChange, start: CropDraft): CropDraft => {
        if (change.kind === 'photo') return applyCropChange(start, change, flips);
        const pos = getPos();
        limits.current ??= {
            maxWidth: getMaxWidth(),
            room: pos === undefined ? null : roomOnPaper(editor, pos, start.frame.width),
        };
        const { maxWidth, room } = limits.current;
        const next = fitCropFrame(keptOnPaper(change.next, start.frame, room), start.frame, maxWidth);
        return applyCropChange(start, { kind: 'frame', next }, flips);
    };

    const boxToStyle = ({ x, y, width, height }: Box) => ({
        left: `${(x / size.width) * 100}%`,
        top: `${(y / size.height) * 100}%`,
        width: `${(width / size.width) * 100}%`,
        height: `${(height / size.height) * 100}%`,
    });

    return (
        // A handled press reaches no editor, which takes its focus here.
        <div className="print:hidden" onPointerDownCapture={() => editor.view.focus()}>
            <div className="absolute" style={boxToStyle(draft.frame)}>
                <FramedPicture
                    src={src}
                    alt=""
                    figure={{ ...figure, crop: serializeCrop(draft.crop) }}
                    width={draft.frame.width}
                    height={draft.frame.height}
                />
            </div>
            <CropOverlay
                {...draft}
                {...flips}
                src={src}
                boxToStyle={boxToStyle}
                screenDeltaToScene={screenDeltaToScene}
                formatSize={figureSize}
                onTransform={(change, start) => setPreview(applied(change, start))}
                onCommit={(change, start) => {
                    const pos = getPos();
                    if (pos !== undefined) writeCrop(editor, pos, start, applied(change, start));
                }}
                onGestureEnd={() => {
                    limits.current = null;
                    setPreview(null);
                }}
            />
        </div>
    );
}
