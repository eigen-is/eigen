// Crop mode on a Docs picture: how it starts and ends, its keys, and what is drawn over the picture meanwhile. The
// selected figure's plugin state says which picture is cropped, so the mode ends with the selection. The page holds
// still during a drag: the overlay lies over the figure's own box, and each drop is one write, after which the text flows
// again. The keys are the editor's, so whatever starts or changes a crop gives it the focus.

import type { Editor } from '@tiptap/core';
import { Extension } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import type { NodeViewProps } from '@tiptap/react';
import type { FigureAttrs } from '@workspace/lib/docs/eigendoc';
import { MAX_PAPER_PX, readFigureAttrs } from '@workspace/lib/docs/eigendoc';
import type { Box, CropChange, CropDraft } from '@workspace/lib/vector';
import {
    ARROW_KEYS,
    applyCropChange,
    clamp,
    isReshaped,
    NO_CROP,
    NUDGE_STEP,
    NUDGE_STEP_LARGE,
    parseCrop,
    serializeCrop,
} from '@workspace/lib/vector';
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

// Whether Reset image has something to do for the figure at `pos`: a crop, or a stored height that stretches its picture.
export function canReset(editor: Editor, pos: number): boolean {
    const { width, height, crop } = readFigureAttrs(editor.state.doc.nodeAt(pos)?.attrs ?? {});
    if (crop) return true;
    const { naturalWidth = 0, naturalHeight = 0 } = figureImage(editor.view, pos) ?? {};
    if (!width || !height || !naturalWidth || !naturalHeight) return false;
    return isReshaped({ width, height }, { width: naturalWidth, height: naturalHeight });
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

// The frame and its crop go in one write, as each is wrong without the other.
function writeFrame(editor: Editor, pos: number, start: Box, { frame, crop }: CropDraft) {
    if (frame.width === start.width && frame.height === start.height) return;
    const figure = readFigureAttrs(editor.state.doc.nodeAt(pos)?.attrs ?? {});
    editor.commands.resizeFigure(pos, {
        width: frame.width,
        height: frame.height,
        crop: serializeCrop(crop) || null,
        ...shiftedOffsets(figure, { dx: frame.x - start.x, dy: frame.y - start.y }),
    });
}

// Moves or zooms the picture as stored now under its frame, so a peer's resize done meanwhile stays.
function movePicture(editor: Editor, pos: number, change: Extract<CropChange, { kind: 'photo' }>) {
    const figure = readFigureAttrs(editor.state.doc.nodeAt(pos)?.attrs ?? {});
    const { width } = figure;
    const ratio = pictureRatio(editor.view, pos);
    const height = figure.height ?? (width && ratio ? width / ratio : null);
    if (!width || !height) return;
    const start = cropStart(figure, { width, height });
    const crop = serializeCrop(applyCropChange(start, change, flipsOf(figure)).crop);
    if (crop === serializeCrop(start.crop)) return;
    editor.commands.resizeFigure(pos, { crop: crop || null, ...(!figure.height && { height: start.frame.height }) });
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
            movePicture(editor, pos, { kind: 'photo', dx, dy });
            return true;
        };
        const arrows = ARROW_KEYS.flatMap(([key, x, y]) => [
            [key, nudge(x * NUDGE_STEP, y * NUDGE_STEP)],
            [`Shift-${key}`, nudge(x * NUDGE_STEP_LARGE, y * NUDGE_STEP_LARGE)],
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
                    if (pos === undefined) return;
                    if (change.kind === 'photo') movePicture(editor, pos, change);
                    else writeFrame(editor, pos, start.frame, applied(change, start));
                }}
                onGestureEnd={() => {
                    limits.current = null;
                    setPreview(null);
                }}
            />
        </div>
    );
}
