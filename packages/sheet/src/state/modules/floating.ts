// Which image or chart the grid has selected, if any, and whether that image is being cropped. A press on a floating
// object selects it, and a press on a cell, a header or a sheet tab lets it go, so a copy or a delete then acts on the
// cells again. Crop mode is part of the selection, so whatever ends the selection ends it too. What a drag in crop mode
// makes of the image is worked out here, for the preview and the writer alike.

import type { SheetFloatingKind } from '@workspace/lib/sheets';
import { sheetFloatingBox } from '@workspace/lib/sheets';
import type { ChartRecord, ImageRecord } from '@workspace/lib/sheets/ops';
import type { CropChange, CropDraft } from '@workspace/lib/vector';
import { applyCropChange, NO_CROP, parseCrop } from '@workspace/lib/vector';
import type { Context } from '../context';

export type FloatingRef = { kind: SheetFloatingKind; id: string };
export type ActiveObject = FloatingRef & { cropping?: boolean };

// A press on the object already selected, such as a right-click on an image being cropped, changes nothing.
export function selectFloatingObject(ctx: Context, { kind, id }: FloatingRef) {
    if (ctx.activeObject?.kind !== kind || ctx.activeObject.id !== id) ctx.activeObject = { kind, id };
}

export function deselectFloatingObject(ctx: Context) {
    ctx.activeObject = undefined;
}

// The image or chart the person selected on the current sheet, for the app's panels and the copy. A record keeps its
// reference while it is unchanged.
export function activeFloating(ctx: Pick<Context, 'activeObject' | 'book' | 'currentSheetId'>): {
    image?: Readonly<ImageRecord>;
    chart?: Readonly<ChartRecord>;
} {
    const { activeObject } = ctx;
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    return {
        image: activeObject?.kind === 'image' ? sheet?.records('image').get(activeObject.id) : undefined,
        chart: activeObject?.kind === 'chart' ? sheet?.records('chart').get(activeObject.id) : undefined,
    };
}

// Gives the keys back to the selected object after a button outside the grid took the focus.
export function refocusFloatingObject(ctx: Context) {
    if (ctx.activeObject) ctx.activeObject = { ...ctx.activeObject };
}

// Starts or ends the crop of the selected image.
export function toggleCropping(ctx: Context) {
    if (ctx.activeObject) ctx.activeObject = { ...ctx.activeObject, cropping: !ctx.activeObject.cropping };
}

export function imageCropDraft(image: Readonly<ImageRecord>): CropDraft {
    return { frame: sheetFloatingBox(image), crop: parseCrop(image.crop) ?? NO_CROP };
}

// A frame past the sheet's edge moves back onto it as a resized one does, and the crop is worked out before that, so the
// picture moves along and no other side is cut. A side too long is shortened first, or the picture would be squashed.
export function changedCrop(image: Readonly<ImageRecord>, start: CropDraft, change: CropChange): CropDraft {
    const { frame, crop } = applyCropChange(start, withinSides(change), {
        flipH: image.flipH === 1,
        flipV: image.flipV === 1,
    });
    return { frame: sheetFloatingBox(frame), crop };
}

function withinSides(change: CropChange): CropChange {
    if (change.kind === 'photo') return change;
    const { width, height } = sheetFloatingBox(change.next);
    return { kind: 'frame', next: { ...change.next, width, height } };
}
