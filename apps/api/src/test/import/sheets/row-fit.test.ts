// One row height from the import and from the editor: an xlsx imported through the real entry, loaded into a Session,
// and a cell typed beside each fitted row leaves the row as tall as the import made it. The import counts lines with
// Inter's advances and the editor on its canvas; the texts break where both count the same lines.

import { afterAll, describe, expect, test } from 'bun:test';
import type { Context } from '../../../../../../packages/sheet/src/state/context';
import { mayEdit, Session } from '../../../../../../packages/sheet/src/state/session';
import { typeCell } from '../../../../../../packages/sheet/src/state/writers/typing';
import { documentOf } from '../../../../../../packages/sheet/src/test/document';
import { blankView, installFrames } from '../../../../../../packages/sheet/src/test/state/session/frames';
import type { SheetsImportJob } from '../../../lib/document/transform/protocol';
import { toTransferableBuffer } from '../../../lib/document/transform/protocol';
import { importXlsxBook } from '../../../lib/import/sheets/transform';
import { rowsXml, styleSheet, xlsxFixture } from '../../fixtures/xlsx';

// The Session's worker on this thread, as the sheet package's tests run it; the API's own Worker is back after.
const ownWorker = globalThis.Worker;
const { workers } = await import('../../../../../../packages/sheet/src/test/workers');
afterAll(() => {
    Object.assign(globalThis, { Worker: ownWorker });
});
const frames = installFrames();

const JOB: SheetsImportJob = {
    kind: 'import',
    sourceFormat: 'xlsx',
    targetType: 'eigensheets',
    maxMediaBytes: 1024 * 1024,
    current: undefined,
};

// A canvas whose every character is 7 px wide, 0.8 px a point above the baseline and 3 px below.
function measuring(ctx: Context) {
    const context = {
        font: '',
        textAlign: 'start',
        textBaseline: 'alphabetic',
        save: () => {},
        restore: () => {},
        measureText: (text: string) => ({
            width: text.length * 7,
            actualBoundingBoxAscent: 0.8 * Number(/([\d.]+)pt/.exec(context.font)?.[1] ?? 10),
            actualBoundingBoxDescent: 3,
        }),
    };
    Object.assign(ctx.getRefs().canvas, { current: { getContext: () => context } });
}

// Column B is wide, so its text breaks at its line breaks alone; D and E are narrow, so three short words take one
// line across both and two lines in D alone. Row 5 holds a merge one row tall, with a taller text in the cell it
// covers, rows 7 and 8 a merge two rows tall, and row 10 a rich text with a run larger than its cell's font.
function workbook(): Uint8Array {
    const styles = styleSheet({
        xfs: ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0"><alignment wrapText="1"/></xf>'],
    });
    const data = rowsXml([
        ['B1', 'one', 1],
        ['B2', 'one\ntwo', 1],
        ['B3', 'one\ntwo\nthree', 1],
        ['D5', 'abc abc abc\nx\ny', 1],
        ['E5', 'one\ntwo\nthree\nfour', 1],
        ['D7', 'one\ntwo\nthree', 1],
        ['B10', { rich: '<r><t>small </t></r><r><rPr><sz val="24"/></rPr><t>large</t></r>' }],
    ]);
    const before =
        '<cols><col min="2" max="2" width="30" customWidth="1"/><col min="4" max="5" width="8" customWidth="1"/></cols>';
    const after = '<mergeCells count="2"><mergeCell ref="D5:E5"/><mergeCell ref="D7:D8"/></mergeCells>';
    return xlsxFixture({ sheets: [{ data, before, after }], styles });
}

function imported(): Session {
    const { snapshotJson } = importXlsxBook(toTransferableBuffer(workbook()), JOB, Date.now() + 60_000);
    const session = Session.load(blankView(), documentOf(new TextDecoder().decode(snapshotJson)).stored);
    session.run(() => {});
    frames.run();
    session.step((ctx) => {
        ctx.allowEdit = mayEdit(ctx, true);
        measuring(ctx);
    });
    return session;
}

describe('an imported row and the same row after an edit beside it', () => {
    test.each([
        ['one line', 0],
        ['two lines', 1],
        ['three lines', 2],
        ['a merge one row tall', 4],
        ['a merge two rows tall', 6],
        ['a larger rich run', 9],
    ])('%s: one height', (_, row) => {
        const session = imported();
        const height = () => session.context().book.sheet(session.context().currentSheetId)?.row(row).size;
        const before = height();
        session.step((ctx, apply) => typeCell(ctx, apply, row, 6, 'x'));
        workers.deliver();
        frames.run();
        expect(height()).toBe(before);
    });

    test('Google Sheets heights: 37 and 55 px for two and three lines of 11 pt, a merge over two rows none, a line of 24 pt 38 px', () => {
        const session = imported();
        const sheet = session.context().book.sheet(session.context().currentSheetId);
        expect([0, 1, 2, 4, 6, 7, 9].map((row) => sheet?.row(row).size)).toEqual([
            undefined,
            37,
            55,
            55,
            undefined,
            undefined,
            38,
        ]);
    });
});
