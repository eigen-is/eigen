import { describe, expect, test } from 'bun:test';
import { newChartSpecParts, sampleChartSpec } from '../../charts';
import { decodeSheetsSnapshot, encodeSheetsSnapshot, isCurrentSheetsSnapshot } from '../../sheets/snapshot-codec';
import type { Cell, CellWithRowAndCol, Sheet } from '../../sheets/types';

type Envelope = {
    f: string;
    computed: boolean;
    styles: Record<string, unknown>[];
    borders: Record<string, unknown>[];
    sheets: Record<string, unknown>[];
};

const HEADER_STYLE = { bg: '#ff0000', fc: '#ffffff', bl: 1, ff: 'Arial', fs: 12 };

const WORKBOOK: Sheet[] = [
    {
        id: 'sheet-1',
        name: 'Sheet1',
        order: 0,
        row: 40,
        column: 12,
        showGridLines: 1,
        celldata: [
            { r: 0, c: 0, v: { ...HEADER_STYLE, v: 'Total', m: 'Total' } },
            { r: 0, c: 1, v: { ...HEADER_STYLE } },
            { r: 1, c: 0, v: { f: '=SUM(A1:A2)', v: 42, m: '42' } },
            { r: 1, c: 1, v: { v: 1234.5, m: '1,234.50', ct: { fa: '#,##0.00', t: 'n' } } },
            { r: 2, c: 0, v: { v: 7 } },
            { r: 2, c: 1, v: { v: 'plain', m: 'plain' } },
            { r: 2, c: 2, v: { v: 3, m: '3' } },
            { r: 2, c: 3, v: { v: true, m: 'true' } },
            { r: 2, c: 4, v: { v: 5, m: 5 } },
            { r: 3, c: 0, v: null },
            {
                r: 3,
                c: 1,
                v: {
                    v: 'Rich text',
                    m: 'Rich text',
                    ct: { fa: 'General', t: 'inlineStr', s: [{ v: 'Rich', bl: 1, fc: '#123456' }, { v: ' text' }] },
                },
            },
            { r: 4, c: 0, v: { v: 'Merged', m: 'Merged', mc: { r: 4, c: 0, rs: 2, cs: 2 } } },
            { r: 4, c: 1, v: { mc: { r: 4, c: 0 } } },
            { r: 5, c: 0, v: { v: 'link', m: 'link', link: { type: 'webpage', address: 'https://example.com' } } },
            { r: 5, c: 1, v: { v: 'noted', m: 'noted', commentCardIds: ['card-a', 'card-b'] } },
            { r: 6, c: 0, v: { v: 'spilled', m: 'spilled', spl: [[{ v: 1 }]] } as Cell },
            { r: 6, c: 1, v: { v: 'future', m: 'future', futureCellKey: 'kept' } as Cell },
            { r: 7, c: 0, v: { ...HEADER_STYLE, f: '=A1&"!"', v: 'Total!', m: 'Total!' } },
        ],
        config: {
            merge: { '4_0': { r: 4, c: 0, rs: 2, cs: 2 } },
            rowlen: { '0': 30 },
            borderInfo: {
                '0_0': { l: { style: 1, color: '#000000' }, t: { style: 1, color: '#000000' } },
                '1_0': { l: { style: 1, color: '#000000' }, t: { style: 1, color: '#000000' } },
                '2_0': { b: { style: 7, color: '#ff00ff' } },
                '3_3': { s: { style: 1, color: '#ff00ff' } },
            },
        },
        frozen: { type: 'rangeBoth', range: { row_focus: 0, column_focus: 0 } },
        filterRange: { row: [0, 7], column: [0, 4] },
        dataValidations: {
            v1: {
                ranges: [{ row: [2, 2], column: [2, 2] }],
                order: 'a0',
                rule: { type: 'dropdown', type2: '', value1: 'a,b,c', value2: '' },
            },
        },
        conditionalFormats: {
            f1: {
                type: 'default',
                ranges: [{ row: [0, 2], column: [0, 2] }],
                order: 'a0',
                format: { textColor: '#ff0000', cellColor: null },
                conditionName: 'greaterThan',
                conditionValue: [10],
            },
        },
    },
    {
        id: 'sheet-2',
        name: 'Sheet2',
        order: 1,
        celldata: [{ r: 0, c: 0, v: { ...HEADER_STYLE, v: 'b', m: 'b' } }],
        futureSheetKey: 'kept',
    } as Sheet,
];

const BULK_STYLE = { bg: '#a1b2c3', fc: '#ffffff', bl: 1, it: 1, ff: 'Arial', fs: 11, ht: 0, vt: 0, un: 0, cl: 0 };

function bulkSheet(order: number): Sheet {
    const celldata: CellWithRowAndCol[] = [];
    for (let r = 0; r < 1000; r++) {
        celldata.push({ r, c: 0, v: { ...BULK_STYLE, v: r, m: String(r) } });
    }
    return { id: `bulk-${order}`, name: `Bulk${order}`, order, celldata };
}

const BULK: Sheet[] = [bulkSheet(0), bulkSheet(1), bulkSheet(2)];

describe('encodeSheetsSnapshot / decodeSheetsSnapshot', () => {
    test('v2 envelope leads with the format tag', () => {
        const encoded = encodeSheetsSnapshot(WORKBOOK, { computed: true });
        expect(encoded.startsWith('{"f":"eigensheets/2"')).toBe(true);
        expect((JSON.parse(encoded) as Envelope).computed).toBe(true);
    });

    test('round-trips every cell, border and sheet branch (only empty maps are added)', () => {
        const decoded = decodeSheetsSnapshot(encodeSheetsSnapshot(WORKBOOK, { computed: true }));
        expect(decoded.map(({ images: _images, charts: _charts, ...sheet }) => sheet)).toEqual(
            WORKBOOK.map((sheet) => ({ conditionalFormats: {}, dataValidations: {}, ...sheet })),
        );
    });

    test('repeated style and border payloads are interned once', () => {
        const envelope = JSON.parse(encodeSheetsSnapshot(WORKBOOK, { computed: true })) as Envelope;
        // HEADER_STYLE is shared by four cells across both sheets, the thin black
        // border by two borderInfo cells.
        expect(envelope.styles.filter((style) => style['bg'] === '#ff0000')).toHaveLength(1);
        expect(envelope.borders).toHaveLength(3);
    });

    test("a sheet's row and column are at least the dense grid's, so a stale smaller size truncates nothing", () => {
        const data: (Cell | null)[][] = Array.from({ length: 14 }, () => [null, null, null, null, null]);
        data[11][0] = { v: 'last cell', m: 'last cell' };
        const grown: Sheet = { id: 's', name: 'S', row: 12, column: 4, data };
        const kept: Sheet = { id: 't', name: 'T', row: 200, column: 30, data: [[{ v: 1, m: '1' }]] };
        const decoded = decodeSheetsSnapshot(encodeSheetsSnapshot([grown, kept], { computed: true }));
        expect(decoded.map(({ row, column }) => ({ row, column }))).toEqual([
            { row: 14, column: 5 },
            { row: 200, column: 30 },
        ]);
    });

    test('one shared style across 3000 cells is serialized once', () => {
        const encoded = encodeSheetsSnapshot(BULK, { computed: true });
        expect(encoded.split('#a1b2c3')).toHaveLength(2);
        const decoded = decodeSheetsSnapshot(encoded);
        expect(decoded.map(({ images: _images, charts: _charts, ...sheet }) => sheet)).toEqual(
            BULK.map((sheet) => ({ conditionalFormats: {}, dataValidations: {}, ...sheet })),
        );
    });

    test('dictionary encoding shrinks a style-heavy workbook at least 5x', () => {
        const encoded = encodeSheetsSnapshot(BULK, { computed: true });
        expect(encoded.length * 5).toBeLessThan(JSON.stringify(BULK).length);
    });

    test('empty workbook, empty sheet and sheet without celldata', () => {
        expect(decodeSheetsSnapshot(encodeSheetsSnapshot([], { computed: true }))).toEqual([]);
        const sheets: Sheet[] = [
            { id: 'sheet-1', name: 'Sheet1', order: 0, celldata: [] },
            { id: 'sheet-2', name: 'Sheet2', order: 1 },
        ];
        const decoded = decodeSheetsSnapshot(encodeSheetsSnapshot(sheets, { computed: true }));
        expect(decoded[0]).toEqual({
            id: 'sheet-1',
            name: 'Sheet1',
            order: 0,
            celldata: [],
            images: {},
            charts: {},
            conditionalFormats: {},
            dataValidations: {},
        });
        expect(decoded[1]).toEqual({
            id: 'sheet-2',
            name: 'Sheet2',
            order: 1,
            images: {},
            charts: {},
            conditionalFormats: {},
            dataValidations: {},
        });
    });

    test('an empty config survives the round-trip so config ops still resolve', () => {
        // Every fresh sheet carries `config: {}`; dropping it makes a later
        // `config.merge.0_0` op unreplayable.
        const sheets: Sheet[] = [{ id: 'sheet-1', name: 'Sheet1', order: 0, celldata: [], config: {} }];
        expect(decodeSheetsSnapshot(encodeSheetsSnapshot(sheets, { computed: false }))).toEqual(
            sheets.map((sheet) => ({ ...sheet, images: {}, charts: {}, conditionalFormats: {}, dataValidations: {} })),
        );
    });

    test('decoded cells sharing a style do not share nested object identity', () => {
        const ct = { fa: 'General', t: 'n', s: [{ v: 'run', fc: '#ff0000' }] };
        const sheets: Sheet[] = [
            {
                id: 'sheet-1',
                name: 'Sheet1',
                order: 0,
                celldata: [
                    { r: 0, c: 0, v: { v: 1, m: '1', ct } },
                    { r: 0, c: 1, v: { v: 2, m: '2', ct } },
                ],
            } as Sheet,
        ];
        const decoded = decodeSheetsSnapshot(encodeSheetsSnapshot(sheets, { computed: true }));
        const [a, b] = decoded[0].celldata!.map((cell) => cell.v as { ct: typeof ct });
        expect(a.ct).toEqual(ct);
        expect(a.ct).not.toBe(b.ct);
        expect(a.ct.s).not.toBe(b.ct.s);
        a.ct.fa = 'mutated';
        expect(b.ct.fa).toBe('General');
    });

    test('decoded borders sharing a dict entry do not share side-object identity', () => {
        const side = { l: { style: 1, color: '#000000' }, t: { style: 1, color: '#000000' } };
        const sheets: Sheet[] = [
            {
                id: 'sheet-1',
                name: 'Sheet1',
                order: 0,
                celldata: [],
                config: { borderInfo: { '0_0': side, '1_0': side } },
            } as Sheet,
        ];
        const decoded = decodeSheetsSnapshot(encodeSheetsSnapshot(sheets, { computed: true }));
        const borderInfo = decoded[0].config!.borderInfo!;
        const [a, b] = [borderInfo['0_0'], borderInfo['1_0']];
        expect(a.l).toEqual({ style: 1, color: '#000000' });
        expect(a.l).not.toBe(b.l);
        a.l!.style = 13;
        expect(b.l!.style).toBe(1);
    });

    test('an empty borderInfo map round-trips as an empty map', () => {
        // N1 materializes the config collections on every base; the codec must not
        // turn a present-but-empty map into an absent key (or the reverse).
        const sheets: Sheet[] = [{ id: 'sheet-1', name: 'Sheet1', order: 0, celldata: [], config: { borderInfo: {} } }];
        const encoded = encodeSheetsSnapshot(sheets, { computed: false });
        expect(decodeSheetsSnapshot(encoded)).toEqual(
            sheets.map((sheet) => ({ ...sheet, images: {}, charts: {}, conditionalFormats: {}, dataValidations: {} })),
        );
    });

    test('floating images round-trip on the wire as a map keyed by id', () => {
        const images = {
            img1: { id: 'img1', index: 'a0', mediaName: 'chart.png', x: 120, y: 40, width: 200, height: 150 },
            img2: { id: 'img2', index: 'a1', mediaName: 'logo.svg', x: 0, y: 0, width: 64, height: 64, angle: 30 },
        };
        const sheets: Sheet[] = [{ id: 'sheet-1', name: 'Sheet1', order: 0, celldata: [], images }];
        const encoded = encodeSheetsSnapshot(sheets, { computed: true });
        expect((JSON.parse(encoded) as Envelope).sheets[0]!['images']).toEqual(images);
        expect(decodeSheetsSnapshot(encoded)[0].images).toEqual(images);
    });

    test('a snapshot without images decodes to an empty map, and an empty map is not stored', () => {
        const sheets: Sheet[] = [{ id: 'sheet-1', name: 'Sheet1', order: 0, celldata: [], images: {} }];
        const encoded = encodeSheetsSnapshot(sheets, { computed: true });
        expect(encoded).not.toContain('"images":');
        expect(decodeSheetsSnapshot(encoded)[0].images).toEqual({});
    });

    // Sheets keep no backward compatibility: a workbook saved before images became a map opens without them.
    test("an older snapshot's images array decodes as no images", () => {
        const envelope = JSON.parse(encodeSheetsSnapshot(WORKBOOK, { computed: true })) as Envelope;
        envelope.sheets[0]!['images'] = [{ id: 'img_1', mediaName: 'chart.png', x: 0, y: 0, width: 10, height: 10 }];
        expect(decodeSheetsSnapshot(JSON.stringify(envelope))[0].images).toEqual({});
    });

    test('floating charts round-trip on the wire', () => {
        const charts = {
            c1: {
                id: 'c1',
                index: 'a0',
                x: 120,
                y: 40,
                width: 480,
                height: 300,
                ...newChartSpecParts(sampleChartSpec('column')),
            },
        };
        const sheets: Sheet[] = [{ id: 'sheet-1', name: 'Sheet1', order: 0, celldata: [], charts }];
        const encoded = encodeSheetsSnapshot(sheets, { computed: true });
        expect((JSON.parse(encoded) as Envelope).sheets[0]!['charts']).toEqual(charts);
        expect(decodeSheetsSnapshot(encoded)[0].charts).toEqual(charts);
    });

    test('a snapshot without charts decodes to an empty map, and an empty map is not stored', () => {
        const sheets: Sheet[] = [{ id: 'sheet-1', name: 'Sheet1', order: 0, celldata: [], charts: {} }];
        const encoded = encodeSheetsSnapshot(sheets, { computed: true });
        expect(encoded).not.toContain('"charts":');
        expect(decodeSheetsSnapshot(encoded)[0].charts).toEqual({});
    });

    test('a charts value that is no map decodes as no charts', () => {
        const envelope = JSON.parse(encodeSheetsSnapshot(WORKBOOK, { computed: true })) as Envelope;
        envelope.sheets[0]!['charts'] = 'forged';
        envelope.sheets[1]!['charts'] = ['forged'];
        const decoded = decodeSheetsSnapshot(JSON.stringify(envelope));
        expect(decoded.map((sheet) => sheet.charts)).toEqual([{}, {}]);
    });

    test('validation rules round-trip on the wire as a map keyed by id', () => {
        const dataValidations = {
            v1: {
                ranges: [
                    { row: [0, 1048575], column: [1, 1] },
                    { row: [2, 4], column: [3, 5] },
                ],
                order: 'a0',
                rule: { type: 'dropdown', type2: '', value1: 'a,b', value2: '' },
            },
            v2: {
                ranges: [{ row: [0, 0], column: [0, 0] }],
                order: 'a1',
                rule: { type: 'checkbox', type2: '', value1: 'TRUE', value2: 'FALSE' },
            },
        };
        const sheets: Sheet[] = [{ id: 'sheet-1', name: 'Sheet1', order: 0, celldata: [], dataValidations }];
        const encoded = encodeSheetsSnapshot(sheets, { computed: true });
        expect((JSON.parse(encoded) as Envelope).sheets[0]!['dataValidations']).toEqual(dataValidations);
        expect(decodeSheetsSnapshot(encoded)[0].dataValidations).toEqual(dataValidations);
    });

    test('a snapshot without validation rules decodes to an empty map, and an empty map is not stored', () => {
        const sheets: Sheet[] = [{ id: 'sheet-1', name: 'Sheet1', order: 0, celldata: [], dataValidations: {} }];
        const encoded = encodeSheetsSnapshot(sheets, { computed: true });
        expect(encoded).not.toContain('"dataValidations":');
        expect(decodeSheetsSnapshot(encoded)[0].dataValidations).toEqual({});
    });

    test('a validation rule that is not well formed is left out', () => {
        const rule = { type: 'dropdown', type2: '', value1: 'a', value2: '' };
        const envelope = JSON.parse(encodeSheetsSnapshot(WORKBOOK, { computed: true })) as Envelope;
        envelope.sheets[0]!['dataValidations'] = {
            kept: { ranges: [{ row: [0, 0], column: [0, 0] }], order: 'a0', rule },
            noRanges: { ranges: [], order: 'a0', rule },
            pastTheGrid: { ranges: [{ row: [0, 1048576], column: [0, 0] }], order: 'a0', rule },
            backwards: { ranges: [{ row: [3, 2], column: [0, 0] }], order: 'a0', rule },
            noRule: { ranges: [{ row: [0, 0], column: [0, 0] }], order: 'a0' },
            badValue: { ranges: [{ row: [0, 0], column: [0, 0] }], order: 'a0', rule: { ...rule, value1: 1 } },
        };
        envelope.sheets[1]!['dataValidations'] = ['forged'];
        const decoded = decodeSheetsSnapshot(JSON.stringify(envelope));
        expect(decoded.map((sheet) => Object.keys(sheet.dataValidations ?? {}))).toEqual([['kept'], []]);
    });

    // No reader converts what an older build stored: a list of conditional formats, and validation rules without an
    // order key.
    test("an older build's conditional formats and validation rules are not read", () => {
        const rule = { type: 'dropdown', type2: '', value1: 'a', value2: '' };
        const envelope = JSON.parse(encodeSheetsSnapshot(WORKBOOK, { computed: true })) as Envelope;
        envelope.sheets[0]!['conditionalFormatRules'] = [
            { type: 'default', cellrange: [{ row: [0, 0], column: [0, 0] }], format: {}, conditionValue: [1] },
        ];
        envelope.sheets[0]!['conditionalFormats'] = undefined;
        envelope.sheets[0]!['dataValidations'] = { old: { ranges: [{ row: [0, 0], column: [0, 0] }], rule } };
        const [decoded] = decodeSheetsSnapshot(JSON.stringify(envelope));
        expect(decoded.conditionalFormats).toEqual({});
        expect(decoded.dataValidations).toEqual({});
    });

    test('conditional formats round-trip as a map keyed by id, and one that is not well formed is left out', () => {
        const kept = WORKBOOK[0].conditionalFormats?.['f1'];
        const envelope = JSON.parse(encodeSheetsSnapshot(WORKBOOK, { computed: true })) as Envelope;
        expect(envelope.sheets[0]!['conditionalFormats']).toEqual({ f1: kept });
        envelope.sheets[0]!['conditionalFormats'] = { f1: kept, noOrder: { ...kept, order: 5 }, list: [kept] };
        envelope.sheets[1]!['conditionalFormats'] = [kept];
        const decoded = decodeSheetsSnapshot(JSON.stringify(envelope));
        expect(decoded.map((sheet) => Object.keys(sheet.conditionalFormats ?? {}))).toEqual([['f1'], []]);
    });

    test("a sheet's default column width and row height round-trip", () => {
        const sheets: Sheet[] = [{ id: 's', name: 'S', defaultColWidth: 64, defaultRowHeight: 17 }];
        const [decoded] = decodeSheetsSnapshot(encodeSheetsSnapshot(sheets, { computed: true }));
        expect(decoded).toMatchObject({ defaultColWidth: 64, defaultRowHeight: 17 });
    });

    test('an empty cell object survives as {} rather than collapsing to null', () => {
        // An op patch recorded against the {} cell (['data', r, c, 'v']) must still
        // resolve through it after a round-trip; a null parent rolls back the batch.
        const sheets: Sheet[] = [
            { id: 'sheet-1', name: 'Sheet1', order: 0, celldata: [{ r: 0, c: 0, v: {} }] } as Sheet,
        ];
        const decoded = decodeSheetsSnapshot(encodeSheetsSnapshot(sheets, { computed: true }));
        expect(decoded[0].celldata![0].v).toEqual({});
        expect(decoded[0].celldata![0].v).not.toBeNull();
    });

    test('unknown envelope format throws instead of decoding garbage', () => {
        expect(() => decodeSheetsSnapshot('{"f":"eigensheets/99","sheets":[]}')).toThrow(
            'Unknown sheets snapshot format',
        );
        expect(() => decodeSheetsSnapshot('{"foo":1}')).toThrow('Unknown sheets snapshot format');
    });

    test('the format probe tells the current encoding from an older or a future one without decoding', () => {
        expect(isCurrentSheetsSnapshot(encodeSheetsSnapshot(WORKBOOK, { computed: true }))).toBe(true);
        expect(isCurrentSheetsSnapshot(JSON.stringify(WORKBOOK))).toBe(false);
        expect(isCurrentSheetsSnapshot('{"f":"eigensheets/99","sheets":[]}')).toBe(false);
    });

    test('a border entry that is not a [row, col, index] tuple throws the same error', () => {
        const envelope = JSON.parse(encodeSheetsSnapshot(WORKBOOK, { computed: true })) as Envelope;
        envelope.sheets[0]!['borderCells'] = [{}];
        expect(() => decodeSheetsSnapshot(JSON.stringify(envelope))).toThrow('Unknown sheets snapshot format');
    });

    test('a borderCells index past the borders dictionary throws the same error', () => {
        const envelope = JSON.parse(encodeSheetsSnapshot(WORKBOOK, { computed: true })) as Envelope;
        envelope.sheets[0]!['borderCells'] = [[0, 0, 999]];
        expect(() => decodeSheetsSnapshot(JSON.stringify(envelope))).toThrow('Unknown sheets snapshot format');
    });

    test('a cell style index past the styles dictionary throws the same error', () => {
        const envelope = JSON.parse(encodeSheetsSnapshot(WORKBOOK, { computed: true })) as Envelope;
        envelope.sheets[0]!['cells'] = [[0, 0, 999]];
        expect(() => decodeSheetsSnapshot(JSON.stringify(envelope))).toThrow('Unknown sheets snapshot format');
    });

    // A row or column op walks every merge line by line, so a stored merge off the grid would freeze every reader.
    test.each<unknown>([
        { r: {}, c: 0, rs: 1, cs: 1 },
        { r: 0, c: 0, rs: 1e300, cs: 1 },
        { r: 0, c: 0, rs: [1], cs: 1 },
        { r: 3, c: 0, rs: 0, cs: 1 },
        { r: 0, c: 16383, rs: 1, cs: 2 },
        5,
    ])('a merge off the grid, %p, throws the same error', (merge) => {
        const envelope = JSON.parse(encodeSheetsSnapshot(WORKBOOK, { computed: true })) as Envelope;
        envelope.sheets[0]!['config'] = { merge: { '0_0': merge } };
        expect(() => decodeSheetsSnapshot(JSON.stringify(envelope))).toThrow('Unknown sheets snapshot format');
        for (const merges of [5, null]) {
            envelope.sheets[0]!['config'] = { merge: merges };
            expect(() => decodeSheetsSnapshot(JSON.stringify(envelope))).toThrow('Unknown sheets snapshot format');
        }
    });

    test('a merge on the grid, to its last line, decodes', () => {
        const envelope = JSON.parse(encodeSheetsSnapshot(WORKBOOK, { computed: true })) as Envelope;
        const merge = { '1048574_16382': { r: 1048574, c: 16382, rs: 2, cs: 2 } };
        envelope.sheets[0]!['config'] = { merge };
        expect(decodeSheetsSnapshot(JSON.stringify(envelope))[0]?.config?.merge).toEqual(merge);
    });

    // Every reader builds a sheet's matrix at its size and out to its farthest cell, so a snapshot that names a grid
    // past what a sheet may hold would cost every open its memory.
    test.each([
        ['a row count past the grid', { row: 4294967296 }],
        ['a column count past the grid', { column: 16385 }],
        ['a row and a column count that fit only apart', { row: 1048576, column: 16384 }],
        ['a count that is no whole number', { row: 'many' }],
        ['a cell far down a wide sheet', { column: 16384, cells: [[1048575, 0, -1, 1]] }],
        ['a cell at a row that is no index', { cells: [[-1, 0, -1, 1]] }],
        ['a cell at a column that is no index', { cells: [[0, 'x', -1, 1]] }],
    ])('%s throws the same error', (_name, forged) => {
        const envelope = JSON.parse(encodeSheetsSnapshot(WORKBOOK, { computed: true })) as Envelope;
        Object.assign(envelope.sheets[0]!, forged);
        expect(() => decodeSheetsSnapshot(JSON.stringify(envelope))).toThrow('Unknown sheets snapshot format');
    });

    test("a sheet as large as Excel's tallest or widest decodes", () => {
        const tall: Sheet = { id: 'tall', name: 'Tall', row: 1048576, celldata: [{ r: 1048575, c: 25, v: { v: 1 } }] };
        const wide: Sheet = { id: 'wide', name: 'Wide', column: 16384, celldata: [{ r: 99, c: 16383, v: { v: 1 } }] };
        const decoded = decodeSheetsSnapshot(encodeSheetsSnapshot([tall, wide], { computed: true }));
        expect(decoded.map(({ row, column }) => [row, column])).toEqual([
            [1048576, undefined],
            [undefined, 16384],
        ]);
    });

    test('a sheet without an id throws the same error, as no reader could agree on one', () => {
        const envelope = JSON.parse(encodeSheetsSnapshot(WORKBOOK, { computed: true })) as Envelope;
        delete envelope.sheets[0]!['id'];
        expect(() => decodeSheetsSnapshot(JSON.stringify(envelope))).toThrow('Unknown sheets snapshot format');
    });

    test('a second sheet of one id throws the same error', () => {
        const encoded = encodeSheetsSnapshot(
            [
                { id: 'same', name: 'One' },
                { id: 'same', name: 'Two' },
            ],
            { computed: true },
        );
        expect(() => decodeSheetsSnapshot(encoded)).toThrow('Unknown sheets snapshot format');
    });

    test('a v1 snapshot (plain Sheet[] JSON) throws instead of decoding', () => {
        // No legacy reading anywhere: the editor opens such a doc read-only on defaults
        // (use-sheet.ts loadedRef) and never persists over it.
        const legacy = JSON.stringify([{ id: 'sheet-1', name: 'Sheet1', order: 0, config: {}, celldata: [] }]);
        expect(() => decodeSheetsSnapshot(legacy)).toThrow('Unknown sheets snapshot format');
        expect(() => decodeSheetsSnapshot(`\n  ${legacy}`)).toThrow('Unknown sheets snapshot format');
    });

    test('encoding is byte-stable for a fixed workbook', async () => {
        // Byte stability is what the import golden in document-transform.test.ts pins
        // end-to-end; this local pin makes a codec-side drift fail fast. Moving it is
        // an intentional format change.
        const encoded = encodeSheetsSnapshot(WORKBOOK, { computed: true });
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(encoded));
        const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
        expect(hex).toBe('c3b6f74e29c6e8b68a8e2b02efdd813b1181fcdcba8659d774aa780a21960a8b');
    });

    test('a link stays out of the style dictionary, so cells of one look share an entry', () => {
        const cell = (i: number): Cell => ({
            v: 'x',
            m: 'x',
            un: 1,
            link: { type: 'webpage', address: `https://e/${i}` },
        });
        const celldata = [0, 1, 2].map((r) => ({ r, c: 0, v: cell(r) }));
        const sheets: Sheet[] = [{ id: 's', name: 'S', celldata }];
        const encoded = encodeSheetsSnapshot(sheets, { computed: true });
        expect(JSON.parse(encoded).styles).toHaveLength(1);
        expect(decodeSheetsSnapshot(encoded)[0].celldata?.map(({ v }) => v)).toEqual(celldata.map(({ v }) => v));
    });

    test('data never reaches the snapshot', () => {
        const sheets: Sheet[] = [
            {
                id: 'sheet-1',
                name: 'Sheet1',
                order: 0,
                celldata: [{ r: 0, c: 0, v: { v: 1, m: '1' } }],
                data: [[{ v: 1, m: '1' }]],
            },
        ];
        const encoded = encodeSheetsSnapshot(sheets, { computed: true });
        expect(encoded).not.toContain('"data":');
        const decoded = decodeSheetsSnapshot(encoded);
        expect(decoded[0].data).toBeUndefined();
    });

    test('a dense `data` matrix is folded into cells and outranks a stale celldata', () => {
        // The editor flushes `data` with `celldata` left at its pre-edit state.
        const sheets: Sheet[] = [
            {
                id: 'sheet-1',
                name: 'Sheet1',
                order: 0,
                celldata: [{ r: 0, c: 0, v: { v: 'stale', m: 'stale' } }],
                data: [
                    [{ v: 'edited', m: 'edited' }, null],
                    [null, { ...HEADER_STYLE, f: '=A1', v: 'edited', m: 'edited' }],
                ],
            } as Sheet,
        ];
        const decoded = decodeSheetsSnapshot(encodeSheetsSnapshot(sheets, { computed: true }));
        expect(decoded[0].celldata).toEqual([
            { r: 0, c: 0, v: { v: 'edited', m: 'edited' } },
            { r: 1, c: 1, v: { ...HEADER_STYLE, f: '=A1', v: 'edited', m: 'edited' } },
        ]);
    });
});
