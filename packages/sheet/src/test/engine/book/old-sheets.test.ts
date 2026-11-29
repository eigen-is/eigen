import { describe, expect, test } from 'bun:test';
import { numberDisplay } from '@workspace/formula/format';
import { newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import type { Cell, CellBorderSides, MergeCell, SheetChart, SheetImage } from '@workspace/lib/sheets';
import { costRatio } from '@workspace/lib/test/cost-ratio';
import { generateKeyBetween } from '@workspace/lib/vector';
import { cellsOf } from '../../../engine/book/handle';
import { bookContentOf, bookOf, oldId, scopedId } from '../../../engine/book/old-sheets';
import { Workbook } from '../../../engine/book/workbook';
import { createDefaultSheets } from '../../../engine/defaults';
import { booleanDisplay } from '../../../engine/format';
import { replaySheetsOps } from '../../../engine/replay-ops';
import type { Sheet } from '../../../state';
import { initSheetData } from '../../../state/modules/sheet';
import type { Random } from '../../state/factories/workbook-fuzz';
import { fresh, nextBatch, random, workbook } from '../../state/factories/workbook-fuzz';
import type { Difference } from './old-conformance';
import { differences } from './old-conformance';
import { overlappingMerges, wideMatrix } from './peer-states';

function conform(sheets: readonly Sheet[]): Difference[] {
    const content = bookContentOf(sheets);
    return differences(sheets, cellsOf(new Workbook(content)), content.sheets).filter(({ allowed }) => !allowed);
}

const FORMATS = ['General', '0.00', '#,##0', '0%', 'yyyy-mm-dd', '"$"#,##0.00', '0.0E+00'];
const COLORS = ['#ff0000', 'rgb(51, 51, 51)', '#00ff00'];
const SIDE = { style: 1, color: '#000000' };
const ERRORS = ['#DIV/0!', '#N/A', '#VALUE!', '#REF!'];

// The book the old sheets load as.
const loaded = (sheets: Parameters<typeof bookContentOf>[0]) => cellsOf(new Workbook(bookContentOf(sheets)));

// A side of a cost ratio: the sheets loaded `count` times, so a reading is long enough to compare.
const rounds = (count: number, sheets: Parameters<typeof bookContentOf>[0]) => ({
    run: () => {
        for (let round = 0; round < count; round += 1) loaded(sheets);
    },
});

// A cell as the old writers leave one: a value with the display its writer stores, a formula with the old engine's
// value, a rich text, a link or only a look, with style keys, a stray 0 flag and comment cards among them.
function randomCell(rnd: Random, names: readonly string[], cards: () => string): Cell | null {
    if (rnd.chance(0.25)) return null;
    const cell: Cell = {};
    const fa = rnd.chance(0.5) ? rnd.pick(FORMATS) : undefined;
    const kind = rnd.int(8);
    if (kind === 0) {
        cell.v = rnd.int(2000) / (rnd.chance(0.5) ? 1 : 8);
        cell.m = numberDisplay(cell.v, fa ?? 'General');
    } else if (kind === 1) {
        cell.v = rnd.pick(['text', 'Ajax', '', ' spaced ', '#N/A text']);
        cell.m = cell.v;
    } else if (kind === 2) {
        cell.v = rnd.chance(0.5);
        cell.m = booleanDisplay(cell.v);
    } else if (kind === 3) {
        cell.v = rnd.pick(ERRORS);
        cell.m = cell.v;
        cell.ct = { t: 'e' };
    } else if (kind === 4) {
        const other = rnd.pick(names);
        cell.f = rnd.pick(['=A1+1', '=SUM(A1:B3)', `='${other}'!B2*2`, '=1/0', '=SUM(', '=NOW()', '=$A$1&"x"']);
        cell.v = cell.f === '=1/0' ? '#DIV/0!' : rnd.int(90);
        cell.m = typeof cell.v === 'number' ? numberDisplay(cell.v, fa ?? 'General') : cell.v;
    } else if (kind === 5) {
        cell.ct = {
            t: 'inlineStr',
            s: [
                { v: 'bold ', bl: 1, fc: rnd.pick(COLORS) },
                { v: 'plain', bl: 0, fs: 14 },
                { it: 1, ff: 'Inter' },
            ],
        };
    } else if (kind === 6) {
        cell.v = "'005";
        cell.qp = 1;
        cell.m = cell.v;
        cell.ct = { fa: '@', t: 's' };
    }
    if (rnd.chance(0.15)) cell.link = { type: 'webpage', address: 'https://eigen.is' };
    if (fa) cell.ct = { ...cell.ct, fa };
    if (rnd.chance(0.3)) cell.bl = rnd.int(2);
    if (rnd.chance(0.2)) cell.it = 1;
    if (rnd.chance(0.1)) cell.cl = 1;
    if (rnd.chance(0.1)) cell.un = 1;
    if (rnd.chance(0.2)) cell.fs = rnd.pick([9, 11, 14]);
    if (rnd.chance(0.2)) cell.ff = rnd.pick([0, 'Inter', 'Arial']);
    if (rnd.chance(0.3)) cell.fc = rnd.pick(COLORS);
    if (rnd.chance(0.3)) cell.bg = rnd.pick(COLORS);
    if (rnd.chance(0.2)) cell.ht = rnd.int(3);
    if (rnd.chance(0.2)) cell.vt = rnd.int(3);
    if (rnd.chance(0.1)) cell.tb = String(rnd.int(3));
    if (rnd.chance(0.1)) cell.rt = rnd.chance(0.5) ? 'vertical' : 45;
    if (rnd.chance(0.1)) cell.commentCardIds = [cards(), ...(rnd.chance(0.3) ? [cards()] : [])];
    return cell;
}

function randomMap(rnd: Random, count: number, value: () => number): Record<string, number> {
    const map: Record<string, number> = {};
    for (let i = 0; i < rnd.int(4); i += 1) map[rnd.int(count)] = value();
    return map;
}

// A whole old state: sheets in any order, ties included, with every config map, the frozen pane, a filter with its
// columns, rules, floating objects and the sheet fields, as the old writers and the old decoder leave them.
function randomState(seed: number): Sheet[] {
    const rnd = random(seed);
    const count = 1 + rnd.int(3);
    const names = ['One', 'Two sheet', "It's"].slice(0, count);
    let card = 0;
    const cards = () => `card-${seed}-${card++}`;
    return names.map((name, at) => {
        const id = `s${at}`;
        const rows = 1 + rnd.int(10);
        const columns = 1 + rnd.int(7);
        const data = Array.from({ length: rows }, () =>
            Array.from({ length: columns }, () => randomCell(rnd, names, cards)),
        );
        const merge: Record<string, { r: number; c: number; rs: number; cs: number }> = {};
        if (rows > 2 && columns > 2 && rnd.chance(0.5)) merge['0_0'] = { r: 0, c: 0, rs: 2, cs: 1 + rnd.int(2) };
        if (rnd.chance(0.3)) merge[`${rows}_${columns}`] = { r: rows, c: columns, rs: 1, cs: 1 };
        const borderInfo: Record<string, CellBorderSides> = {};
        for (let i = 0; i < rnd.int(5); i += 1) {
            const sides: CellBorderSides = {};
            for (const side of ['t', 'b', 'l', 'r', 's'] as const) if (rnd.chance(0.4)) sides[side] = SIDE;
            borderInfo[`${rnd.int(rows + 1)}_${rnd.int(columns + 1)}`] = sides;
        }
        const sheet: Sheet = {
            id,
            name,
            order: rnd.int(3),
            data,
            config: {
                merge,
                borderInfo,
                rowlen: randomMap(rnd, rows + 1, () => rnd.pick([0, 20, 33.5])),
                columnlen: randomMap(rnd, columns + 1, () => rnd.pick([0, 120])),
                rowhidden: randomMap(rnd, rows + 1, () => 0),
                colhidden: randomMap(rnd, columns + 1, () => 0),
                customHeight: randomMap(rnd, rows + 1, () => 1),
                customWidth: randomMap(rnd, columns + 1, () => rnd.int(2)),
            },
        };
        if (rnd.chance(0.3)) sheet.hide = 1;
        if (rnd.chance(0.3)) sheet.color = rnd.pick(COLORS);
        if (rnd.chance(0.3)) sheet.showGridLines = rnd.pick([0, false, 1, true]);
        if (rnd.chance(0.2)) sheet.defaultRowHeight = 24;
        if (rnd.chance(0.2)) sheet.defaultColWidth = 90;
        if (rnd.chance(0.4)) {
            const type = rnd.pick(['row', 'column', 'both', 'rangeRow', 'rangeColumn', 'rangeBoth'] as const);
            sheet.frozen = rnd.chance(0.3)
                ? { type }
                : { type, range: { row_focus: rnd.int(4) - 1, column_focus: rnd.int(3) } };
        }
        if (rnd.chance(0.4)) {
            sheet.filterRange = { row: [0, rows - 1], column: [0, columns - 1] };
            sheet.filter = {
                0: {
                    optionstate: true,
                    str: 0,
                    edr: rows - 1,
                    cindex: 0,
                    stc: 0,
                    edc: columns - 1,
                    rowhidden: { 1: 0, 2: 0, 4: 0 },
                },
            };
            if (rnd.chance(0.5)) {
                const byCondition = { conditionName: 'greaterThan' as const, values: ['3'] };
                sheet.filter[1] = {
                    byCondition,
                    optionstate: true,
                    str: 0,
                    edr: rows - 1,
                    cindex: 1,
                    stc: 0,
                    edc: columns - 1,
                };
            }
        }
        let order: string | null = null;
        const nextOrder = () => {
            order = generateKeyBetween(order, null);
            return order;
        };
        const range = () => ({ row: [rnd.int(3), 3 + rnd.int(3)], column: [0, rnd.int(3)] });
        sheet.conditionalFormats = {};
        if (rnd.chance(0.5))
            sheet.conditionalFormats[`${id}-bar`] = {
                type: 'dataBar',
                ranges: [range()],
                order: nextOrder(),
                format: ['#ff0000'],
            };
        if (rnd.chance(0.5)) {
            sheet.conditionalFormats[`${id}-gt`] = {
                type: 'default',
                ranges: [range(), range()],
                order: nextOrder(),
                format: { textColor: '#ff0000', cellColor: null },
                conditionName: 'greaterThan',
                conditionRange: [],
                conditionValue: [rnd.int(50)],
            };
        }
        sheet.dataValidations = {};
        if (rnd.chance(0.5)) {
            const rule = { type: 'dropdown', type2: '', value1: 'a,b', value2: '' };
            sheet.dataValidations[`${id}-list`] = { ranges: [range()], order: nextOrder(), rule };
            sheet.dataValidations[`${id}-box`] = {
                ranges: [range()],
                order: nextOrder(),
                rule: { ...rule, type: 'checkbox' },
            };
        }
        const box = { x: rnd.int(300), y: rnd.int(300), width: 40, height: 30 };
        const image: SheetImage = { id: `${id}-i`, index: nextOrder(), ...box, mediaName: `${id}.png` };
        const chart: SheetChart = {
            id: `${id}-c`,
            index: nextOrder(),
            ...box,
            ...newChartSpecParts(sampleChartSpec('column')),
        };
        sheet.images = rnd.chance(0.5) ? { [image.id]: image } : {};
        sheet.charts = rnd.chance(0.5) ? { [chart.id]: chart } : {};
        return sheet;
    });
}

describe('engine/book/old-sheets', () => {
    test('every read of 300 random old states equals what the old state shows', () => {
        for (let seed = 1; seed <= 300; seed += 1) {
            expect({ seed, differences: conform(randomState(seed)) }).toEqual({ seed, differences: [] });
        }
    });

    test('the fuzz workbooks, their formulas computed by the old engine, read alike after every batch', () => {
        for (let seed = 1; seed <= 20; seed += 1) {
            const rnd = random(seed);
            let sheets = fresh(workbook(rnd));
            for (let step = 0; step < 8; step += 1) {
                expect({ seed, step, differences: conform(sheets) }).toEqual({ seed, step, differences: [] });
                sheets = fresh(replaySheetsOps(sheets, [nextBatch(rnd, sheets, step)]));
            }
        }
    });

    test('the default sheets read as one plain sheet', () => {
        const sheets = createDefaultSheets();
        for (const sheet of sheets) initSheetData(sheet);
        expect(conform(sheets)).toEqual([]);
    });

    test('a formula keeps the old value, an unparsed text its own, and the load says it is computed', () => {
        const sheets: Sheet[] = [
            { id: 'a', name: 'A', data: [[{ v: 2 }, { f: '=A1*100', v: 3 }, { f: '=SUM(', v: 'old' }]] },
        ];
        const content = bookContentOf(sheets);
        const sheet = cellsOf(new Workbook(content)).sheet('a');
        expect(content.computed).toBe(true);
        expect([sheet?.value(0, 1), sheet?.value(0, 2)]).toEqual([3, 'old']);
        expect(sheet?.content(0, 2)?.f).toBe('==SUM(');
    });

    test('a formula whose stored text would pass 8,192 characters is dropped, and its cell keeps the old value', () => {
        // A1 at B1 stores as RC[-1], so 2,047 terms typed in 6,143 characters store 14,331.
        const fits = `=${'1+'.repeat(4095)}1`;
        const long = `=${'A1+'.repeat(2047)}1`;
        const broken = `=${'1+'.repeat(4096)}`;
        const sheets: Sheet[] = [
            {
                id: 'a',
                name: 'A',
                data: [
                    [
                        { f: fits, v: 1 },
                        { f: long, v: 2 },
                        { f: broken, v: 'old' },
                    ],
                ],
            },
        ];
        const sheet = cellsOf(new Workbook(bookContentOf(sheets))).sheet('a');
        expect(sheet?.content(0, 0)?.f).toBe(fits);
        expect([sheet?.content(0, 1), sheet?.content(0, 2)]).toEqual([{ v: 2 }, { v: 'old' }]);
    });

    // The importer numbers rules per sheet, so three sheets each hold `format-1`; a tab move must not rename one.
    test('a rule id is scoped by its sheet on every sheet, whatever the tab order', () => {
        const rule = { type: 'dataBar' as const, ranges: [{ row: [0, 0], column: [0, 0] }], format: ['#f00'] };
        const state = (orders: number[]): Sheet[] =>
            ['a', 'b', 'c'].map((id, at) => ({
                id,
                name: id,
                order: orders[at],
                data: [[{ v: 1 }]],
                conditionalFormats: { 'format-1': { ...rule, order: 'a0' } },
                dataValidations: {
                    'validation-1': {
                        ranges: rule.ranges,
                        order: 'a0',
                        rule: { type: 'checkbox', type2: '', value1: '', value2: '' },
                    },
                },
            }));
        const ids = (sheets: Sheet[]) => {
            const book = cellsOf(new Workbook(bookContentOf(sheets)));
            return ['a', 'b', 'c'].map((id) => [
                ...(book.sheet(id)?.records('conditionalFormat').keys() ?? []),
                ...(book.sheet(id)?.records('validation').keys() ?? []),
            ]);
        };
        const scoped = ['a', 'b', 'c'].map((id) => [`${id}/format-1`, `${id}/validation-1`]);
        expect(ids(state([0, 1, 2]))).toEqual(scoped);
        expect(ids(state([1, 2, 0]))).toEqual(scoped);
    });

    // A rule made in the editor on a sheet added there: two UUIDs, past the id limit, which only the judge's guard reads.
    test('a UUID rule on a UUID sheet reads its own id after the first slash, the length named', () => {
        const sheet = crypto.randomUUID();
        const id = crypto.randomUUID();
        const rule = {
            type: 'dataBar' as const,
            ranges: [{ row: [0, 0], column: [0, 0] }],
            order: 'a0',
            format: ['#f00'],
        };
        const sheets: Sheet[] = [{ id: sheet, name: 'A', data: [[{ v: 1 }]], conditionalFormats: { [id]: rule } }];
        const content = bookContentOf(sheets);
        const book = cellsOf(new Workbook(content));
        const [held] = book.sheet(sheet)?.records('conditionalFormat').keys() ?? [];
        expect([held, oldId(held ?? '')]).toEqual([scopedId(sheet, id), id]);
        const found = differences(sheets, book, content.sheets);
        expect(found.filter(({ allowed }) => !allowed)).toEqual([]);
        expect(found.map(({ read, allowed }) => [read, allowed])).toContainEqual([
            'guard',
            'a bridge-scoped rule id may pass MAX_ID_LENGTH: bridge-only, dies at S1',
        ]);
    });

    // An old paste leaves a card on every cell it carried. A comment is one record on one cell, as after the switch.
    test('a card on several cells is one comment, on its first cell by tab order, row and column', () => {
        const card = crypto.randomUUID();
        const other = crypto.randomUUID();
        const sheets: Sheet[] = [
            {
                id: 'a',
                name: 'A',
                order: 1,
                data: [
                    [null, { v: 2, commentCardIds: [card, card] }],
                    [{ v: 3, commentCardIds: [other, card] }, null],
                ],
            },
            {
                id: 'b',
                name: 'B',
                order: 0,
                data: [
                    [
                        { v: 1, commentCardIds: [other] },
                        { v: 1, commentCardIds: [card] },
                    ],
                ],
            },
        ];
        const content = bookContentOf(sheets);
        const book = cellsOf(new Workbook(content));
        const b = book.sheet('b');
        expect([...(b?.records('comment') ?? [])]).toEqual([
            [other, { row: 0, column: 0 }],
            [card, { row: 0, column: 1 }],
        ]);
        expect([b?.comments(0, 0), b?.comments(0, 1), book.sheet('a')?.comments(0, 1)]).toEqual([[other], [card], []]);
        const found = differences(sheets, book, content.sheets);
        expect(found.filter(({ allowed }) => !allowed)).toEqual([]);
        expect(found.map(({ sheet, at, allowed }) => [sheet, at, allowed])).toEqual([
            ['a', '0,1', 'a card on several cells: only its first cell'],
            ['a', '1,0', 'a card on several cells: only its first cell'],
            ['a', '', 'a card on several cells: only its first cell'],
        ]);
    });

    // An older build's Duplicate copied the cards, and the copy's id, a UUID, often sorts before the original's.
    test('a card on a sheet and on its duplicate stays on the original, the first by tab order', () => {
        const card = crypto.randomUUID();
        const cell = { v: 1, commentCardIds: [card] };
        const sheets: Sheet[] = [
            { id: 'sheet-1', name: 'One', order: 0, data: [[null, cell]] },
            { id: '0a8c4b7e-copy', name: 'One (2)', order: 1, data: [[cell]] },
        ];
        const book = bookOf(sheets);
        expect([book.sheet('sheet-1')?.comments(0, 1), book.sheet('0a8c4b7e-copy')?.comments(0, 0)]).toEqual([
            [card],
            [],
        ]);
        expect(differences(sheets, book).filter(({ allowed }) => !allowed)).toEqual([]);
    });

    test('a filter row hidden outside the filter range and a display with no value differ only as named', () => {
        const entry = { optionstate: true, str: 0, edr: 3, cindex: 0, stc: 0, edc: 1, rowhidden: { 1: 0, 6: 0 } };
        const sheets: Sheet[] = [
            {
                id: 'a',
                name: 'A',
                data: Array.from({ length: 8 }, (_, row) => [row === 2 ? { m: 'shown' } : { v: row }, null]),
                config: { rowhidden: { 1: 0, 6: 0 } },
                filterRange: { row: [0, 3], column: [0, 1] },
                filter: { 0: entry },
            },
        ];
        const content = bookContentOf(sheets);
        const found = differences(sheets, cellsOf(new Workbook(content)), content.sheets);
        expect(found.map(({ at, read, allowed }) => [at, read, allowed])).toEqual([
            ['2,0', 'display', 'G m without v'],
            ['row 6', 'row', 'a row a filter column hides outside the filter range'],
        ]);
    });

    test('an image or a chart is the old object itself, and an entry a peer stored as no object is none', () => {
        const image: SheetImage = { id: 'i', index: 'a0', x: 0, y: 0, width: 1, height: 1, mediaName: 'i.png' };
        const images = JSON.parse(JSON.stringify({ bad: 7 }));
        const sheets: Sheet[] = [{ id: 'a', name: 'A', data: [], images: { ...images, i: image } }];
        const sheet = cellsOf(new Workbook(bookContentOf(sheets))).sheet('a');
        expect([...(sheet?.records('image') ?? [])]).toEqual([['i', image]]);
        expect(sheet?.records('image').get('i')).toBe(image);
    });

    test('a scoped id holds the sheet id and the old id, and gives the old id back whatever it holds', () => {
        expect(scopedId('a', 'format-1')).toBe('a/format-1');
        expect(oldId(scopedId('a', 'x/y'))).toBe('x/y');
    });

    // A peer's old op can store any size: only a finite one past 0 sizes the line.
    test('a line size a peer stored as no positive finite number leaves the line its default size', () => {
        const sizes = JSON.parse('{"0":"30","1":-5,"2":null,"3":0,"4":25,"6":"x"}');
        const sheets: Sheet[] = [
            { id: 'a', name: 'A', data: [[null]], config: { rowlen: { ...sizes, 5: Infinity }, columnlen: sizes } },
        ];
        const sheet = cellsOf(new Workbook(bookContentOf(sheets))).sheet('a');
        expect([0, 1, 2, 3, 4, 5, 6].map((line) => sheet?.row(line).size)).toEqual([
            undefined,
            undefined,
            undefined,
            undefined,
            25,
            undefined,
            undefined,
        ]);
        expect([0, 1, 4].map((line) => sheet?.column(line).size)).toEqual([undefined, undefined, 25]);
    });

    // A peer's old op or a stored snapshot can hold any key or shape: what the book cannot hold is dropped, once, here.
    test('a line key that is no whole line inside the grid is dropped, and the book loads', () => {
        const lines = { abc: 40, '1.5': 40, '-1': 40, 2000000: 40, 20000: 40, 3: 40 };
        const sheets: Sheet[] = [
            {
                id: 'a',
                name: 'A',
                data: [[null]],
                config: { rowlen: lines, columnlen: lines, rowhidden: lines, colhidden: lines },
            },
        ];
        const content = bookContentOf(sheets);
        const [sheet] = content.sheets;
        expect(sheet?.rows).toEqual([
            [[3, 3], { size: 40, hidden: 1 }],
            [[20000, 20000], { size: 40, hidden: 1 }],
        ]);
        expect(sheet?.columns).toEqual([[[3, 3], { size: 40, hidden: 1 }]]);
        expect(() => new Workbook(content)).not.toThrow();
    });

    test('a merge or a filter whose rect is no whole rect inside the grid is dropped', () => {
        const merges = JSON.parse(
            '{"ok":{"r":0,"c":0,"rs":2,"cs":2},"rs":{"r":0,"c":0,"cs":2},"neg":{"r":-1,"c":0,"rs":2,"cs":2},' +
                '"text":{"r":"0","c":0,"rs":2,"cs":2},"off":{"r":1048575,"c":0,"rs":5,"cs":2},' +
                '"half":{"r":0,"c":0,"rs":1.5,"cs":1}}',
        );
        const sheet = (filterRange: unknown): Sheet =>
            JSON.parse(JSON.stringify({ id: 'a', name: 'A', data: [[null]], config: { merge: merges }, filterRange }));
        const filterOf = (filterRange: unknown) => bookContentOf([sheet(filterRange)]).sheets[0]?.records.filter;
        expect(bookContentOf([sheet(undefined)]).sheets[0]?.records.merge).toEqual({ 'a/ok': { rect: [0, 0, 1, 1] } });
        expect(filterOf({ row: [0, 4], column: [0, 2] })).toEqual({ a: { rect: [0, 0, 4, 2] } });
        for (const filterRange of [
            { row: [0, 2000000], column: [0, 2] },
            { row: [5, 1], column: [0, 2] },
            { row: [0], column: [0, 2] },
            { row: ['0', 4], column: [0, 2] },
        ]) {
            expect(filterOf(filterRange)).toEqual({});
        }
    });

    test('a frozen pane whose focus is no whole line inside the grid freezes nothing', () => {
        const fieldsOf = (frozen: unknown) => {
            const sheets: Sheet[] = [JSON.parse(JSON.stringify({ id: 'a', name: 'A', data: [[null]], frozen }))];
            const { frozenRows, frozenColumns } = bookContentOf(sheets).sheets[0]?.fields ?? {};
            return [frozenRows, frozenColumns];
        };
        expect(fieldsOf({ type: 'rangeBoth', range: { row_focus: 2, column_focus: 1 } })).toEqual([3, 2]);
        expect(fieldsOf({ type: 'row' })).toEqual([1, undefined]);
        expect(fieldsOf({ type: 'rangeRow', range: {} })).toEqual([undefined, undefined]);
        expect(fieldsOf({ type: 'rangeBoth', range: { row_focus: 5000000, column_focus: 2 } })).toEqual([undefined, 3]);
    });

    test('a value that is no scalar is none, and only an error the old state marks is an error', () => {
        const data = JSON.parse(
            '[[{"v":{"a":1},"m":"x"},{"v":"#N/A","ct":{"fa":"@","t":"s"}},{"v":"#N/A","ct":{"fa":"General","t":"e"}},' +
                '{"f":"=1/0","v":"#DIV/0!"},{"v":"#REF!"}]]',
        );
        const sheet = cellsOf(new Workbook(bookContentOf([{ id: 'a', name: 'A', data }]))).sheet('a');
        const read = (column: number) => {
            const value = sheet?.value(0, column);
            return typeof value === 'object' && value !== null ? { error: value.text } : value;
        };
        expect([0, 1, 2, 3, 4].map(read)).toEqual([null, '#N/A', { error: '#N/A' }, { error: '#DIV/0!' }, '#REF!']);
    });

    test('a number format that is no text and a run that is no object are none', () => {
        const data = JSON.parse(
            '[[{"v":2,"ct":{"fa":7}},{"ct":{"t":"inlineStr","s":[{"v":"a","bl":1},null]}},{"ct":{"t":"inlineStr","s":[null]}}]]',
        );
        const sheet = cellsOf(new Workbook(bookContentOf([{ id: 'a', name: 'A', data }]))).sheet('a');
        expect([sheet?.look(0, 0).fa, sheet?.value(0, 0)]).toEqual([undefined, 2]);
        expect([sheet?.content(0, 1)?.s, sheet?.content(0, 2)]).toEqual([[{ v: 'a', bl: 1 }], null]);
    });

    test('a merge that is no object or holds a field as text or a list is dropped, and overlapping ones are kept', () => {
        const merges = JSON.parse(
            '{"b":{"r":0,"c":0,"rs":2,"cs":2},"a":{"r":1,"c":1,"rs":2,"cs":2},"c":{"r":5,"c":0,"rs":1,"cs":2},' +
                '"n":null,"l":{"r":3,"c":0,"rs":1,"cs":[2]}}',
        );
        const mergesOf = (merge: unknown) =>
            bookContentOf([JSON.parse(JSON.stringify({ id: 's', name: 'S', data: [[null]], config: { merge } }))])
                .sheets[0]?.records.merge;
        expect(mergesOf(merges)).toEqual({
            's/a': { rect: [1, 1, 2, 2] },
            's/b': { rect: [0, 0, 1, 1] },
            's/c': { rect: [5, 0, 5, 1] },
        });
        expect(mergesOf('abc')).toEqual({});
    });

    // Two tabs merging at once leave overlapping merges, and one peer op can store any number of them.
    test('8,000 small merges under 8,000 whole-grid ones load as a book at the cost of as many apart', async () => {
        const sheetsOf = (merge: Record<string, MergeCell>) => [
            { id: 's', name: 'S', order: 0, data: [[{ v: 1 }]], config: { merge } },
        ];
        const overlapping = sheetsOf(overlappingMerges(8000));
        const book = loaded(overlapping);
        expect(book.sheet('s')?.records('merge').size).toBe(16000);
        const apart: Record<string, MergeCell> = {};
        for (let i = 0; i < 16000; i += 1) apart[`a${i}`] = { r: i * 3, c: (i * 7) % 16000, rs: 1, cs: 1 };
        // About 1; some 230 when a merge is checked against the ones before it in an index of the grid's tiles.
        const ratio = await costRatio(rounds(5, overlapping), rounds(5, sheetsOf(apart)));
        expect(ratio).toBeLessThan(10);
    });

    // A peer's matrix can hold one wide row and many null rows: the walk costs what the rows hold, not their product.
    test('a 16,384-wide row over 4,000 null rows loads for less than the row holding values, a border on a null row kept', async () => {
        const data = wideMatrix(4000);
        const borderInfo = { '2000_9000': { t: SIDE }, '4000_16383': { b: SIDE }, '4001_0': { t: SIDE } };
        const sheet = loaded([{ id: 's', name: 'S', data, config: { borderInfo } }]);
        const look = (row: number, column: number) => sheet.sheet('s')?.look(row, column);
        expect([look(2000, 9000)?.bdt, look(4000, 16383)?.bdb, look(2001, 9000)?.bdt, look(4001, 0)?.bdt]).toEqual([
            SIDE,
            SIDE,
            undefined,
            undefined,
        ]);
        // About 0.3; past 1 when every column of the wide row is walked down every row.
        const held = [Array.from({ length: 16384 }, (_, column) => ({ v: column })), ...Array(4000).fill(null)];
        const ratio = await costRatio(
            rounds(3, [{ id: 's', name: 'S', data, config: { borderInfo } }]),
            rounds(3, [{ id: 's', name: 'S', data: held, config: { borderInfo } }]),
        );
        expect(ratio).toBeLessThan(1);
    });

    test('the matrix is as wide as its first row, and a cell under a border is one cell', () => {
        const data = JSON.parse('[[{"v":1},null],[{"v":2},{"v":3},{"v":4}]]');
        const borderInfo = { '0_0': { t: SIDE }, '1.5_1': { t: SIDE }, '1_2': { t: SIDE } };
        const content = bookContentOf([{ id: 's', name: 'S', data, config: { borderInfo } }]);
        expect(content.sheets[0]?.cells).toEqual([
            [0, 0, { v: 1 }],
            [1, 0, { v: 2 }],
            [1, 1, { v: 3 }],
        ]);
        const sheet = cellsOf(new Workbook(content)).sheet('s');
        expect([sheet?.look(0, 0).bdt, sheet?.look(1, 1).bdt, sheet?.look(1, 2).bdt]).toEqual([
            SIDE,
            undefined,
            undefined,
        ]);
    });

    test('a filter range, a filter column or its rows in no shape the book holds are dropped', () => {
        const recordsOf = (filterRange: unknown, filter: unknown) =>
            bookContentOf([JSON.parse(JSON.stringify({ id: 'a', name: 'A', data: [[null]], filterRange, filter }))])
                .sheets[0]?.records;
        for (const range of [5, null, { row: 5, column: [0, 1] }, { row: [0, 3], column: null }]) {
            expect(recordsOf(range, {})?.filter).toEqual({});
        }
        const filter = JSON.parse(
            '{"0":null,"1":{"cindex":2.5},"2":{"cindex":1,"rowhidden":{"2":0,"abc":0,"3000000":0,"-1":0},"byCondition":5}}',
        );
        expect(recordsOf({ row: [0, 3], column: [0, 1] }, filter)?.filterColumn).toEqual({
            'a/2': { filter: 'a', column: 1, rows: [[2, 2]] },
        });
    });

    // A peer's write of a whole matrix is checked to be a list, not each of its rows.
    test('a row a peer stored as no list holds no cell or card, as a null row, and keeps its border', () => {
        const side = { style: 1, color: '#000000' };
        const data = JSON.parse('[[{"v":1,"commentCardIds":["c1"]}],5,"str",{"0":{"v":2}}]');
        const sheet: Sheet = { id: 'a', name: 'A', data, config: { borderInfo: { '2_0': { t: side } } } };
        const book = bookOf([sheet]).sheet('a');
        expect([...(book?.values() ?? [])].map(({ r, c }) => [r, c])).toEqual([[0, 0]]);
        expect([book?.comments(0, 0), book?.value(2, 0), book?.value(3, 0)]).toEqual([['c1'], null, null]);
        expect(book?.look(2, 0).bdt).toEqual(side);
    });

    test('comment cards, runs and fonts a peer stored as no list or no text are none', () => {
        const data = JSON.parse(
            '[[{"v":1,"commentCardIds":5},{"ct":{"t":"inlineStr","s":"abc"}},' +
                '{"ct":{"t":"inlineStr","s":[{"v":5,"ff":{}},{"v":"b","ff":"Arial"}]}}]]',
        );
        const content = bookContentOf([{ id: 'a', name: 'A', data }]);
        const sheet = cellsOf(new Workbook(content)).sheet('a');
        expect(content.sheets[0]?.records.comment).toEqual({});
        expect([sheet?.value(0, 1), sheet?.content(0, 2)?.s]).toEqual([null, [{ v: '' }, { v: 'b', ff: 'Arial' }]]);
    });

    test('a default size that is no positive number and a line map that is no object leave the defaults', () => {
        const sheet = JSON.parse(
            '{"id":"a","name":"A","data":[[null]],"defaultRowHeight":"30","defaultColWidth":-5,' +
                '"config":{"rowhidden":"abc","columnlen":[40]}}',
        );
        const [content] = bookContentOf([sheet]).sheets;
        expect([content?.fields.defaultRowHeight, content?.fields.defaultColWidth]).toEqual([undefined, undefined]);
        expect([content?.rows, content?.columns]).toEqual([[], []]);
        const sized = bookContentOf([{ ...sheet, defaultRowHeight: 25 }]).sheets[0];
        expect(sized?.fields.defaultRowHeight).toBe(25);
    });

    // The replay keeps a null row of a sheet a peer added, and the API's exports bridge what it replays.
    test("a null row of a peer's added sheet holds no cell, and the rows past it keep theirs", () => {
        const base: Sheet[] = [{ id: 'a', name: 'A', order: 0, data: [[null]] }];
        const data = JSON.parse('[[{"v":1,"commentCardIds":["c"]},null],null,[null,{"v":2}]]');
        const added = { id: 'b', name: 'B', order: 1, data };
        const sheets = replaySheetsOps(base, [[{ op: 'addSheet', id: 'b', path: [], value: added }]]);
        expect(sheets[1].data?.[1]).toBeNull();
        const sheet = cellsOf(new Workbook(bookContentOf(sheets))).sheet('b');
        expect([sheet?.value(0, 0), sheet?.value(1, 0), sheet?.value(2, 1)]).toEqual([1, null, 2]);
        expect([...(sheet?.records('comment').keys() ?? [])]).toEqual(['c']);
    });
});
