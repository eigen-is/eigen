import { describe, expect, test } from 'bun:test';
import { defaultChartSpec, newChartSpecParts, readChartSpec } from '@workspace/lib/charts';
import type { Op, Sheet } from '@workspace/lib/sheets';
import {
    decodeSheetsSnapshot,
    encodeSheetsSnapshot,
    readSheetsLog,
    readSheetsSnapshotJson,
    sheetsOpLog,
    writeSheetsSnapshot,
} from '@workspace/lib/sheets';
import { decodeOrDefault, replaySheetsOps } from '@workspace/sheet/engine';
import * as Y from 'yjs';
import { addSheetsBatch } from '../../lib/document/sheets';
import { cellLinks } from '../fixtures/cell-links';
import { formatList, formatsOf } from '../fixtures/validations';

// The old state Import… as new tabs still writes, replayed as the old tab replayed it.
function oldSheets(doc: Y.Doc): Sheet[] {
    return replaySheetsOps(decodeOrDefault(readSheetsSnapshotJson(doc)).sheets, readSheetsLog(doc));
}

// As an insert builds the batch from the workbook it read and pushes it.
function append(doc: Y.Doc, snapshotJson: string): void {
    const workbook = {
        snapshot: readSheetsSnapshotJson(doc) ?? null,
        batches: JSON.stringify(sheetsOpLog(doc).toArray()),
    };
    sheetsOpLog(doc).push([addSheetsBatch(workbook, snapshotJson, { cells: 0, text: 0 })]);
}

describe('document/sheets — addSheetsBatch', () => {
    const range = (sheetId: string) => ({
        sheetId,
        row: [0, 2] as [number, number],
        column: [0, 0] as [number, number],
    });
    const spec = {
        ...defaultChartSpec('bar', {
            source: 'range',
            categories: range('sheet-0'),
            series: [{ id: 's-1', name: 'Sum', values: range('sheet-1') }],
        }),
        title: { text: 'Totals' },
    };

    // What a file brings: "Data", whose name the workbook holds, and "Summary", which names it in a formula, a
    // conditional format, a list source, two links and a chart.
    const file: Sheet[] = [
        { id: 'sheet-0', name: 'Data', order: 0, celldata: [{ r: 0, c: 0, v: { v: 5, m: '5' } }], config: {} },
        {
            id: 'sheet-1',
            name: 'Summary',
            order: 1,
            celldata: [
                { r: 0, c: 0, v: { f: '=Data!A1*2', v: 10, m: '10' } },
                { r: 1, c: 0, v: { v: 'Go', m: 'Go', link: { type: 'sheet', address: 'Data' } } },
                { r: 1, c: 1, v: { link: { type: 'cellrange', address: 'Data!B2' } } },
            ],
            config: {},
            conditionalFormats: formatsOf([
                {
                    type: 'default',
                    ranges: [{ row: [0, 0], column: [0, 0] }],
                    format: { textColor: '#ff0000', cellColor: null },
                    conditionName: 'formula',
                    conditionRange: [],
                    conditionValue: ['=A1>Data!A1'],
                },
            ]),
            dataValidations: {
                v1: {
                    ranges: [{ row: [2, 2], column: [0, 0] }],
                    order: 'a0',
                    rule: { type: 'dropdown', type2: '', value1: 'Data!A1:A3', value2: '' },
                },
            },
            charts: {
                c1: { id: 'c1', index: 'a0', x: 0, y: 0, width: 300, height: 200, ...newChartSpecParts(spec) },
            },
        },
    ];

    function workbook(): Y.Doc {
        const doc = new Y.Doc();
        const own: Sheet[] = [
            { id: 'own', name: 'Data', order: 0, celldata: [{ r: 0, c: 0, v: { v: 1 } }], config: {} },
        ];
        doc.getMap('state').set('snapshot', encodeSheetsSnapshot(own, { computed: true }));
        return doc;
    }

    test('a taken name with a ! in it is renamed, and the formula naming it follows', () => {
        const doc = new Y.Doc();
        const own: Sheet[] = [{ id: 'own', name: 'Q1!', order: 0, celldata: [], config: {} }];
        doc.getMap('state').set('snapshot', encodeSheetsSnapshot(own, { computed: true }));
        const imported: Sheet[] = [
            { id: 'a', name: 'Q1!', order: 0, celldata: [{ r: 0, c: 0, v: { v: 5, m: '5' } }], config: {} },
            { id: 'b', name: 'Uses', order: 1, celldata: [{ r: 0, c: 0, v: { f: "='Q1!'!A1", v: 5 } }], config: {} },
        ];
        append(doc, encodeSheetsSnapshot(imported, { computed: true }));
        const { sheets } = { sheets: oldSheets(doc) };
        expect(sheets.map((sheet) => sheet.name)).toEqual(['Q1!', 'Q1!(Copy)', 'Uses']);
        expect(sheets[2].celldata?.[0].v?.f).toBe("='Q1!(Copy)'!A1");
    });

    test("the sheets arrive as one batch of addSheet ops under fresh ids, after the workbook's own", () => {
        const doc = workbook();
        const pending: Op[] = [{ op: 'renameSheet', id: 'own', path: [], value: { name: 'Data' } }];
        doc.getArray('ops').push([pending]);
        const snapshot = doc.getMap('state').get('snapshot');

        append(doc, encodeSheetsSnapshot(file, { computed: true }));

        expect(doc.getMap('state').get('snapshot')).toBe(snapshot);
        const batches = doc.getArray<Op[]>('ops').toArray();
        expect(batches).toHaveLength(2);
        expect(batches[0]).toEqual(pending);
        expect(batches[1].map((op) => op.op)).toEqual(['addSheet', 'addSheet']);
        const ids = batches[1].map((op) => op.id);
        expect(new Set([...ids, 'own', 'sheet-0', 'sheet-1']).size).toBe(5);
        expect(batches[1].map((op) => op.value.id)).toEqual(ids);
        expect(batches[1].map((op) => op.value.order)).toEqual([1, 2]);

        const { sheets } = { sheets: oldSheets(doc) };
        expect(sheets.map((sheet) => sheet.name)).toEqual(['Data', 'Data(Copy)', 'Summary']);
        expect(sheets[0].celldata).toEqual([{ r: 0, c: 0, v: { v: 1 } }]);
    });

    test('every ref the file makes to a renamed sheet follows its new name, and every id ref its new id', () => {
        const doc = workbook();
        append(doc, encodeSheetsSnapshot(file, { computed: true }));
        const { sheets } = { sheets: oldSheets(doc) };
        const [, data, summary] = sheets;
        const cell = (r: number, c: number) => summary.celldata?.find((e) => e.r === r && e.c === c)?.v;

        expect(cell(0, 0)?.f).toBe("='Data(Copy)'!A1*2");
        const rule = formatList(summary.conditionalFormats)[0];
        expect(rule?.type === 'default' && rule.conditionValue).toEqual(["=A1>'Data(Copy)'!A1"]);
        expect(summary.dataValidations?.['v1']?.rule.value1).toBe("'Data(Copy)'!A1:A3");
        expect(cellLinks(summary)).toEqual({
            '1_0': { type: 'sheet', address: 'Data(Copy)' },
            '1_1': { type: 'cellrange', address: "'Data(Copy)'!B2" },
        });
        const stored = summary.charts?.['c1'];
        const chart = stored ? readChartSpec(stored).spec : null;
        expect(chart?.data.source === 'range' && chart.data.categories?.sheetId).toBe(data.id);
        expect(chart?.data.source === 'range' && chart.data.series[0]?.values?.sheetId).toBe(summary.id);
    });

    test('a name the workbook holds in another case is taken, as Excel compares names', () => {
        const doc = workbook();
        append(doc, encodeSheetsSnapshot([{ ...file[0], name: 'DATA' }], { computed: true }));
        const { sheets } = { sheets: oldSheets(doc) };
        expect(sheets.map((sheet) => sheet.name)).toEqual(['Data', 'DATA(Copy)']);
    });

    test('a link to a renamed sheet that spells its name in another case follows the new name', () => {
        const doc = workbook();
        const celldata = [
            ...(file[0].celldata ?? []),
            { r: 0, c: 1, v: { link: { type: 'sheet' as const, address: 'DATA' } } },
        ];
        append(doc, encodeSheetsSnapshot([{ ...file[0], celldata }], { computed: true }));
        const { sheets } = { sheets: oldSheets(doc) };
        expect(cellLinks(sheets[1])).toEqual({ '0_1': { type: 'sheet', address: 'Data(Copy)' } });
    });

    test('a workbook never compacted takes the file beside the default sheet the editor opens on', () => {
        const doc = new Y.Doc();
        append(doc, encodeSheetsSnapshot([{ ...file[0], name: 'Sheet1' }], { computed: true }));
        const { sheets } = { sheets: oldSheets(doc) };
        expect(sheets.map((sheet) => sheet.name)).toEqual(['Sheet1', 'Sheet1(Copy)']);
    });

    test("a name nobody holds is kept, and a ref to a sheet the file doesn't bring stays as written", () => {
        const doc = workbook();
        const json = encodeSheetsSnapshot([{ ...file[1], name: 'Summary' }], { computed: true });
        append(doc, json);
        const [summary] = decodeSheetsSnapshot(json);
        const added = doc.getArray<Op[]>('ops').toArray()[0][0].value;
        expect(added.name).toBe('Summary');
        expect(added.celldata[0].v.f).toBe(summary.celldata?.[0]?.v?.f);
    });
});

describe('document/sheets — a new snapshot', () => {
    test('a replacing import writes its snapshot and empties the log in one update', () => {
        const doc = new Y.Doc();
        writeSheetsSnapshot(doc, encodeSheetsSnapshot([], { computed: true }));
        doc.getArray<Op[]>('ops').push([[{ op: 'replace', path: ['x'], value: 1 }]]);

        let updates = 0;
        doc.on('update', () => updates++);
        const imported = encodeSheetsSnapshot([], { computed: false });
        writeSheetsSnapshot(doc, imported);

        expect(updates).toBe(1);
        expect(readSheetsSnapshotJson(doc)).toBe(imported);
        expect(doc.getArray('ops').length).toBe(0);
        doc.destroy();
    });
});
