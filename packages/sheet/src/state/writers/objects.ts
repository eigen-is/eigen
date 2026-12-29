// The writers of a sheet's floating images and charts and of its comment anchors, each one batch of `record` ops, such
// as an insert, a move from the grips, a crop, a restack, a chart's spec or a card put on a cell. A new object takes a
// new id and an index above every image and chart, and lands at the selected cell, an image at the one selected when the
// person dropped or picked it. The door writes records ahead, so the edit shows, and a new object can be selected, before
// the worker answers.

import {
    CHART_DEFAULT_SIZE,
    CHART_MAX_SIDE,
    chartSpecTexts,
    chartSpecWrites,
    holdsUnknownChartData,
    newChartSpecParts,
    readChartSpec,
} from '@workspace/lib/charts';
import { floatingOf, sheetFloatingBox } from '@workspace/lib/sheets';
import type { ChartRecord, FieldsOf, ImageRecord, RecordOp } from '@workspace/lib/sheets/ops';
import type { CellRangeRef, ChartLook, ChartSpecChange } from '@workspace/lib/types/chart';
import type { EigenClipboardChartItem, EigenClipboardImageItem } from '@workspace/lib/types/clipboard';
import type { Box, CropChange, CropDraft, FlipAxis, ImageSize, ZOp } from '@workspace/lib/vector';
import {
    cropWrites,
    DUPLICATE_OFFSET,
    flipImage,
    generateNKeysBetween,
    isReshaped,
    randomSeed,
    uncroppedFrame,
    zOrderKeys,
} from '@workspace/lib/vector';
import { isEqual, pickBy } from 'es-toolkit';
import type { Sheet } from '../../engine/book/handle';
import {
    CHART_RANGE_REFUSALS,
    chartRangeChange,
    currentRegion,
    setUpChartRange,
    suggestChartSpec,
} from '../../engine/chart-range';
import type { Context } from '../context';
import type { FloatingRef } from '../modules/floating';
import { changedCrop, imageCropDraft } from '../modules/floating';
import { lineEdges } from '../modules/location';
import { activeCell } from '../modules/selection';
import { LOADING } from '../notices';
import type { Apply } from '../session';
import type { GlobalCache } from '../types';
import { clipToUsedExtent } from '../utils';

const BOX_FIELDS = ['x', 'y', 'width', 'height', 'angle'] as const;

// An image in the document's media folder, or on its way there, at the size it goes in at.
export type ImageInsert = Pick<
    EigenClipboardImageItem,
    'mediaName' | 'width' | 'height' | 'angle' | 'crop' | 'flipH' | 'flipV'
>;

// Where an image goes in: a sheet and a corner in its pixels.
export type ImagePlace = { sheetId: string; x: number; y: number };

// The selected cell. The host asks at the drop or the pick, and the person may go elsewhere while it reads the image.
export function imagePlace(ctx: Context): ImagePlace {
    return { sheetId: ctx.currentSheetId, ...cellOrigin(ctx) };
}

// Images land in one batch, each scaled down whole to the largest side an object may have. It answers whether they
// landed, so the host uploads none that did not.
export function insertImages(
    ctx: Context,
    apply: Apply,
    images: readonly ImageInsert[],
    { sheetId, x, y }: ImagePlace,
): boolean {
    // The door refuses the insert without a word.
    if (ctx.loading) ctx.warning = LOADING;
    const sheet = ctx.book.sheet(sheetId);
    if (!sheet || images.length === 0) return false;
    const keys = keysAbove(sheet, images.length);
    return apply(
        images.map(({ mediaName, width, height, angle = 0, crop, flipH, flipV }, at) => {
            const scale = Math.min(1, CHART_MAX_SIDE / width, CHART_MAX_SIDE / height);
            const box = sheetFloatingBox({ x, y, width: width * scale, height: height * scale, angle });
            const set: ImageRecord = {
                index: keys[at],
                mediaName,
                ...box,
                ...(crop && { crop }),
                ...(flipH && { flipH: 1 }),
                ...(flipV && { flipV: 1 }),
            };
            return { kind: 'record', sheet: sheet.id, type: 'image', id: crypto.randomUUID(), set, whole: 1 } as const;
        }),
    );
}

export function updateFloatingBox(ctx: Context, apply: Apply, ref: FloatingRef, fields: Partial<Box>): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const object = sheet && floatingRecord(sheet, ref);
    if (!sheet || !object) return;
    const set = boxWrites(object, fields);
    if (Object.keys(set).length > 0) apply([floatingOp(sheet.id, ref, set)]);
}

export function flipFloatingImage(ctx: Context, apply: Apply, id: string, axis: FlipAxis): void {
    writeImage(ctx, apply, id, (image) => {
        const { angle } = sheetFloatingBox(image);
        const flipped = flipImage({ angle, flipH: image.flipH === 1, flipV: image.flipV === 1 }, axis);
        return {
            ...(flipped.flipH !== undefined && { flipH: flipped.flipH ? 1 : null }),
            ...(flipped.flipV !== undefined && { flipV: flipped.flipV ? 1 : null }),
            ...boxWrites(image, { angle: flipped.angle }),
        };
    });
}

// `picture` is the image's own size, which no record holds. One too tall for its width at the largest side an object
// may have gets narrower, never squashed.
export function resetFloatingImage(ctx: Context, apply: Apply, id: string, picture: ImageSize): void {
    writeImage(ctx, apply, id, (image) => {
        const frame = sheetFloatingBox(image);
        if (!isReshaped({ ...frame, crop: image.crop }, picture)) return {};
        const width = Math.min(frame.width, (CHART_MAX_SIDE * picture.width) / picture.height);
        return {
            ...(image.crop && { crop: null }),
            ...boxWrites(image, { width, ...uncroppedFrame({ ...frame, width }, picture) }),
        };
    });
}

// A drop or a nudge of crop mode. A handle counts from `start`, the image as the drag began, and a move of the picture
// from the image as it is now, so a peer's resize during the drag stays.
export function cropFloatingImage(ctx: Context, apply: Apply, id: string, change: CropChange, start?: CropDraft): void {
    writeImage(ctx, apply, id, (image) => {
        const from = (change.kind === 'frame' && start) || imageCropDraft(image);
        const writes = cropWrites(change, from, changedCrop(image, from, change));
        return writes ? { ...writes, crop: writes.crop || null } : {};
    });
}

// One z-order move over images and charts together, writing the moved object's index and any tied key it repairs.
export function reorderFloatingObject(ctx: Context, apply: Apply, ref: FloatingRef, op: ZOp): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || !floatingRecord(sheet, ref)) return;
    const items = floatingOf(sheet.records('image'), sheet.records('chart'));
    const writes = zOrderKeys(
        items.map(({ id, object }) => ({ id, index: object.index })),
        [ref.id],
        op,
    );
    const ops = writes.flatMap(({ id, index }) => {
        const item = items.find((other) => other.id === id);
        return item ? [floatingOp(sheet.id, item, { index })] : [];
    });
    if (ops.length > 0) apply(ops);
}

// A copy one step down and right of the original, above every object, selected, as Vector's Duplicate.
export function duplicateFloatingObject(ctx: Context, apply: Apply, ref: FloatingRef): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const object = sheet && floatingRecord(sheet, ref);
    if (!sheet || !object) return;
    const id = crypto.randomUUID();
    const [index] = keysAbove(sheet, 1);
    const box = sheetFloatingBox({ ...object, x: object.x + DUPLICATE_OFFSET, y: object.y + DUPLICATE_OFFSET });
    const image = ref.kind === 'image' && sheet.records('image').get(ref.id);
    const chart = ref.kind === 'chart' && sheet.records('chart').get(ref.id);
    const op: RecordOp | undefined = image
        ? { kind: 'record', sheet: sheet.id, type: 'image', id, set: { ...image, index, ...box }, whole: 1 }
        : chart
          ? { kind: 'record', sheet: sheet.id, type: 'chart', id, set: { ...chart, index, ...box }, whole: 1 }
          : undefined;
    if (op && apply([op])) ctx.activeObject = { kind: ref.kind, id };
}

export function deleteFloatingObject(ctx: Context, apply: Apply, ref: FloatingRef): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || !floatingRecord(sheet, ref)) return;
    if (apply([floatingOp(sheet.id, ref)]) && ctx.activeObject?.kind === ref.kind && ctx.activeObject.id === ref.id) {
        ctx.activeObject = undefined;
    }
}

// Every image of one file, on every sheet, for a file that never got to the media folder.
export function deleteImages(ctx: Context, apply: Apply, mediaName: string): void {
    const ops = ctx.book
        .sheets()
        .flatMap((sheet) =>
            [...sheet.records('image')]
                .filter(([, image]) => image.mediaName === mediaName)
                .map(([id]) => floatingOp(sheet.id, { kind: 'image', id })),
        );
    if (ops.length > 0) apply(ops);
}

// Insert → Chart: a flat column chart of the selection or the table around a cell, placed below it at Google's size
// and selected, with a seed of its own. A selection that holds no chart inserts nothing and says why.
export function insertChart(ctx: Context, apply: Apply): void {
    const selection = ctx.selections?.at(-1);
    if (!selection) return;
    const { row, column } = clipToUsedExtent(ctx, selection);
    const ref = currentRegion(
        { sheetId: ctx.currentSheetId, row: [row[0], row[1]], column: [column[0], column[1]] },
        ctx.book,
    );
    const spec = suggestChartSpec(ref, ctx.book);
    if (typeof spec === 'string') {
        ctx.warning = CHART_RANGE_REFUSALS[spec];
        return;
    }
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return;
    const id = crypto.randomUUID();
    const [index] = keysAbove(sheet, 1);
    const [x] = lineEdges(ref.column[0], ctx.visibledatacolumn);
    const box = sheetFloatingBox({ x, y: ctx.visibledatarow[ref.row[1]], ...CHART_DEFAULT_SIZE });
    const set: ChartRecord = { index, ...box, ...newChartSpecParts(spec), seed: randomSeed() };
    if (apply([{ kind: 'record', sheet: sheet.id, type: 'chart', id, set, whole: 1 }])) {
        ctx.activeObject = { kind: 'chart', id };
    }
}

// Pasted charts land on the selected cell at their copied size, their parts and look stored as they came, the last
// selected. A paste of this workbook's own copy keeps the ranges the chart was copied with.
export function pasteCharts(
    ctx: Context,
    apply: Apply,
    items: readonly EigenClipboardChartItem[],
    copied?: GlobalCache['copiedChart'],
): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || items.length === 0) return;
    const origin = cellOrigin(ctx);
    const keys = keysAbove(sheet, items.length);
    const ops = items.map(({ parts, width, height, look }, at) => {
        const own = copied && isEqual(copied.inline, parts);
        const texts = (own && chartSpecTexts(copied.chart)) || parts;
        const set: ChartRecord = {
            index: keys[at],
            ...sheetFloatingBox({ ...origin, width, height }),
            ...newChartSpecParts(texts),
            ...look,
        };
        return { kind: 'record', sheet: sheet.id, type: 'chart', id: crypto.randomUUID(), set, whole: 1 } as const;
    });
    const last = ops.at(-1);
    if (last && apply(ops)) ctx.activeObject = { kind: 'chart', id: last.id };
}

// Applied onto the chart as stored, so a key this build doesn't know survives, and so does a peer's edit of a part the
// change doesn't touch. Each part it changes is one field.
export function setChartSpec(ctx: Context, apply: Apply, id: string, change: ChartSpecChange): void {
    const chart = ctx.book.sheet(ctx.currentSheetId)?.records('chart').get(id);
    if (!chart) return;
    const set = chartSpecWrites(readChartSpec(chart).stored, change);
    if (Object.keys(set).length > 0) apply([{ kind: 'record', sheet: ctx.currentSheetId, type: 'chart', id, set }]);
}

// Only the fields given that change, so a peer's edit of another field merges.
export function setChartLook(ctx: Context, apply: Apply, id: string, look: Partial<ChartLook>): void {
    const chart = ctx.book.sheet(ctx.currentSheetId)?.records('chart').get(id);
    if (!chart) return;
    const set = pickBy(look, (value, key) => value !== chart[key]);
    if (Object.keys(set).length > 0) apply([{ kind: 'record', sheet: ctx.currentSheetId, type: 'chart', id, set }]);
}

// A typed data range is set up the way Insert sets up a selection, each series keeping its id and style. Data holding
// a key this build doesn't know is left as it is, as Setup and Edit data leave it.
export function setChartDataRange(ctx: Context, apply: Apply, id: string, ref: CellRangeRef): void {
    const chart = ctx.book.sheet(ctx.currentSheetId)?.records('chart').get(id);
    if (!chart) return;
    const { stored, spec } = readChartSpec(chart);
    if (!spec || holdsUnknownChartData(stored, spec)) return;
    const setup = setUpChartRange(ref, ctx.book, spec.data);
    if (typeof setup !== 'string') setChartSpec(ctx, apply, id, chartRangeChange(setup.data));
}

// A comment card on a cell of the current sheet, its record under the card's id. It answers whether the card landed,
// so the host keeps what was typed when it did not.
export function anchorComment(ctx: Context, apply: Apply, row: number, column: number, cardId: string): boolean {
    return apply([
        { kind: 'record', sheet: ctx.currentSheetId, type: 'comment', id: cardId, set: { row, column }, whole: 1 },
    ]);
}

// A card is on one cell of one sheet, whichever tab is open.
export function unanchorComment(ctx: Context, apply: Apply, cardId: string): void {
    const sheet = ctx.book.sheets().find((each) => each.records('comment').has(cardId));
    if (sheet) apply([{ kind: 'record', sheet: sheet.id, type: 'comment', id: cardId }]);
}

function floatingRecord(sheet: Sheet, { kind, id }: FloatingRef) {
    return kind === 'image' ? sheet.records('image').get(id) : sheet.records('chart').get(id);
}

// The fields given that change the box as every painter draws it, each clamped as the whole box is.
function boxWrites(object: Readonly<ImageRecord | ChartRecord>, fields: Partial<Box>): Partial<Box> {
    const before = sheetFloatingBox(object);
    const after = sheetFloatingBox({ ...object, ...fields });
    const set: Partial<Box> = {};
    for (const field of BOX_FIELDS) {
        if (field in fields && after[field] !== before[field]) set[field] = after[field];
    }
    return set;
}

// One batch of the fields `writes` answers for an image of the current sheet, and none when it answers none.
function writeImage(
    ctx: Context,
    apply: Apply,
    id: string,
    writes: (image: Readonly<ImageRecord>) => FieldsOf<ImageRecord>,
): void {
    const image = ctx.book.sheet(ctx.currentSheetId)?.records('image').get(id);
    if (!image) return;
    const set = writes(image);
    if (Object.keys(set).length > 0) apply([{ kind: 'record', sheet: ctx.currentSheetId, type: 'image', id, set }]);
}

// A change of an image's or chart's fields, or its delete with none.
function floatingOp(sheet: string, { kind, id }: FloatingRef, set?: Partial<Box> & { index?: string }): RecordOp {
    return kind === 'image'
        ? { kind: 'record', sheet, type: 'image', id, ...(set && { set }) }
        : { kind: 'record', sheet, type: 'chart', id, ...(set && { set }) };
}

// Keys above every image and chart, in order. Two that share the top key take keys above both.
function keysAbove(sheet: Sheet, count: number): string[] {
    const top = floatingOf(sheet.records('image'), sheet.records('chart')).at(-1)?.object.index ?? null;
    return generateNKeysBetween(top, null, count);
}

// Where an inserted or pasted object lands: the top-left of the selected cell, or of its merge.
function cellOrigin(ctx: Context): { x: number; y: number } {
    const { row, column } = activeCell(ctx) ?? { row: 0, column: 0 };
    const [x] = lineEdges(column, ctx.visibledatacolumn);
    const [y] = lineEdges(row, ctx.visibledatarow);
    return { x, y };
}
