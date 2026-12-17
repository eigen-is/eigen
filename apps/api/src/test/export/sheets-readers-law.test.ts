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

// The successor of the bridge's reader law: a refused book is refused by every reader alike, and one that loads is
// read by each.
describe('every server reader of a random workbook', () => {
    for (const [seed, unreadable] of [
        [1, false],
        [2, false],
        [6, false],
        [12, false],
        [13, false],
        [1, true],
    ] as const) {
        // Seeds 2 and 13 hold cells in the grid's last column, so two exports and the preview walk the whole cell cap:
        // 5 s of CPU each.
        const slow = seed === 2 || seed === 13;
        test.skipIf(slow && !runSlow)(
            `seed ${seed}${unreadable ? ', unreadable' : ''}: read or refused together, the xlsx in the book's looks`,
            async () => {
                const doc = randomDoc(seed, unreadable);
                const workbook = readBook(doc);
                expect(typeof workbook === 'string').toBe(unreadable);
                const outputs = await Promise.all((['html', 'pdf-html', 'xlsx'] as const).map((f) => exported(doc, f)));
                const preview = renderEigensheetsPreviewBody(doc, new Map()).body;
                const search = (await extractCollabText('eigensheets', doc)).text;
                if (typeof workbook === 'string') {
                    expect({ outputs, preview, search }).toEqual({
                        outputs: ['refused', 'refused', 'refused'],
                        preview: '',
                        search: '',
                    });
                    return;
                }
                const xlsx = outputs[2];
                if (xlsx === 'refused') throw new Error('a book that loads is refused');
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
                    for (const { r, c } of sheet.values())
                        expect(xml).toContain(` r="${columnIndexToLabel(c)}${r + 1}"`);
                }
            },
        );
    }
});
