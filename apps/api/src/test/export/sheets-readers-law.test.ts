import { describe, expect, test } from 'bun:test';
import { batchLog, columnIndexToLabel, writeBookSnapshot } from '@workspace/lib/sheets';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import { WHOLE_GRID } from '@workspace/lib/sheets/rect';
import { engineBook } from '@workspace/sheet/engine';
import * as Y from 'yjs';
import { batchOf, randomAnyOp, randomBookContent } from '../../../../../packages/sheet/src/test/engine/book/batches';
import { randomOf } from '../../../../../packages/sheet/src/test/engine/book/book-fixtures';
import { modelOf } from '../../../../../packages/sheet/src/test/engine/book/model';
import { ApiError } from '../../lib/core/errors';
import { openZip } from '../../lib/core/zip';
import { readBook } from '../../lib/document/sheets';
import type { SheetExportFormat } from '../../lib/document/transform/protocol';
import { renderEigensheetsExport } from '../../lib/export/sheets/transform';
import { renderEigensheetsPreviewBody } from '../../lib/preview/eigensheets-render';
import { extractCollabText } from '../../lib/search/extract-render';
import { excelLooks, writtenSheet } from '../fixtures/xlsx';
import { runSlow } from '../test-env';

// A random book, or a text no book loads from, its log of random batches and the entries no tab writes: one the book
// refuses, a number, a text.
function randomDoc(seed: number, unreadable: boolean): Y.Doc {
    const random = randomOf(seed);
    const content = randomBookContent(random);
    const model = modelOf(content);
    const doc = new Y.Doc();
    writeBookSnapshot(doc, unreadable ? 'not a book' : encodeBook(content), undefined, null);
    for (let i = 0; i < 6; i += 1) batchLog(doc).push([JSON.stringify(batchOf(random, model, randomAnyOp))]);
    batchLog(doc).push(['{"g":0,"now":1,"seed":1,"ops":[{"kind":"input"}]}', 42, 'garbage']);
    return doc;
}

async function exported(doc: Y.Doc, format: SheetExportFormat): Promise<Uint8Array | 'refused'> {
    try {
        return new Uint8Array((await renderEigensheetsExport(doc, format, 'Book', async () => [])).data);
    } catch (error) {
        if (error instanceof ApiError && error.status === 409) return 'refused';
        throw error;
    }
}

type Read = (doc: Y.Doc) => Promise<unknown>;

// By their format, so a new one is no export until it has a row.
const EXPORTS: Record<SheetExportFormat, Read> = {
    html: (doc) => exported(doc, 'html'),
    'pdf-html': (doc) => exported(doc, 'pdf-html'),
    xlsx: (doc) => exported(doc, 'xlsx'),
    ods: (doc) => exported(doc, 'ods'),
};

const READERS: { name: string; read: Read; refused: string }[] = [
    ...Object.entries(EXPORTS).map(([name, read]) => ({ name, read, refused: 'refused' })),
    { name: 'preview', read: async (doc) => renderEigensheetsPreviewBody(doc, new Map()).body, refused: '' },
    { name: 'search', read: async (doc) => (await extractCollabText('eigensheets', doc)).text, refused: '' },
];

// The successor of the bridge's reader law: a refused book is refused by every reader alike, and one that loads is
// read by each.
describe.each(READERS)('the $name reader of a random workbook', ({ read, refused }) => {
    // Seed 2 holds cells in the grid's last column, so an export and the preview walk the whole cell cap.
    test.each(runSlow ? [1, 2, 6, 12] : [1, 6, 12])('seed %i: reads the book', async (seed) => {
        const doc = randomDoc(seed, false);
        expect(typeof readBook(doc)).not.toBe('string');
        expect(await read(doc)).not.toBe(refused);
    });

    test('refuses a book that does not load', async () => {
        const doc = randomDoc(1, true);
        expect(typeof readBook(doc)).toBe('string');
        expect(await read(doc)).toBe(refused);
    });
});

test.each(runSlow ? [1, 2, 6, 12] : [1, 6, 12])("seed %i: the xlsx holds the book's values and looks", async (seed) => {
    const doc = randomDoc(seed, false);
    const workbook = readBook(doc);
    const xlsx = await exported(doc, 'xlsx');
    if (typeof workbook === 'string' || xlsx === 'refused') throw new Error('a book that loads is refused');
    for (const [index, sheet] of engineBook(workbook).sheets().entries()) {
        const xml = writtenSheet(xlsx, index + 1);
        const looks = excelLooks(xml);
        for (const { c0, c1, r0, r1, look } of sheet.lookSpans(WHOLE_GRID)) {
            for (const [r, c] of [
                [r0, c0],
                [r1, c1],
            ]) {
                expect({ r, c, styled: looks.xfAt(r, c) !== 0 }).toEqual({
                    r,
                    c,
                    styled: Object.keys(look).length > 0,
                });
            }
        }
        for (const { r, c } of sheet.values()) expect(xml).toContain(` r="${columnIndexToLabel(c)}${r + 1}"`);
    }
});

// The styles stand before the sheets in the file, so the writer asks for them before it writes the first cell.
test.each(runSlow ? [1, 2, 6, 12] : [1, 6, 12])('seed %i: the ods holds every style its sheets name', async (seed) => {
    const ods = await exported(randomDoc(seed, false), 'ods');
    const content = ods === 'refused' ? undefined : openZip(ods).read('content.xml');
    const xml = new TextDecoder().decode(content);
    const held = new Set(['Default', ...[...xml.matchAll(/ style:name="([^"]*)"/g)].map(([, name]) => name)]);
    const named = new Set(
        [...xml.matchAll(/ (?:table|text|draw):(?:default-cell-)?style-name="([^"]*)"/g)].map(([, name]) => name),
    );
    expect(named.size).toBeGreaterThan(5);
    expect([...named].filter((name) => !held.has(name))).toEqual([]);
});
