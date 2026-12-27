import { describe, expect, test } from 'bun:test';
import { decodeBook, encodeBook } from '@workspace/lib/sheets/book-codec';
import { readBatch } from '@workspace/lib/sheets/ops-validate';
import { escapeXml } from '@workspace/lib/xml';
import { loadBook } from '@workspace/sheet/engine';
import { workbookOf } from '../../../../../../../packages/sheet/src/test/book';
import { ApiError } from '../../../../lib/core/errors';
import type { SheetsImportJob } from '../../../../lib/document/transform/protocol';
import { toTransferableBuffer } from '../../../../lib/document/transform/protocol';
import { importSheetsBook, insertSheetsBatch } from '../../../../lib/import/sheets/transform';
import { styleSheet, xlsxFixture } from '../../../fixtures/xlsx';
import { runSlow } from '../../../test-env';

// The peer law over xlsx bytes: a file of what an xlsx may write, odd or forged, is refused with an import's 4xx or
// becomes a book every reader loads, as a replace and as an insert. Each seed is a file of a few sheets drawn from the
// shapes a reader meets: values Excel never writes, formulas that do not parse, looks of colors and sizes no Excel
// writes, merges over each other, names Excel refuses, links, rules and lines past the grid.

const JOB: SheetsImportJob = {
    kind: 'import',
    sourceFormat: 'xlsx',
    targetType: 'eigensheets',
    maxMediaBytes: 1024 * 1024,
    current: undefined,
};
// All 400 seeds take about 8 s, so they run in blocks of 100: a run by hand takes the first block, CI and
// EIGEN_SLOW_TESTS every block.
const SEEDS = 100;
const SEED_BLOCKS = [0, 1, 2, 3].map((block): [number, number] => [block * SEEDS + 1, (block + 1) * SEEDS]);

type Random = { int(below: number): number; pick<T>(list: readonly T[]): T };

function random(seed: number): Random {
    let state = seed >>> 0;
    const next = () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
    return {
        int: (below) => Math.floor(next() * below),
        pick: (list) => list[Math.floor(next() * list.length)],
    };
}

const NAMES = ['Data', 'data', 'DATA', 'a/b', 'a:b', "'q'", 'Ünïcode ✓', 'x'.repeat(40), 'History', '', 'S (2)'];
const VALUES = ['<v>1</v>', '<v>-0</v>', '<v>1e999</v>', '<v>NaN</v>', '<v>4.5E-320</v>', '<v>45000.5</v>'] as const;
const TYPED = [
    ['b', '<v>1</v>'],
    ['e', '<v>#N/A</v>'],
    ['e', '<v>#WHAT?</v>'],
    ['str', '<v></v>'],
    ['d', '<v>2024-02-30T25:61:00</v>'],
    ['d', '<v>not a date</v>'],
    ['s', '<v>0</v>'],
    ['s', '<v>99</v>'],
] as const;
const FORMULAS = [
    'SUM(A1:B3)',
    'Data!A1*2',
    "'a:b'!A1",
    "'Ünïcode ✓'!B2+1",
    'NOSUCH(1',
    '1/0',
    '_xlfn.IFNA(A1,0)',
    'A1:A1048576',
    'INDIRECT("A"&ROW())',
    `${'A1+'.repeat(3000)}A1`,
    '[1]Other!A1',
    'Rate*2',
    '',
] as const;
const COLORS = ['FF112233', 'FFnot', '12', '', 'FFFFFFFFFF'] as const;
const REFS = ['A1', 'B2:C3', 'A1:XFD1048576', 'C1:A3', 'Z9', 'A1048576', 'XFD1', 'nonsense', 'A0'] as const;

function file(r: Random): Uint8Array {
    const fonts = COLORS.map(
        (color, index) =>
            `<font><sz val="${r.pick(['0', '-3', '11', '400', 'x'])}"/><color rgb="${color}"/>${index % 2 ? '<b/>' : ''}</font>`,
    );
    const fills = COLORS.map(
        (color) => `<fill><patternFill patternType="solid"><fgColor rgb="${color}"/></patternFill></fill>`,
    );
    const borders = COLORS.map(
        (color) =>
            `<border diagonalDown="1"><left style="thin"><color rgb="${color}"/></left><diagonal style="dashed"/></border>`,
    );
    const xfs = Array.from(
        { length: 8 },
        (_, index) =>
            `<xf numFmtId="${r.pick([0, 14, 164, 165, 999])}" fontId="${index % 6}" fillId="${index % 7}" borderId="${index % 6}"><alignment textRotation="${r.pick([0, 45, 135, 255, 400])}" wrapText="${index % 2}"/></xf>`,
    );
    const styles = styleSheet({ numFmts: { 164: 'yyyy-mm-dd', 165: '0;m00[h' }, fonts, fills, borders, xfs });
    const sheets = Array.from({ length: 1 + r.int(4) }, () => {
        const rows = new Map<number, string[]>();
        for (let cell = 0; cell < 1 + r.int(30); cell += 1) {
            const row = r.pick([1, 2, 3, 4, 10, 1_000, 1_048_576]);
            const column = r.pick(['A', 'B', 'C', 'Z', 'XFD']);
            const style = r.int(10);
            const kind = r.int(4);
            let body = '';
            let type = '';
            if (kind === 0) body = r.pick(VALUES);
            if (kind === 1) [type, body] = r.pick(TYPED);
            if (kind === 2) body = `<f>${escapeXml(r.pick(FORMULAS))}</f><v>${r.int(9)}</v>`;
            if (kind === 3 && r.int(2)) body = `<f t="shared" ref="A1:C9" si="${r.int(3)}">${r.pick(['A1+1', ''])}</f>`;
            const cells = rows.get(row) ?? [];
            cells.push(`<c r="${column}${row}" s="${style}"${type ? ` t="${type}"` : ''}>${body}</c>`);
            rows.set(row, cells);
        }
        const data = [...rows]
            .sort(([a], [b]) => a - b)
            .map(
                ([row, cells]) =>
                    `<row r="${row}" ht="${r.pick(['15', '0', '-2', '409'])}" hidden="${r.int(2)}">${cells.join('')}</row>`,
            )
            .join('');
        const merges = Array.from({ length: r.int(4) }, () => `<mergeCell ref="${r.pick(REFS)}"/>`).join('');
        const links = Array.from(
            { length: r.int(3) },
            () => `<hyperlink ref="${r.pick(REFS)}" location="${escapeXml(`${r.pick(NAMES)}!A1`)}"/>`,
        ).join('');
        const rules = `<conditionalFormatting sqref="${r.pick(REFS)}"><cfRule type="${r.pick(['expression', 'cellIs', 'top10', 'colorScale'])}" priority="1" operator="greaterThan"><formula>${escapeXml(r.pick(FORMULAS))}</formula><colorScale><color rgb="${r.pick(COLORS)}"/><color rgb="FF00FF00"/></colorScale></cfRule></conditionalFormatting>`;
        const list = `<dataValidations><dataValidation type="${r.pick(['list', 'whole', 'date'])}" sqref="${r.pick(REFS)}"><formula1>${escapeXml(r.pick(['"a,b"', 'Data!$A$1:$A$3', '45000', 'x']))}</formula1></dataValidation></dataValidations>`;
        return {
            name: r.pick(NAMES),
            before: `<sheetPr><tabColor rgb="${r.pick(COLORS)}"/></sheetPr><sheetViews><sheetView showGridLines="${r.int(2)}"><pane ySplit="${r.pick([0, 2, 99_999_999])}" xSplit="${r.int(3)}" state="frozen"/></sheetView></sheetViews><cols><col min="${1 + r.int(3)}" max="${r.pick([2, 16_384, 99_999])}" width="${r.pick(['9', '0', '-1', '1e300'])}" hidden="${r.int(2)}"/></cols>`,
            data,
            after: `${r.int(2) ? `<autoFilter ref="${r.pick(REFS)}"/>` : ''}<mergeCells>${merges}</mergeCells>${rules}${list}<hyperlinks>${links}</hyperlinks>`,
        };
    });
    return xlsxFixture({
        sheets,
        styles,
        strings: [
            '<t>shared</t>',
            `<r><rPr><b/><color rgb="${r.pick(COLORS)}"/><sz val="${r.pick(['0', '11'])}"/></rPr><t>rich</t></r><r><t/></r>`,
        ],
        definedNames: '<definedName name="Rate">Data!$A$1</definedName><definedName name="Loop">Loop+1</definedName>',
    });
}

// What an import of untrusted bytes may answer: a refusal in its own words, or the work it made.
function settled<T>(run: () => T): T | ApiError {
    try {
        return run();
    } catch (error) {
        if (error instanceof ApiError && (error.status === 400 || error.status === 413)) return error;
        throw error;
    }
}

describe('the import of forged xlsx bytes', () => {
    test.each(runSlow ? SEED_BLOCKS : SEED_BLOCKS.slice(0, 1))(
        'seeds %i to %i: a refusal or a book every reader loads, as a replace and as an insert',
        (first, last) => {
            const workbook = {
                snapshot: encodeBook({ ...workbookOf({ id: 's1', name: 'Data' }).content(), g: 2 }),
                entries: [],
            };
            let loaded = 0;
            let refused = 0;
            for (let seed = first; seed <= last; seed += 1) {
                const bytes = toTransferableBuffer(file(random(seed)));
                const replaced = settled(() => importSheetsBook(bytes, JOB, Date.now() + 60_000));
                if (replaced instanceof ApiError) refused += 1;
                else {
                    const text = new TextDecoder().decode(replaced.snapshotJson);
                    expect(decodeBook(text)).not.toBeNull();
                    expect(typeof loadBook(text, [])).not.toBe('string');
                    loaded += 1;
                }
                const inserted = settled(() => insertSheetsBatch(bytes, { ...JOB, workbook }));
                if (inserted instanceof ApiError) continue;
                const batch = readBatch(new TextDecoder().decode(inserted.batch));
                expect(batch).not.toBeNull();
                const book = loadBook(workbook.snapshot, [batch]);
                expect(typeof book !== 'string' && book.sheets.size).toBeGreaterThan(1);
            }
            // The draw makes both outcomes, so the law reads each.
            expect(loaded).toBeGreaterThan(SEEDS / 10);
            expect(refused).toBeGreaterThan(0);
        },
    );
});
