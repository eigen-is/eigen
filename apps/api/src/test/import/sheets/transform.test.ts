import { describe, expect, spyOn, test } from 'bun:test';
import { MOST_TEXT } from '@workspace/formula/text';
import { decodeBook, encodeBook } from '@workspace/lib/sheets/book-codec';
import { readBatch } from '@workspace/lib/sheets/ops-validate';
import type { ListedBook } from '@workspace/lib/test/sheet-runs';
import { listedBook, sheetAdd } from '@workspace/lib/test/sheet-runs';
import { engineBook, loadBook } from '@workspace/sheet/engine';
import { workbookOf } from '../../../../../../packages/sheet/src/test/book';
import { ZipReader } from '../../../lib/core/zip';
import type { SheetsImportJob, SheetsInsertJob } from '../../../lib/document/transform/protocol';
import { toTransferableBuffer } from '../../../lib/document/transform/protocol';
import { importXlsxBook, insertXlsxBatch } from '../../../lib/import/sheets/transform';
import { lookAt } from '../../fixtures/imported-sheets';
import { PIXEL_PNG } from '../../fixtures/pptx';
import { build, stored } from '../../fixtures/raw-zip';
import { exportXlsx, rowsXml, styleSheet, xlsxFixture } from '../../fixtures/xlsx';
import { present } from '../../wait-test-helpers';

const JOB: SheetsImportJob = {
    kind: 'import',
    sourceFormat: 'xlsx',
    targetType: 'eigensheets',
    maxMediaBytes: 35 * 1024 * 1024,
    current: undefined,
};
const later = () => Date.now() + 60_000;
const file = (data: string, name = 'Sheet1') => toTransferableBuffer(xlsxFixture({ sheets: [{ name, data }] }));
function bookOf(snapshot: ArrayBuffer): ListedBook | null {
    const book = decodeBook(new TextDecoder().decode(snapshot));
    return book && listedBook(book);
}

function thrownBy(read: () => unknown): unknown {
    try {
        read();
    } catch (error) {
        return error;
    }
    throw new Error('expected a throw');
}

// What reading the workbook throws: a slip is a file the reader can't read, an out-of-memory the transform process's.
describe('a throw reading the xlsx', () => {
    const xlsx = toTransferableBuffer(build([stored('[Content_Types].xml', '<Types/>')]));

    test.each([
        ['a slip', new TypeError('slip'), { status: 400, message: 'Not a valid xlsx file' }],
        ['a RangeError of its own', new RangeError('Invalid array length'), { status: 400 }],
        ['a stack the file outgrew', new RangeError('Maximum call stack size exceeded.'), { status: 413 }],
    ])('%s is refused', (_name, thrown, refusal) => {
        const read = spyOn(ZipReader.prototype, 'read').mockImplementationOnce(() => {
            throw thrown;
        });
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        try {
            expect(thrownBy(() => importXlsxBook(xlsx, JOB, later()))).toMatchObject(refusal);
        } finally {
            read.mockRestore();
            warn.mockRestore();
        }
    });

    test('an out-of-memory passes through as it is', () => {
        const outOfMemory = new RangeError('Out of memory');
        const read = spyOn(ZipReader.prototype, 'read').mockImplementationOnce(() => {
            throw outOfMemory;
        });
        try {
            expect(thrownBy(() => importXlsxBook(xlsx, JOB, later()))).toBe(outOfMemory);
        } finally {
            read.mockRestore();
        }
    });
});

describe('a replacing import', () => {
    test('is a book every reader loads, its formulas computed once, a rich cell read through its runs', () => {
        const xlsx = file(
            '<row r="1"><c r="A1" t="inlineStr"><is><r><rPr><b/></rPr><t>Rich</t></r><r><t> text</t></r></is></c><c r="B1" t="str"><f>A1&amp;"!"</f><v>stale</v></c></row>',
        );
        const book = bookOf(importXlsxBook(xlsx, JOB, later()).snapshotJson);
        expect(book?.computed).toBe(true);
        expect(book?.sheets[0].cells).toEqual([
            [0, 0, { s: [{ v: 'Rich', bl: 1 }, { v: ' text' }] }],
            [0, 1, { f: '=RC[-1]&"!"', v: 'Rich text!' }],
        ]);
    });

    // Every batch written on the book it replaces is of the old generation, so every reader skips it.
    test('is one generation past the book it replaces, or the first in a new document', () => {
        const generation = (current: string | undefined) =>
            bookOf(importXlsxBook(file(rowsXml([['A1', 1]])), { ...JOB, current }, later()).snapshotJson)?.g;
        expect(generation(undefined)).toBe(1);
        expect(generation(encodeBook({ ...workbookOf({ id: 'old' }).content(), g: 4 }))).toBe(5);
        // A snapshot no book loads from is replaced as none.
        expect(generation('{"v":2}')).toBe(1);
    });

    // A few cells far down their columns: the book holds each column to its last cell, so they weigh what they reach.
    test('a book past the value slots is too many cells', () => {
        const far = (columns: string[]) =>
            file(rowsXml(columns.map((column): [string, number] => [`${column}1000000`, 1])));
        expect(
            bookOf(importXlsxBook(far(['A', 'B', 'C', 'D']), JOB, later()).snapshotJson)?.sheets[0].cells,
        ).toHaveLength(4);
        expect(thrownBy(() => importXlsxBook(far(['A', 'B', 'C', 'D', 'E']), JOB, later()))).toMatchObject({
            status: 413,
            message: 'Spreadsheet has too many cells',
        });
    });

    // A band's run and the plain band after the last styled column end where the grid does.
    test("a look on the grid's last row and column loads", () => {
        const styles = styleSheet({
            fills: ['<fill><patternFill patternType="solid"><fgColor rgb="FFFF0000"/></patternFill></fill>'],
            xfs: ['<xf fillId="2"/>'],
        });
        const xlsx = toTransferableBuffer(
            xlsxFixture({
                styles,
                sheets: [
                    {
                        data: rowsXml([
                            ['A1048576', 1, 1],
                            ['XFD1', 1, 1],
                        ]),
                    },
                ],
            }),
        );
        const [sheet] = bookOf(importXlsxBook(xlsx, JOB, later()).snapshotJson)?.sheets ?? [];
        expect([lookAt(sheet, 'A1048576').bg, lookAt(sheet, 'XFD1').bg, lookAt(sheet, 'B2').bg]).toEqual([
            '#FF0000',
            '#FF0000',
            undefined,
        ]);
    });

    test('holds the hidden lines, borders, merges and rules the reader read', () => {
        const xlsx = toTransferableBuffer(
            xlsxFixture({
                styles: styleSheet({
                    borders: [
                        '<border><left style="thin"><color rgb="FFFF0000"/></left><right/><top/><bottom/><diagonal/></border>',
                    ],
                    xfs: ['<xf numFmtId="0" fontId="0" fillId="0" borderId="1"/>'],
                    dxfs: ['<dxf><font><color rgb="FF0000FF"/></font></dxf>'],
                }),
                sheets: [
                    {
                        before: '<cols><col min="3" max="4" width="9" hidden="1" customWidth="1"/></cols>',
                        data: rowsXml(
                            [
                                ['A1', 'Title', 1],
                                ['A2', 5],
                            ],
                            { 2: 'hidden="1"' },
                        ),
                        after: '<mergeCells><mergeCell ref="A1:B1"/></mergeCells><conditionalFormatting sqref="A2:A4"><cfRule type="cellIs" dxfId="0" priority="1" operator="greaterThan"><formula>3</formula></cfRule></conditionalFormatting><dataValidations><dataValidation type="list" sqref="A5"><formula1>"Yes,No"</formula1></dataValidation></dataValidations>',
                    },
                ],
            }),
        );
        const [sheet] = bookOf(importXlsxBook(xlsx, JOB, later()).snapshotJson)?.sheets ?? [];
        expect(sheet.columns).toEqual([[[2, 3], { size: 63, hidden: 1 }]]);
        expect(sheet.rows).toEqual([[[1, 1], { hidden: 1 }]]);
        expect(lookAt(sheet, 'A1').bdl).toEqual({ style: 1, color: '#FF0000' });
        expect(sheet.records).toEqual({
            merge: { 'sheet-0/0_0': { rect: [0, 0, 0, 1] } },
            conditionalFormat: {
                'sheet-0/format-1': {
                    type: 'default',
                    order: 'a0',
                    ranges: [[1, 0, 3, 0]],
                    format: { textColor: '#0000FF', cellColor: null },
                    conditionName: 'greaterThan',
                    conditionValue: ['3'],
                },
            },
            validation: {
                'sheet-0/validation-1': {
                    order: 'a0',
                    ranges: [[4, 0, 4, 0]],
                    rule: {
                        type: 'dropdown',
                        type2: '',
                        value1: 'Yes,No',
                        value2: '',
                        prohibitInput: false,
                        hintShow: false,
                        hintValue: '',
                    },
                },
            },
        });
    });

    // The pictures cross back beside the snapshot, each the file an image names, for the main thread to write.
    test('brings back the media its images name', () => {
        const image = { index: 'a0', x: 10, y: 10, width: 40, height: 30, mediaName: 'photo.png' };
        const media = [{ name: 'photo.png', contentType: 'image/png', data: toTransferableBuffer(PIXEL_PNG) }];
        const xlsx = exportXlsx(engineBook(workbookOf({ name: 'Pictures', records: { image: { photo: image } } })), {
            media,
        });
        const { snapshotJson, images } = importXlsxBook(toTransferableBuffer(xlsx), JOB, later());
        const names = Object.values(bookOf(snapshotJson)?.sheets[0].records.image ?? {}).map(
            (record) => record.mediaName,
        );
        expect(images.map(({ name, contentType, data }) => [name, contentType, [...new Uint8Array(data)]])).toEqual([
            [names[0], 'image/png', [...PIXEL_PNG]],
        ]);
        expect(images[0].data).toBeInstanceOf(ArrayBuffer);
    });
});

describe('an inserting import', () => {
    const open = (...specs: Parameters<typeof workbookOf>) => ({
        snapshot: encodeBook({ ...workbookOf(...specs).content(), g: 3, now: 45_000.5, seed: 7 }),
        entries: [],
    });
    const insert = (data: ArrayBuffer, workbook: SheetsInsertJob['workbook']) => {
        return present(
            readBatch(new TextDecoder().decode(insertXlsxBatch(data, { ...JOB, workbook }).batch)),
            'the batch',
        );
    };
    const addOf = (batch: ReturnType<typeof insert>) => {
        const [op] = batch.ops;
        if (batch.ops.length !== 1 || op.kind !== 'sheet' || !('add' in op)) throw new Error('no add');
        return op;
    };
    const added = (batch: ReturnType<typeof insert>) => addOf(batch).add;

    test("is one batch of one sheet op in the workbook's generation and clock, the tabs after its last", () => {
        const workbook = open({ id: 's1', name: 'Data' }, { id: 's2', name: 'Notes' });
        const batch = insert(file(rowsXml([['A1', 2]]), 'Data'), workbook);
        expect([batch.g, batch.now, batch.seed]).toEqual([3, 45_000.5, 7]);
        const [sheet] = added(batch);
        // A fresh id, and a name no tab has.
        expect(sheet.id).toMatch(/^[0-9a-f-]{36}$/);
        expect(sheet.fields.name).toBe('Data (2)');
        const book = loadBook(workbook.snapshot, [batch]);
        if (typeof book === 'string') throw new Error(book);
        expect(book.content().sheets.map(({ fields }) => fields.name)).toEqual(['Data', 'Notes', 'Data (2)']);
    });

    test("names the file's own sheets by their new ids and names: a formula, links, a rule, a list", () => {
        const xlsx = toTransferableBuffer(
            xlsxFixture({
                sheets: [
                    { name: 'Data', data: rowsXml([['A1', 5]]) },
                    {
                        name: 'Uses',
                        data: rowsXml([['A1', { formula: 'Data!A1*2' }]]),
                        after: `<hyperlinks><hyperlink ref="B1" location="Data!A1"/><hyperlink ref="C1" location="data"/></hyperlinks><conditionalFormatting sqref="A1"><cfRule type="expression" priority="1"><formula>Data!A1&gt;0</formula></cfRule></conditionalFormatting><dataValidations><dataValidation type="list" sqref="A2"><formula1>Data!$A$1:$A$3</formula1></dataValidation></dataValidations>`,
                    },
                ],
            }),
        );
        const op = addOf(insert(xlsx, open({ id: 's1', name: 'DATA' })));
        const [data, uses] = op.add;
        expect(data.fields.name).toBe('Data (2)');
        // The formula's text stands once in the op, and its cell names it by index: a run per column from row 1.
        expect(op.texts).toEqual([`=[${data.id}]!RC*2`]);
        expect(uses.cells).toEqual([
            [0, 0, [0]],
            [1, 0, { link: { type: 'cellrange', address: "'Data (2)'!A1" } }],
            [2, 0, { link: { type: 'sheet', address: 'Data (2)' } }],
        ]);
        expect(Object.values(uses.records.conditionalFormat ?? {})).toMatchObject([
            { conditionValue: [`=[${data.id}]!RC>0`] },
        ]);
        expect(Object.values(uses.records.validation ?? {})).toMatchObject([
            { rule: { value1: "'Data (2)'!$A$1:$A$3" } },
        ]);
        // Every record id is the new sheet's, so none is one the workbook holds.
        expect(Object.keys(uses.records.conditionalFormat ?? {})).toEqual([`${uses.id}/format-1`]);
    });

    test('a tab the log added keeps its name from the tabs', () => {
        const workbook = open({ id: 's1', name: 'Data' });
        const notes = listedBook(workbookOf({ id: 's2', name: 'Notes' }).content()).sheets;
        const entries = [JSON.stringify({ g: 3, now: 0, seed: 0, ops: [sheetAdd(notes)] })];
        const [sheet] = added(insert(file(rowsXml([['A1', 1]]), 'Notes'), { ...workbook, entries }));
        expect(sheet.fields.name).toBe('Notes (2)');
    });

    // A document no fold has written yet opens on the blank book's one sheet, whose name the tabs leave it.
    test('a workbook with no snapshot yet keeps its Sheet1 beside the tabs', () => {
        const [sheet] = added(insert(file(rowsXml([['A1', 1]])), { snapshot: undefined, entries: [] }));
        expect(sheet.fields.name).toBe('Sheet1 (2)');
    });

    test('a workbook that does not load takes no tabs', () => {
        const workbook = { snapshot: '{', entries: [] };
        expect(thrownBy(() => insertXlsxBatch(file(rowsXml([['A1', 1]])), { ...JOB, workbook }))).toMatchObject({
            status: 409,
        });
    });

    test('tabs the workbook cannot hold beside its own are too many cells', () => {
        const workbook = open({ id: 's1', cells: { A1000000: 1, B1000000: 1, C1000000: 1 } });
        const xlsx = file(
            rowsXml([
                ['A1000000', 1],
                ['B1000000', 1],
            ]),
        );
        expect(thrownBy(() => insert(xlsx, workbook))).toMatchObject({
            status: 413,
            message: 'Spreadsheet has too many cells',
        });
    });

    test('tabs whose text the workbook cannot hold beside its own say so', () => {
        const longest = 'a'.repeat(32_767);
        const cells = Object.fromEntries(
            Array.from({ length: Math.floor(MOST_TEXT / longest.length) }, (_, row) => [`A${row + 1}`, longest]),
        );
        const workbook = open({ id: 's1', cells });
        expect(thrownBy(() => insert(file(rowsXml([['A1', longest]])), workbook))).toMatchObject({
            status: 413,
            message: 'This spreadsheet holds more text than Eigen can open',
        });
    });

    test('tabs past the batch bound are too large before they reach a reader', () => {
        const text = 'a'.repeat(30_000);
        const rows = Array.from({ length: 600 }, (_, row): [string, string] => [`A${row + 1}`, text]);
        expect(thrownBy(() => insert(file(rowsXml(rows)), open({ id: 's1' })))).toMatchObject({ status: 413 });
    });
});
