import { describe, expect, test } from 'bun:test';
import { toA1 } from '@workspace/formula/text';
import {
    CHART_MAX_SIDE,
    chartSpecTexts,
    FLAT_CHART_LOOK,
    newChartSpecParts,
    readChartSpec,
    sampleChartSpec,
} from '@workspace/lib/charts';
import type { ChartRecord, FieldsOf, ImageRecord, Op, RecordOp } from '@workspace/lib/sheets/ops';
import { readEntry } from '@workspace/lib/sheets/yjs-state';
import type { CellRangeRef, ChartSpec } from '@workspace/lib/types/chart';
import type { EigenClipboardChartItem } from '@workspace/lib/types/clipboard';
import type { CropChange, FlipAxis } from '@workspace/lib/vector';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { applyOps } from '../../../engine/book/apply-ops';
import type { Workbook } from '../../../engine/book/workbook';
import { CHART_RANGE_REFUSALS } from '../../../engine/chart-range';
import type { Context } from '../../../state/context';
import {
    anchorComment,
    cropFloatingImage,
    deleteFloatingObject,
    deleteImages,
    duplicateFloatingObject,
    flipFloatingImage,
    imagePlace,
    insertChart,
    insertImages,
    pasteCharts,
    reorderFloatingObject,
    resetFloatingImage,
    setChartDataRange,
    setChartLook,
    setChartSpec,
    unanchorComment,
    updateFloatingBox,
} from '../../../state/writers/objects';
import type { SheetSpec } from '../../book';
import { reader, workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';

installHappyDom();

// A grid over a workbook, the door of a test: each batch is kept, read as the wire reads it and landed, and the ops
// that undo it are kept beside it. `undo` lands the last of them.
function grid(params: Partial<Context>, ...specs: SheetSpec[]) {
    const book: Workbook = workbookOf(...specs);
    const ctx: Context = bookContext(book, { allowEdit: true, ...params });
    const batches: Op[][] = [];
    const inverses: Op[][] = [];
    // A read-only grid's door takes nothing, as the Session's does.
    const apply = (ops: Op[]) => {
        if (!ctx.allowEdit) return false;
        const batch = readEntry(JSON.stringify({ g: book.g, now: 45_000, seed: 1, ops }));
        if (!batch) throw new Error(`no batch on the wire: ${JSON.stringify(ops)}`);
        batches.push(ops);
        inverses.push(applyOps(book, batch.ops));
        return true;
    };
    const sheet = (id = 's1') => {
        const found = reader(book).sheet(id);
        if (!found) throw new Error(`no sheet ${id}`);
        return found;
    };
    const undo = () => applyOps(book, inverses.pop() ?? []);
    return { ctx, apply, batches, sheet, undo };
}

const image: ImageRecord = { index: 'a0', mediaName: 'cat.png', x: 20, y: 30, width: 200, height: 100 };
const inlineSpec = (): ChartSpec => ({
    ...sampleChartSpec('column'),
    data: { source: 'inline', categories: ['A', 'B'], series: [{ id: 's-1', name: 'S', values: [1, 2] }] },
});
const chart: ChartRecord = { index: 'a1', x: 400, y: 30, width: 300, height: 200, ...newChartSpecParts(inlineSpec()) };
const objects: SheetSpec = { id: 's1', records: { image: { i1: image }, chart: { c1: chart } } };

// One cell selected, the focus on it.
const at = (row: number, column: number): Partial<Context> => ({
    selections: [{ row: [row, row], column: [column, column], row_focus: row, column_focus: column }],
});

const ref = (row: [number, number], column: [number, number], sheetId = 's1'): CellRangeRef => ({
    sheetId,
    row,
    column,
});

//      A        B        C        D
// 1    Month    North    South    East
// 2    Jan      10       20       30
// 3    Feb      11       21       31
// 4    Mar      12       22       32
// 5    Apr      13       23       33
const months: (string | number)[][] = [
    ['Month', 'North', 'South', 'East'],
    ['Jan', 10, 20, 30],
    ['Feb', 11, 21, 31],
    ['Mar', 12, 22, 32],
    ['Apr', 13, 23, 33],
];
const table = (rows: (string | number)[][]): SheetSpec => ({
    id: 's1',
    cells: Object.fromEntries(rows.flatMap((row, r) => row.map((value, c) => [toA1(r, c), value]))),
});
// A header row over `rows` rows of `columns` numbers.
const numbers = (rows: number, columns: number) => [
    Array.from({ length: columns }, (_, c) => `S${c}`),
    ...Array.from({ length: rows }, (_, r) => Array.from({ length: columns }, (_, c) => r + c)),
];

const recordOps = (batch: Op[] | undefined): RecordOp[] =>
    (batch ?? []).flatMap((op) => (op.kind === 'record' ? [op] : []));

describe('insertImages', () => {
    test('an insert is one record above every image and chart, at the selected cell, under a new id', () => {
        const { ctx, apply, batches, sheet } = grid(at(2, 1), objects);
        expect(insertImages(ctx, apply, [{ mediaName: 'dog.png', width: 40, height: 30 }], imagePlace(ctx))).toBe(true);
        const [op, ...rest] = recordOps(batches[0]);
        expect(rest).toEqual([]);
        expect(op).toMatchObject({ type: 'image', whole: 1 });
        const made = sheet().records('image').get(op.id);
        expect(made).toMatchObject({ mediaName: 'dog.png', x: 100, y: 40, width: 40, height: 30 });
        expect(made && made.index > chart.index).toBe(true);
        expect(op.id).not.toBe('i1');
    });

    test('a large image is scaled down whole to the largest side, and a merged cell lands it at the corner', () => {
        const { ctx, apply, batches, sheet } = grid(at(3, 2), { id: 's1', merges: ['B2:C4'] });
        insertImages(
            ctx,
            apply,
            [{ mediaName: 'wide.png', width: CHART_MAX_SIDE * 2, height: CHART_MAX_SIDE, angle: 15 }],
            imagePlace(ctx),
        );
        const [op] = recordOps(batches[0]);
        expect(sheet().records('image').get(op.id)).toMatchObject({
            x: 100,
            y: 20,
            width: CHART_MAX_SIDE,
            height: CHART_MAX_SIDE / 2,
            angle: 15,
        });
    });

    test('several images go in as one batch, each above the one before, and its undo takes them all back', () => {
        const { ctx, apply, batches, sheet, undo } = grid(at(0, 0), objects);
        insertImages(
            ctx,
            apply,
            [
                { mediaName: 'a.png', width: 10, height: 10 },
                { mediaName: 'b.png', width: 20, height: 20 },
            ],
            imagePlace(ctx),
        );
        expect(batches).toHaveLength(1);
        const [first, second] = recordOps(batches[0]).map(({ id }) => sheet().records('image').get(id));
        expect([first?.mediaName, second?.mediaName]).toEqual(['a.png', 'b.png']);
        expect((second?.index ?? '') > (first?.index ?? '') && (first?.index ?? '') > chart.index).toBe(true);
        undo();
        expect([...sheet().records('image').keys()]).toEqual(['i1']);
    });

    test('a pasted image keeps its crop and its flips, and one without stores neither', () => {
        const { ctx, apply, sheet } = grid(at(0, 0), { id: 's1' });
        const box = { width: 100, height: 50 };
        insertImages(
            ctx,
            apply,
            [
                { mediaName: 'a.png', ...box, crop: '0.1 0 0.25 0', flipH: true, flipV: false },
                { mediaName: 'b.png', ...box, flipV: true },
                { mediaName: 'c.png', ...box },
            ],
            imagePlace(ctx),
        );
        const stored = [...sheet().records('image').values()].map(({ index: _index, x, y, angle, ...image }) => image);
        expect(stored).toEqual([
            { mediaName: 'a.png', ...box, crop: '0.1 0 0.25 0', flipH: 1 },
            { mediaName: 'b.png', ...box, flipV: 1 },
            { mediaName: 'c.png', ...box },
        ]);
    });

    test('none, or a viewer, writes nothing, and a viewer is told the images did not land', () => {
        const editor = grid(at(0, 0), objects);
        expect(insertImages(editor.ctx, editor.apply, [], imagePlace(editor.ctx))).toBe(false);
        expect(editor.batches).toEqual([]);
        const { ctx, apply, batches } = grid({ ...at(0, 0), allowEdit: false }, objects);
        const dog = { mediaName: 'dog.png', width: 40, height: 30 };
        expect(insertImages(ctx, apply, [dog], imagePlace(ctx))).toBe(false);
        expect(batches).toEqual([]);
        expect(ctx.warning).toBeUndefined();
    });

    test('an image lands on the cell and sheet it was put at, wherever the person has gone since', () => {
        const { ctx, apply, sheet } = grid(at(2, 1), { id: 's1' }, { id: 's2' });
        const place = imagePlace(ctx);
        Object.assign(ctx, at(5, 5), { currentSheetId: 's2' });
        insertImages(ctx, apply, [{ mediaName: 'dog.png', width: 40, height: 30 }], place);
        expect([...sheet('s1').records('image').values()]).toMatchObject([{ x: 100, y: 40 }]);
        expect(sheet('s2').records('image').size).toBe(0);
    });

    test('a grid that still loads says so', () => {
        const { ctx, apply } = grid({ ...at(0, 0), allowEdit: false, loading: true }, objects);
        const dog = { mediaName: 'dog.png', width: 40, height: 30 };
        expect(insertImages(ctx, apply, [dog], imagePlace(ctx))).toBe(false);
        expect(ctx.warning).toBe('The sheet is still loading.');
    });
});

test('deleteImages takes every image of one file off every sheet, a hidden one too, as one step', () => {
    const dog = { ...image, mediaName: 'dog.png' };
    const { ctx, apply, batches, sheet, undo } = grid(
        at(0, 0),
        { id: 's1', records: { image: { i1: image, i2: dog, i3: dog } } },
        { id: 's2', fields: { hide: 1 }, records: { image: { i4: dog } } },
    );
    const left = () => ['s1', 's2'].map((id) => [...sheet(id).records('image').keys()].sort());
    deleteImages(ctx, apply, 'dog.png');
    expect(left()).toEqual([['i1'], []]);
    expect(batches).toHaveLength(1);
    undo();
    expect(left()).toEqual([['i1', 'i2', 'i3'], ['i4']]);
    deleteImages(ctx, apply, 'gone.png');
    expect(batches).toHaveLength(1);
});

describe.each([
    { kind: 'image' as const, id: 'i1', object: image },
    { kind: 'chart' as const, id: 'c1', object: chart },
])('a floating $kind', ({ kind, id, object }) => {
    const stored = (sheet: ReturnType<ReturnType<typeof grid>['sheet']>) =>
        kind === 'image' ? sheet.records('image').get(id) : sheet.records('chart').get(id);

    test('a move, resize or rotate writes only the fields that changed, a first angle as an add', () => {
        const { ctx, apply, batches, sheet } = grid({}, objects);
        updateFloatingBox(ctx, apply, { kind, id }, { x: object.x + 5, y: object.y, width: object.width });
        updateFloatingBox(ctx, apply, { kind, id }, { angle: 30 });
        expect(recordOps(batches[0])).toEqual([
            { kind: 'record', sheet: 's1', type: kind, id, set: { x: object.x + 5 } },
        ]);
        expect(recordOps(batches[1])).toEqual([{ kind: 'record', sheet: 's1', type: kind, id, set: { angle: 30 } }]);
        expect(stored(sheet())).toMatchObject({ x: object.x + 5, angle: 30 });
    });

    test('a box past the grid or the largest side is stored clamped, and one that changes nothing writes nothing', () => {
        const { ctx, apply, batches, sheet } = grid({}, objects);
        updateFloatingBox(ctx, apply, { kind, id }, { x: -50, width: 1e9 });
        expect(stored(sheet())).toMatchObject({ x: 0, width: CHART_MAX_SIDE });
        updateFloatingBox(ctx, apply, { kind, id }, { x: 0, y: object.y, angle: 0 });
        expect(batches).toHaveLength(1);
    });

    test('a duplicate is one add of the record as stored, a step down and right, above every object, selected', () => {
        const { ctx, apply, batches, sheet } = grid({}, objects);
        duplicateFloatingObject(ctx, apply, { kind, id });
        const [op, ...rest] = recordOps(batches[0]);
        expect(rest).toEqual([]);
        expect(op).toMatchObject({ type: kind, whole: 1 });
        const { index, x, y, ...carried } = object;
        const copy = kind === 'image' ? sheet().records('image').get(op.id) : sheet().records('chart').get(op.id);
        expect(copy).toMatchObject({ ...carried, x: x + 10, y: y + 10 });
        expect(copy && copy.index > 'a1').toBe(true);
        expect(ctx.activeObject).toEqual({ kind, id: op.id });
    });

    test('a delete is one record op that lets go of the selection, and its undo brings the record back', () => {
        const { ctx, apply, batches, sheet, undo } = grid({ activeObject: { kind, id } }, objects);
        deleteFloatingObject(ctx, apply, { kind, id });
        expect<unknown>(batches[0]).toEqual([{ kind: 'record', sheet: 's1', type: kind, id }]);
        expect(stored(sheet())).toBeUndefined();
        expect(ctx.activeObject).toBeUndefined();
        undo();
        expect(stored(sheet())).toEqual(object);
    });

    test('a viewer moves, duplicates and deletes nothing', () => {
        const { ctx, apply, batches } = grid({ allowEdit: false }, objects);
        updateFloatingBox(ctx, apply, { kind, id }, { x: 300 });
        duplicateFloatingObject(ctx, apply, { kind, id });
        deleteFloatingObject(ctx, apply, { kind, id });
        reorderFloatingObject(ctx, apply, { kind, id }, 'toFront');
        expect(batches).toEqual([]);
    });
});

test('a cropped, flipped image keeps both in a duplicate, a copy of its sheet, and the undo of its delete', () => {
    const cropped: ImageRecord = { ...image, crop: '0.1 0 0.25 0', flipH: 1, flipV: 1 };
    const { index: _index, x: _x, y: _y, ...kept } = cropped;
    const { ctx, apply, sheet, undo } = grid(at(0, 0), { id: 's1', records: { image: { i1: cropped } } });
    duplicateFloatingObject(ctx, apply, { kind: 'image', id: 'i1' });
    apply([{ kind: 'sheet', copy: 's1', id: 's2', order: 'a5' }]);
    for (const id of ['s1', 's2']) {
        const images = [...sheet(id).records('image').values()];
        expect(images).toHaveLength(2);
        for (const each of images) expect(each).toMatchObject(kept);
    }
    deleteFloatingObject(ctx, apply, { kind: 'image', id: 'i1' });
    undo();
    expect(sheet().records('image').get('i1')).toEqual(cropped);
});

// 200 × 100 at 20, 30: the whole picture is 400 × 100, from 100 left of the frame to 100 right of it.
const cut: ImageRecord = { ...image, crop: '0.25 0 0.25 0' };
const withImage = (record: ImageRecord): SheetSpec => ({ id: 's1', records: { image: { i1: record } } });
const change = (set: FieldsOf<ImageRecord>) => [{ kind: 'record', sheet: 's1', type: 'image', id: 'i1', set }];

describe('flipping an image', () => {
    test.each<[string, ImageRecord, FlipAxis, FieldsOf<ImageRecord>]>([
        ['a plain image stores its flip alone', image, 'horizontal', { flipH: 1 }],
        ['a second flip clears it', { ...image, flipH: 1 }, 'horizontal', { flipH: null }],
        ['a turned one mirrors as it is seen', { ...image, angle: 30 }, 'vertical', { flipV: 1, angle: 330 }],
    ])('%s, in one batch', (_, record, axis, set) => {
        const { ctx, apply, batches, sheet, undo } = grid({}, withImage(record));
        flipFloatingImage(ctx, apply, 'i1', axis);
        expect<unknown>(batches).toEqual([change(set)]);
        undo();
        expect(sheet().records('image').get('i1')).toEqual(record);
    });
});

describe('Reset image', () => {
    test("takes the crop off at the picture's own ratio about its middle, and keeps the flip and the turn", () => {
        const record: ImageRecord = { ...cut, flipH: 1, angle: 30 };
        const { ctx, apply, batches, sheet, undo } = grid({}, withImage(record));
        resetFloatingImage(ctx, apply, 'i1', { width: 400, height: 100 });
        expect<unknown>(batches).toEqual([change({ crop: null, y: 55, height: 50 })]);
        undo();
        expect(sheet().records('image').get('i1')).toEqual(record);
    });

    test('a picture taller than an object may be keeps its ratio', () => {
        const { ctx, apply, sheet } = grid({}, withImage(cut));
        resetFloatingImage(ctx, apply, 'i1', { width: 100, height: 4000 });
        const { width = 0, height = 0, crop } = sheet().records('image').get('i1') ?? {};
        expect(crop).toBeUndefined();
        expect(height).toBe(CHART_MAX_SIDE);
        expect(height / width).toBeCloseTo(40);
    });

    test('a stretched image gets its own ratio back, and a whole one at that ratio is left alone', () => {
        const { ctx, apply, batches } = grid({}, withImage(image));
        resetFloatingImage(ctx, apply, 'i1', { width: 400, height: 200 });
        expect(batches).toEqual([]);
        resetFloatingImage(ctx, apply, 'i1', { width: 400, height: 100 });
        expect<unknown>(batches).toEqual([change({ y: 55, height: 50 })]);
    });
});

describe('cropping an image', () => {
    const box = { x: 20, y: 30, width: 200, height: 100, angle: 0 };
    test.each<[string, ImageRecord, CropChange, FieldsOf<ImageRecord>]>([
        [
            'a handle writes both sides and the crop',
            cut,
            { kind: 'frame', next: { ...box, width: 260 } },
            { crop: '0.25 0 0.1 0', width: 260, height: 100 },
        ],
        [
            'a drag of the picture writes the crop alone',
            cut,
            { kind: 'photo', dx: 40, dy: 0 },
            { crop: '0.15 0 0.35 0' },
        ],
        [
            'a flipped picture follows the pointer too',
            { ...cut, flipH: 1 },
            { kind: 'photo', dx: 40, dy: 0 },
            { crop: '0.35 0 0.15 0' },
        ],
        [
            'a crop back to the whole picture is cleared',
            { ...cut, x: 200 },
            { kind: 'frame', next: { ...box, x: 100, width: 400 } },
            { crop: null, x: 100, width: 400, height: 100 },
        ],
        [
            'a frame dragged off the sheet moves back onto it with its picture',
            cut,
            { kind: 'frame', next: { ...box, x: -30, width: 250 } },
            { crop: '0.125 0 0.25 0', x: 0, width: 250, height: 100 },
        ],
        // A turned frame's box leaves the sheet as its top comes in, though no one sees it do so.
        [
            'the top of a frame on its side takes nothing off its other sides',
            { ...cut, x: 0, angle: 90 },
            { kind: 'frame', next: { x: -15, y: 45, width: 200, height: 70, angle: 90 } },
            { crop: '0.25 0.3 0.25 0', y: 45, width: 200, height: 70 },
        ],
        [
            'nor does the top of a frame at a slant',
            { ...cut, x: 0, angle: 30 },
            {
                kind: 'frame',
                next: { x: -7.5, y: 30 + 15 * Math.cos(Math.PI / 6) + 15, width: 200, height: 70, angle: 30 },
            },
            { crop: '0.25 0.3 0.25 0', y: 30 + 15 * Math.cos(Math.PI / 6) + 15, width: 200, height: 70 },
        ],
        [
            'a frame stops at the largest side an object may have, its picture as wide as before',
            { ...cut, width: 2000 },
            { kind: 'frame', next: { ...box, width: 2900 } },
            { crop: '0.25 0 0.222 0', width: CHART_MAX_SIDE, height: 100 },
        ],
    ])('%s, in one batch', (_, record, moved, set) => {
        const { ctx, apply, batches, sheet, undo } = grid({}, withImage(record));
        cropFloatingImage(ctx, apply, 'i1', moved);
        expect<unknown>(batches).toEqual([change(set)]);
        undo();
        expect(sheet().records('image').get('i1')).toEqual(record);
    });

    const start = { frame: box, crop: { l: 0.25, t: 0, r: 0.25, b: 0 } };

    test("a handle drop lands whole over a peer's crop during the drag, and leaves the peer's move", () => {
        const { ctx, apply, sheet } = grid({}, withImage(cut));
        updateFloatingBox(ctx, apply, { kind: 'image', id: 'i1' }, { y: 80, height: 50 });
        cropFloatingImage(ctx, apply, 'i1', { kind: 'frame', next: { ...box, width: 260 } }, start);
        expect(sheet().records('image').get('i1')).toEqual({ ...cut, y: 80, width: 260, crop: '0.25 0 0.1 0' });
    });

    test('a drag of the picture moves it as a peer left it during the drag', () => {
        const { ctx, apply, sheet } = grid({}, withImage({ ...cut, width: 260, crop: '0.25 0 0.1 0' }));
        cropFloatingImage(ctx, apply, 'i1', { kind: 'photo', dx: 40, dy: 0 }, start);
        expect(sheet().records('image').get('i1')).toEqual({ ...cut, width: 260, crop: '0.15 0 0.2 0' });
    });

    test('a drop that moved nothing writes nothing', () => {
        const { ctx, apply, batches } = grid({}, withImage(cut));
        cropFloatingImage(ctx, apply, 'i1', { kind: 'photo', dx: 0, dy: 0 }, start);
        cropFloatingImage(ctx, apply, 'i1', { kind: 'frame', next: box }, start);
        expect(batches).toEqual([]);
    });
});

test('a viewer flips, resets and crops nothing', () => {
    const { ctx, apply, batches } = grid({ allowEdit: false }, withImage(cut));
    flipFloatingImage(ctx, apply, 'i1', 'horizontal');
    resetFloatingImage(ctx, apply, 'i1', { width: 400, height: 100 });
    cropFloatingImage(ctx, apply, 'i1', { kind: 'photo', dx: 5, dy: 0 });
    expect(batches).toEqual([]);
});

describe('reorderFloatingObject', () => {
    test('an image goes above a chart and back below it, one index written each way', () => {
        const { ctx, apply, batches, sheet } = grid({}, objects);
        reorderFloatingObject(ctx, apply, { kind: 'image', id: 'i1' }, 'forward');
        expect(recordOps(batches[0]).map(({ type, id }) => [type, id])).toEqual([['image', 'i1']]);
        expect((sheet().records('image').get('i1')?.index ?? '') > chart.index).toBe(true);
        reorderFloatingObject(ctx, apply, { kind: 'image', id: 'i1' }, 'toBack');
        expect(recordOps(batches[1]).map(({ type, id }) => [type, id])).toEqual([['image', 'i1']]);
        expect((sheet().records('image').get('i1')?.index ?? '') < chart.index).toBe(true);
    });

    test('a move over tied indices never throws, and writes the repair with the move', () => {
        const tied: SheetSpec = {
            id: 's1',
            records: {
                image: { i1: image, i2: { ...image, mediaName: 'b.png' } },
                chart: { c1: { ...chart, index: 'a0' } },
            },
        };
        const { ctx, apply, sheet } = grid({}, tied);
        reorderFloatingObject(ctx, apply, { kind: 'image', id: 'i1' }, 'forward');
        const keys = [
            sheet().records('image').get('i1')?.index,
            sheet().records('image').get('i2')?.index,
            sheet().records('chart').get('c1')?.index,
        ];
        expect(new Set(keys).size).toBe(3);
    });

    test('the top object brought forward writes nothing', () => {
        const { ctx, apply, batches } = grid({}, objects);
        reorderFloatingObject(ctx, apply, { kind: 'chart', id: 'c1' }, 'forward');
        expect(batches).toEqual([]);
    });
});

describe('insertChart', () => {
    test('charts the selection below itself at Google’s size, selected, with a seed and no other look field', () => {
        const selections = [{ row: [0, 4], column: [0, 3], row_focus: 0, column_focus: 0 }];
        const { ctx, apply, batches, sheet } = grid({ selections }, table(months));
        insertChart(ctx, apply);
        expect(ctx.warning).toBeUndefined();
        const [op, ...rest] = recordOps(batches[0]);
        expect(rest).toEqual([]);
        const made = sheet().records('chart').get(op.id);
        expect(made).toMatchObject({ x: 0, y: 100, width: 600, height: 371 });
        expect(Object.keys(made ?? {}).filter((key) => key in FLAT_CHART_LOOK)).toEqual(['seed']);
        expect(ctx.activeObject).toEqual({ kind: 'chart', id: op.id });
        const spec = made && readChartSpec(made).spec;
        expect(spec).toMatchObject({
            chart: { type: 'column' },
            title: { text: 'North, South and East' },
            axes: { x: { title: { text: 'Month' } } },
        });
        expect(spec?.data).toMatchObject({
            source: 'range',
            categories: ref([1, 4], [0, 0]),
            series: [
                { name: ref([0, 0], [1, 1]), values: ref([1, 4], [1, 1]) },
                { name: ref([0, 0], [2, 2]), values: ref([1, 4], [2, 2]) },
                { name: ref([0, 0], [3, 3]), values: ref([1, 4], [3, 3]) },
            ],
        });
    });

    test('a single selected cell charts the table around it, and takes the selection from a selected image', () => {
        const { ctx, apply, batches, sheet } = grid(
            { ...at(1, 2), activeObject: { kind: 'image', id: 'img' } },
            table(months),
        );
        insertChart(ctx, apply);
        const [op] = recordOps(batches[0]);
        const made = sheet().records('chart').get(op.id);
        expect(made && readChartSpec(made).spec?.data).toMatchObject({ categories: ref([1, 4], [0, 0]) });
        expect(made?.y).toBe(100);
        expect(ctx.activeObject).toEqual({ kind: 'chart', id: op.id });
    });

    test('a viewer inserts nothing', () => {
        const { ctx, apply, batches } = grid({ ...at(0, 0), allowEdit: false }, table(months));
        insertChart(ctx, apply);
        expect(batches).toEqual([]);
        expect(ctx.activeObject).toBeUndefined();
    });

    test('a selection or a table around one cell past the values a chart draws is refused as too much data', () => {
        const tall = numbers(2100, 2);
        const whole = grid({ selections: [{ row: [0, 2100], column: [0, 1] }] }, table(tall));
        insertChart(whole.ctx, whole.apply);
        expect(whole.ctx.warning).toBe(CHART_RANGE_REFUSALS['too-many-points']);
        const around = grid(at(5, 1), table(tall));
        insertChart(around.ctx, around.apply);
        expect(around.ctx.warning).toBe(CHART_RANGE_REFUSALS['too-many-points']);
        expect([...whole.batches, ...around.batches]).toEqual([]);
    });

    test('more series than a chart holds is refused as too many series', () => {
        const { ctx, apply, batches } = grid(
            { selections: [{ row: [0, 40], column: [0, 39] }] },
            table(numbers(40, 40)),
        );
        insertChart(ctx, apply);
        expect(ctx.warning).toBe(CHART_RANGE_REFUSALS['too-many-series']);
        expect(batches).toEqual([]);
    });
});

describe('pasteCharts', () => {
    const item = (parts = chartSpecTexts(chart) ?? {}): EigenClipboardChartItem => ({
        type: 'chart',
        parts,
        width: 320,
        height: 180,
        look: { ...FLAT_CHART_LOOK, color: '#334455', seed: 4242 },
    });

    test('a paste lands at the selected cell at its size, its parts as they came and its look, selected', () => {
        const { ctx, apply, batches, sheet } = grid(at(1, 1), objects);
        const { specLegend, ...lacking } = chartSpecTexts(chart) ?? {};
        pasteCharts(ctx, apply, [item(lacking)]);
        const [op, ...rest] = recordOps(batches[0]);
        expect(rest).toEqual([]);
        const made = sheet().records('chart').get(op.id);
        expect(made).toMatchObject({ x: 100, y: 20, width: 320, height: 180, color: '#334455', seed: 4242 });
        expect(made?.specLegend).toBe('');
        expect(made?.specData).toBe(chart.specData);
        expect(made && made.index > chart.index).toBe(true);
        expect(ctx.activeObject).toEqual({ kind: 'chart', id: op.id });
    });

    test('several charts paste as one batch, each above the one before, the last selected', () => {
        const { ctx, apply, batches, sheet } = grid(at(0, 0), objects);
        pasteCharts(ctx, apply, [item(), item()]);
        const ops = recordOps(batches[0]);
        expect(batches).toHaveLength(1);
        const [first, second] = ops.map(({ id }) => sheet().records('chart').get(id)?.index ?? '');
        expect(second > first && first > chart.index).toBe(true);
        expect(ctx.activeObject).toEqual({ kind: 'chart', id: ops[1]?.id });
    });

    test('a paste of this workbook’s own copy keeps the ranges it was copied with', () => {
        const ranged: ChartRecord = {
            ...chart,
            ...newChartSpecParts({
                ...inlineSpec(),
                data: {
                    source: 'range',
                    categories: ref([1, 2], [0, 0]),
                    series: [{ id: 's-1', name: ref([0, 0], [1, 1]), values: ref([1, 2], [1, 1]) }],
                },
            }),
        };
        const inline = chartSpecTexts(chart) ?? {};
        const { ctx, apply, batches, sheet } = grid(at(0, 0), objects);
        pasteCharts(ctx, apply, [item(inline)], { inline, chart: ranged });
        const [op] = recordOps(batches[0]);
        expect(sheet().records('chart').get(op.id)?.specData).toBe(ranged.specData);
    });

    test('a side past the largest is stored as the largest', () => {
        const { ctx, apply, batches, sheet } = grid(at(0, 0), objects);
        pasteCharts(ctx, apply, [{ ...item(), width: 1e9, height: -5 }]);
        const [op] = recordOps(batches[0]);
        expect(sheet().records('chart').get(op.id)).toMatchObject({ width: CHART_MAX_SIDE, height: 1 });
    });
});

describe('a chart’s spec, look and data range', () => {
    test('a type edit is one replace of its part, and an edit that changes nothing writes nothing', () => {
        const { ctx, apply, batches, sheet } = grid({}, objects);
        setChartSpec(ctx, apply, 'c1', [{ op: 'set', path: ['chart', 'type'], value: 'line' }]);
        const [op, ...rest] = recordOps(batches[0]);
        expect(rest).toEqual([]);
        expect(Object.keys(op.set ?? {})).toEqual(['specChart']);
        const made = sheet().records('chart').get('c1');
        expect(made && readChartSpec(made).spec?.chart.type).toBe('line');
        setChartSpec(ctx, apply, 'c1', [{ op: 'set', path: ['chart', 'type'], value: 'line' }]);
        expect(batches).toHaveLength(1);
    });

    test('a look edit writes only the fields given that change', () => {
        const { ctx, apply, batches, sheet } = grid({}, objects);
        setChartLook(ctx, apply, 'c1', { color: '#112233', roughness: 2 });
        expect(recordOps(batches[0])).toEqual([
            { kind: 'record', sheet: 's1', type: 'chart', id: 'c1', set: { color: '#112233', roughness: 2 } },
        ]);
        setChartLook(ctx, apply, 'c1', { color: '#112233' });
        expect(batches).toHaveLength(1);
        expect(sheet().records('chart').get('c1')).toMatchObject({ color: '#112233', roughness: 2 });
    });

    test('a typed data range is set up from its cells and keeps each series’ color', () => {
        const selections = [{ row: [0, 4], column: [0, 3], row_focus: 0, column_focus: 0 }];
        const { ctx, apply, batches, sheet } = grid({ selections }, table(months));
        insertChart(ctx, apply);
        const [{ id }] = recordOps(batches[0]);
        const made = sheet().records('chart').get(id);
        const spec = made && readChartSpec(made).spec;
        if (spec?.data.source !== 'range') throw new Error('no range chart');
        setChartSpec(ctx, apply, id, [
            { op: 'set', path: ['series', spec.data.series[0].id, 'color'], value: '#000000' },
        ]);
        setChartDataRange(ctx, apply, id, ref([0, 4], [0, 1]));
        const ranged = sheet().records('chart').get(id);
        const after = ranged && readChartSpec(ranged).spec;
        expect(after?.title.text).toBe('North, South and East');
        expect(after?.data).toMatchObject({
            categories: ref([1, 4], [0, 0]),
            series: [{ name: ref([0, 0], [1, 1]), values: ref([1, 4], [1, 1]) }],
        });
        expect(after?.data.series.map(({ id: series }) => after.series[series].color)).toEqual(['#000000']);
    });

    test('a viewer writes no spec, look or range', () => {
        const { ctx, apply, batches } = grid({ allowEdit: false }, objects);
        setChartSpec(ctx, apply, 'c1', [{ op: 'set', path: ['chart', 'type'], value: 'line' }]);
        setChartLook(ctx, apply, 'c1', { color: '#112233' });
        expect(batches).toEqual([]);
    });
});

describe('comment anchors', () => {
    test('a card put on a cell is one comment record under the card’s id, on the current sheet', () => {
        const { ctx, apply, batches, sheet } = grid({ currentSheetId: 's2' }, { id: 's1' }, { id: 's2' });
        expect(anchorComment(ctx, apply, 3, 2, 'card-1')).toBe(true);
        expect(batches[0]).toEqual([
            { kind: 'record', sheet: 's2', type: 'comment', id: 'card-1', set: { row: 3, column: 2 }, whole: 1 },
        ]);
        expect(sheet('s2').comments(3, 2)).toEqual(['card-1']);
    });

    test('a card the door refuses answers false, so the host keeps its dialog open', () => {
        const { ctx, apply, batches } = grid({ allowEdit: false }, { id: 's1' });
        expect(anchorComment(ctx, apply, 3, 2, 'card-1')).toBe(false);
        expect(batches).toEqual([]);
    });

    test('a card taken off leaves the tab that holds it, whichever is open, and a card on no cell writes nothing', () => {
        const { ctx, apply, batches, sheet, undo } = grid(
            {},
            { id: 's1' },
            { id: 's2', records: { comment: { 'card-1': { row: 1, column: 1 } } } },
        );
        unanchorComment(ctx, apply, 'card-1');
        expect(batches[0]).toEqual([{ kind: 'record', sheet: 's2', type: 'comment', id: 'card-1' }]);
        expect(sheet('s2').comments(1, 1)).toEqual([]);
        unanchorComment(ctx, apply, 'card-2');
        expect(batches).toHaveLength(1);
        undo();
        expect(sheet('s2').comments(1, 1)).toEqual(['card-1']);
    });
});
