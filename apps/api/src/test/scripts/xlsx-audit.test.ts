import { afterAll, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chartSeriesStyle, defaultChartSpec, newChartSpecParts } from '@workspace/lib/charts';
import type { CellLink, DataValidationRule } from '@workspace/lib/sheets';
import type { Rect, SheetContent, ValidationRecord } from '@workspace/lib/sheets/ops';
import { costRatio } from '@workspace/lib/test/cost-ratio';
import type { ListedSheet } from '@workspace/lib/test/sheet-runs';
import { sheetsOf } from '@workspace/lib/test/sheet-runs';
import type { ChartSpec } from '@workspace/lib/types/chart';
import { generateNKeysBetween } from '@workspace/lib/vector';
import type { Feature } from '../../scripts/xlsx-audit';
import {
    classifyDifferences,
    compareRuns,
    drawHeldout,
    runAudit,
    runRoundtrip,
    tallySheets,
    tallySource,
    xlsxPackage,
} from '../../scripts/xlsx-audit';
import { importedSheets } from '../fixtures/imported-sheets';

// What the audit counts on either side, and that a
// run survives what an importer does to it and compare reports what changed.

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'xlsx-audit-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const READER = fileURLToPath(new URL('../../lib/import/sheets/xlsx/from-xlsx.ts', import.meta.url));
const WRITER = fileURLToPath(new URL('../../lib/export/sheets/xlsx/to-xlsx.ts', import.meta.url));
const ZIP = fileURLToPath(new URL('../../lib/core/zip.ts', import.meta.url));

// Every feature the source side counts, once or a known number of times.
const DATA = [
    '<sheetPr><tabColor rgb="FFFF0000"/></sheetPr>',
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>',
    '<cols><col min="2" max="4" width="20" customWidth="1"/><col min="5" max="5" width="9" hidden="1"/></cols>',
    '<sheetData>',
    '<row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c><c r="B1"><v>42</v></c><c r="C1"><f>B1*2</f><v>84</v></c><c r="D1" t="e"><v>#N/A</v></c></row>',
    '<row r="2" hidden="1"><c r="A2"><f t="shared" ref="A2:A3" si="0">B1+1</f><v>43</v></c></row>',
    '<row r="3"><c r="A3"><f t="shared" si="0"/><v>1</v></c></row>',
    '<row r="4" ht="30" customHeight="1"><c r="B4" t="inlineStr"><is><t>Merged</t></is></c></row>',
    '</sheetData>',
    '<mergeCells count="1"><mergeCell ref="B4:C4"/></mergeCells>',
    '<conditionalFormatting sqref="B1"><cfRule type="cellIs" dxfId="0" priority="1" operator="greaterThan"><formula>10</formula></cfRule></conditionalFormatting>',
    '<hyperlinks><hyperlink ref="A1" location="\'Data\'!B1"/></hyperlinks>',
].join('');

const workbook = (marker = '') =>
    xlsxPackage(
        [
            { name: 'Data', body: DATA },
            { name: 'Notes', body: '<sheetData/>', state: 'hidden' },
        ],
        // Stored, so a stub importer finds it in the bytes it is handed.
        marker ? [{ name: 'marker.txt', data: marker, store: true }] : [],
    );

const counts = (tally: Map<Feature, number>, features: Feature[]) =>
    Object.fromEntries(features.map((feature) => [feature, tally.get(feature) ?? 0]));

// A sheet named S holding the parts given and nothing else.
function sheetOf(parts: Partial<ListedSheet> = {}): ListedSheet {
    return {
        id: 's',
        fields: { name: 'S', order: 'a0' },
        cells: [],
        looks: [],
        bands: [],
        rows: [],
        columns: [],
        records: {},
        ...parts,
    };
}

// Sheets listed cell by cell, as the reader hands them on: their cells in runs beside the texts their formulas name.
function importedOf(listed: readonly ListedSheet[]): { sheets: SheetContent[]; formulas: string[] } {
    const { texts, sheets } = sheetsOf(listed);
    return { sheets, formulas: texts };
}

// Validation rules from a list, the last in the list winning where they overlap: the ids validation-1 and on, each
// with the next order key.
function numbered(rules: { ranges: Rect[]; rule: DataValidationRule }[]): Record<string, ValidationRecord> {
    const orders = generateNKeysBetween(null, null, rules.length);
    return Object.fromEntries(rules.map((rule, i) => [`validation-${i + 1}`, { ...rule, order: orders[i] }]));
}

describe('tallies', () => {
    test("the source side counts what the package's XML holds, columns and rows one by one", () => {
        expect(
            counts(tallySource(workbook()), [
                'sheets',
                'hiddenSheets',
                'tabColors',
                'cells',
                'errors',
                'formulas',
                'sharedFormulas',
                'merges',
                'columnWidths',
                'hiddenColumns',
                'hiddenRows',
                'rowHeights',
                'frozen',
                'conditionalFormats',
                'hyperlinks',
            ]),
        ).toEqual({
            sheets: 2,
            hiddenSheets: 1,
            tabColors: 1,
            cells: 7,
            errors: 1,
            formulas: 3,
            sharedFormulas: 1,
            merges: 1,
            columnWidths: 4,
            hiddenColumns: 1,
            hiddenRows: 1,
            rowHeights: 1,
            frozen: 1,
            conditionalFormats: 1,
            hyperlinks: 1,
        });
    });

    test('the imported side counts the same features in the sheets the reader makes', async () => {
        const { counts: tally } = tallySheets(importedOf(importedSheets(workbook())));
        expect(
            counts(tally, [
                'sheets',
                'formulas',
                'errors',
                'merges',
                'hiddenColumns',
                'hiddenRows',
                'frozen',
                'conditionalFormats',
                'hyperlinks',
            ]),
        ).toEqual({
            sheets: 2,
            formulas: 3,
            errors: 1,
            merges: 1,
            hiddenColumns: 1,
            hiddenRows: 1,
            frozen: 1,
            conditionalFormats: 1,
            hyperlinks: 1,
        });
    });

    test('a map fingerprints alike whatever order an importer builds it in, and a cell by its value, formula and look', () => {
        const sheet = (merge: [string, number][], bold: boolean) =>
            sheetOf({
                records: { merge: Object.fromEntries(merge.map(([key, r]) => [key, { rect: [r, 0, r, 1] }])) },
                cells: [[0, 0, { v: 1, f: '=1' }]],
                looks: bold ? [{ bl: 1 }] : [],
                bands: bold ? [0, 1, 0, 1] : [],
            });
        const one = tallySheets(
            importedOf([
                sheet(
                    [
                        ['0_0', 0],
                        ['1_0', 1],
                    ],
                    true,
                ),
            ]),
        );
        const other = tallySheets(
            importedOf([
                sheet(
                    [
                        ['1_0', 1],
                        ['0_0', 0],
                    ],
                    false,
                ),
            ]),
        );
        expect(one.sheets[0]?.hashes['merge']).toBe(other.sheets[0]?.hashes['merge']);
        const [a, b] = [one.cells.prints[0]?.[1] ?? [], other.cells.prints[0]?.[1] ?? []];
        expect([a[2] === b[2], a[3] === b[3], a[4] === b[4]]).toEqual([true, true, false]);
        expect(one.cells.sample['S']?.['0_0']).toEqual(['{"v":1}', '=1', '{"bl":1}']);
    });
});

async function corpus(name: string, files: Record<string, Uint8Array | string>): Promise<string> {
    const dir = path.join(scratch, name);
    for (const [file, bytes] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        await Bun.write(path.join(dir, file), bytes);
    }
    return dir;
}

// Its own directory: Bun's resolver keeps a listing of a directory it loaded a module from.
async function importer(name: string, source: string): Promise<string> {
    const module = path.join(fs.mkdtempSync(path.join(scratch, 'importer-')), `${name}.ts`);
    await Bun.write(module, source);
    return module;
}

describe('runs', () => {
    test('the reader against itself is a pass; a planted difference is reported cell by cell and fails the gate', async () => {
        const dir = await corpus('planted', { 'book.xlsx': workbook(), 'nested/twin.xlsm': workbook() });
        const reader = path.join(scratch, 'out-reader');
        const again = path.join(scratch, 'out-again');
        for (const out of [reader, again]) {
            const meta = await runAudit({ corpora: [dir], out, name: path.basename(out), timeoutMs: 30_000 });
            expect([meta.files, meta.outcomes.ok]).toEqual([2, 2]);
        }
        const same = compareRuns(reader, again);
        expect(same).toContain('**Gate: pass** on 2 files.');
        expect(same).not.toContain('### value');

        // A1 loses its bold-free look, B1 its value, and the merge is gone.
        const planted = await importer(
            'planted',
            `import { readXlsx as read } from ${JSON.stringify(READER)};
            export async function readXlsx(buffer, options) {
                const result = await read(buffer, options);
                const [data] = result.sheets;
                data.looks = [{ bl: 1 }];
                data.bands = [0, 2, 0, 1, 1, 0, 1, 1, 0, 0];
                data.cells.find(([column, row]) => column === 1 && row === 0)[2] = 41;
                delete data.records.merge;
                return result;
            }`,
        );
        const out = path.join(scratch, 'out-planted');
        await runAudit({ corpora: [dir], out, importer: planted, name: 'planted', timeoutMs: 30_000 });
        const comparison = compareRuns(reader, out);
        expect(comparison).toContain('**Gate: FAIL** on 2 files.');
        expect(comparison).toContain('| Each feature kept at least as out-reader keeps it | **FAIL** | Merges;');
        expect(comparison).toContain('| look | 2 | 2 |');
        expect(comparison).toContain('| value | 2 | 2 |');
        expect(comparison).toContain('| planted/book.xlsx | Data!B1 | {"v":42} | {"v":41} |');
        expect(comparison).toContain('| merge | 2 | planted/book.xlsx Data; planted/nested/twin.xlsm Data |');
    });

    test('a refusal and a crash are results, and the run goes on to its summary', async () => {
        const dir = await corpus('hostile', {
            'refuse.xlsx': workbook('REFUSE'),
            'crash.xlsx': workbook('CRASH'),
            'fine.xlsx': workbook(),
        });
        const stub = await importer(
            'stub',
            `import { readXlsx as read } from ${JSON.stringify(READER)};
            export async function readXlsx(buffer, options) {
                const text = buffer.toString('latin1');
                if (text.includes('REFUSE')) throw Object.assign(new Error('Spreadsheet too large'), { status: 413 });
                if (text.includes('CRASH')) throw new Error('stub crashes');
                return read(buffer, options);
            }`,
        );
        const out = path.join(scratch, 'out-stub');
        const meta = await runAudit({ corpora: [dir], out, importer: stub, name: 'stub' });
        expect(meta.outcomes).toEqual({ ok: 1, refused: 1, crash: 1, timeout: 0, memory: 0 });
        const result = (file: string) =>
            JSON.parse(fs.readFileSync(path.join(out, 'files/hostile', `${file}.json`), 'utf8'));
        expect([result('refuse.xlsx').status, result('refuse.xlsx').error, result('crash.xlsx').error]).toEqual([
            413,
            'Spreadsheet too large',
            'stub crashes',
        ]);
        expect(result('fine.xlsx').rssMb).toBeGreaterThan(0);
        // The source is read whatever the importer did.
        expect(result('crash.xlsx').source.merges).toBe(1);
        expect(fs.readFileSync(path.join(out, 'summary.md'), 'utf8')).toContain(
            '| refused 413 | Spreadsheet too large | 1 |',
        );

        const reader = path.join(scratch, 'out-hostile-reader');
        await runAudit({ corpora: [dir], out: reader, name: 'reader' });
        const comparison = compareRuns(reader, out);
        expect(comparison).toContain(
            '| stub refuses nothing reader imports, but by a cap | **FAIL** | 1 lost; 1 refused by a cap (413)',
        );
        expect(comparison).toContain('| hostile/crash.xlsx | ok | crash | stub crashes |');
    });

    // Each its own run: the hang's short cap would cut the blow-up before it grows on a slow machine.
    test('a timeout and a blow-up are results, the source unread where the child was cut first', async () => {
        const stub = await importer(
            'cut',
            `export async function readXlsx(buffer) {
                const text = buffer.toString('latin1');
                if (text.includes('HOG')) globalThis.hog = new Uint8Array(256 * 1024 * 1024).fill(1);
                if (text.includes('HANG') || text.includes('HOG')) while (true) {}
                throw new Error('stub reads only the hostile files');
            }`,
        );
        const hangs = await corpus('hangs', { 'hang.xlsx': workbook('HANG') });
        const hung = path.join(scratch, 'out-hang');
        const hangMeta = await runAudit({ corpora: [hangs], out: hung, importer: stub, name: 'cut', timeoutMs: 1_000 });
        expect(hangMeta.outcomes).toEqual({ ok: 0, refused: 0, crash: 0, timeout: 1, memory: 0 });
        const hang = JSON.parse(fs.readFileSync(path.join(hung, 'files/hangs/hang.xlsx.json'), 'utf8'));
        expect([hang.ms, hang.sourceError]).toEqual([1_000, 'timeout']);

        const hogs = await corpus('hogs', { 'hog.xlsx': workbook('HOG') });
        const hogged = path.join(scratch, 'out-hog');
        const hogMeta = await runAudit({ corpora: [hogs], out: hogged, importer: stub, name: 'cut', maxRssMb: 160 });
        expect(hogMeta.outcomes).toEqual({ ok: 0, refused: 0, crash: 0, timeout: 0, memory: 1 });
        const hog = JSON.parse(fs.readFileSync(path.join(hogged, 'files/hogs/hog.xlsx.json'), 'utf8'));
        expect(hog.rssMb).toBeGreaterThan(160);

        const reader = path.join(scratch, 'out-hang-reader');
        await runAudit({ corpora: [hangs], out: reader, name: 'reader' });
        expect(compareRuns(reader, hung)).toContain('| hangs/hang.xlsx | ok | timeout | timeout |');
    });

    test('the held-out draw is seeded and half real; compare reads one set at a time', async () => {
        const files = Object.fromEntries(
            [...Array(6).keys()].flatMap((n) => [
                [`real/${n}.xlsx`, workbook()],
                [`fixture/${n}.xlsx`, workbook()],
            ]),
        );
        const dir = await corpus('split', files);
        const draw = (seed: string) => drawHeldout({ corpora: [dir], real: ['split/real/'], count: 4, seed });
        const heldout = draw('one');
        expect(heldout).toEqual(draw('one'));
        expect(heldout.filter((key) => key.startsWith('split/real/'))).toHaveLength(2);
        expect(heldout).toHaveLength(4);

        // The run imports every file it is handed, so compare gets a corpus of three, one of them held out.
        const small = await corpus('split-run', {
            'real/0.xlsx': workbook(),
            'fixture/0.xlsx': workbook(),
            'fixture/1.xlsx': workbook(),
        });
        const list = path.join(scratch, 'heldout.txt');
        fs.writeFileSync(list, '# drawn\nsplit-run/real/0.xlsx\n');
        const script = fileURLToPath(new URL('../../scripts/xlsx-audit.ts', import.meta.url));
        const out = path.join(scratch, 'out-split');
        const run = Bun.spawn([process.execPath, script, 'run', small, '--out', out], { stdout: 'ignore' });
        expect(await run.exited).toBe(0);
        expect(JSON.parse(fs.readFileSync(path.join(out, 'run.json'), 'utf8')).name).toBe('from-xlsx');
        const compared = (set: string) =>
            Bun.spawnSync([process.execPath, script, 'compare', out, out, '--heldout', list, '--set', set])
                .stdout.toString()
                .split('\n')[2];
        expect([compared('heldout'), compared('tuned')]).toEqual([
            '**Gate: pass** on 1 files.',
            '**Gate: pass** on 2 files.',
        ]);
    });
});

describe('round trip', () => {
    const history = xlsxPackage([
        { name: 'History', body: '<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>' },
    ]);

    test('our writer brings every feature back; a refused file is skipped and a listed difference counted under its kind', async () => {
        const dir = await corpus('roundtrip', {
            'book.xlsx': workbook(),
            'history.xlsx': history,
            'bad.xlsx': 'no zip',
        });
        const out = path.join(scratch, 'out-roundtrip');
        const meta = await runRoundtrip({ corpora: [dir], out, timeoutMs: 30_000 });
        expect(meta.outcomes).toEqual({ ok: 2, skipped: 1, crash: 0, timeout: 0, memory: 0 });
        expect([meta.pass, meta.unlisted, meta.listed]).toEqual([
            true,
            { differences: 0, files: 0 },
            { differences: 1, files: 1 },
        ]);
        const summary = fs.readFileSync(path.join(out, 'summary.md'), 'utf8');
        expect(summary).toContain(
            '**Round trip pass: 3 files, 2 imported and written back, 1 skipped, 0 crashes, 0 cut; 0 unlisted differences in 0 files, 1 listed in 1.**',
        );
        expect(summary).toContain(
            '| roundtrip/history.xlsx | sheet names repaired | listed | 1 | History!0: "History" → "History (2)" |',
        );
    });

    test('a writer that moves a column by a pixel, changes a value and drops a merge fails the gate, each by kind', async () => {
        const dir = await corpus('mutated', { 'book.xlsx': workbook() });
        const planted = await importer(
            'writer',
            `import { writeXlsx as write } from ${JSON.stringify(WRITER)};
            import { openZip, writeZip } from ${JSON.stringify(ZIP)};
            export function writeXlsx(book, options) {
                const zip = openZip(write(book, options));
                const sheet = (xml) =>
                    xml
                        .replace(/(<col min="2" [^>]*width=")([0-9.]+)/, (_, head, width) => head + (Number(width) + 0.15))
                        .replace('<v>42</v>', '<v>41</v>')
                        .replace(/<mergeCells[^]*?mergeCells>/, '');
                return writeZip(
                    zip.names().map((name) => {
                        const data = zip.read(name);
                        if (name !== 'xl/worksheets/sheet1.xml') return { name, data };
                        return { name, data: sheet(new TextDecoder().decode(data)) };
                    }),
                );
            }`,
        );
        const out = path.join(scratch, 'out-mutated');
        const script = fileURLToPath(new URL('../../scripts/xlsx-audit.ts', import.meta.url));
        const run = Bun.spawnSync([process.execPath, script, 'roundtrip', dir, '--out', out, '--writer', planted]);
        expect(run.exitCode).toBe(1);
        expect(run.stdout.toString()).toContain(
            '\nRound trip FAIL: 1 files, 1 imported and written back, 0 skipped, 0 crashes, 0 cut; 3 unlisted differences in 1 files',
        );
        const summary = fs.readFileSync(path.join(out, 'summary.md'), 'utf8');
        for (const row of [
            '| columns | **unlisted** | 1 | 1 |',
            '| cell v | **unlisted** | 1 | 1 |',
            '| merge | **unlisted** | 1 | 1 |',
        ])
            expect(summary).toContain(row);
        expect(summary).toContain(
            '| mutated/book.xlsx | columns | **unlisted** | 1 | Data!1:3: {"size":140} → {"size":141} |',
        );
    });

    test('a writer that throws is a crash, at its stage', async () => {
        const dir = await corpus('throws', { 'book.xlsx': workbook() });
        const planted = await importer('throws', 'export function writeXlsx() { throw new Error("writer broke"); }');
        const out = path.join(scratch, 'out-throws');
        const meta = await runRoundtrip({ corpora: [dir], out, writer: planted, timeoutMs: 30_000 });
        expect([meta.pass, meta.outcomes.crash]).toEqual([false, 1]);
        const result = JSON.parse(fs.readFileSync(path.join(out, 'files/throws/book.xlsx.json'), 'utf8'));
        expect([result.outcome, result.stage, result.error.split('\n')[0]]).toEqual([
            'crash',
            'export',
            'Error: writer broke',
        ]);
    });

    test('a difference the writer explains is listed under its kind, any other under its feature', () => {
        const cells: ListedSheet['cells'] = [
            [0, 0, { v: 'a' }],
            [0, 1, { v: 1 }],
        ];
        // A's first column at the default size, B's in the default face, and B's columns from the second one size up.
        const groups = classifyDifferences({
            warnings: new Map(),
            media: { a: new Map(), b: new Map() },
            a: importedOf([sheetOf({ cells, looks: [{ fs: 10 }], bands: [0, 1, 0, 1, 1, 1, 0, 0] })]),
            b: importedOf([sheetOf({ cells, looks: [{ ff: 'Inter' }, { fs: 11 }], bands: [0, 1, 0, 1, 1, 1, 0, 2] })]),
        });
        expect(groups.map(({ kind, listed, count }) => [kind, listed, count])).toEqual([
            ['default font keys', true, 2],
            ['look fs', false, 1],
        ]);
    });

    test('a sheet name is listed as repaired only as the writer repairs it', () => {
        const names = (...names: string[]) =>
            names.map((name, i) => sheetOf({ id: `s${i}`, fields: { name, order: 'a0' } }));
        const classify = (b: ListedSheet[]) =>
            classifyDifferences({
                warnings: new Map([['sheet-names-changed', 1]]),
                a: importedOf(names('History', 'Data')),
                b: importedOf(b),
                media: { a: new Map(), b: new Map() },
            }).map(({ kind, listed, count }) => [kind, listed, count]);
        expect(classify(names('History (2)', 'Data'))).toEqual([['sheet names repaired', true, 1]]);
        expect(classify(names('History (2)', 'Other'))).toEqual([
            ['sheet names repaired', true, 1],
            ['sheet name', false, 1],
        ]);
    });

    // A file's later rule wins a cell two rules name, and the writer cuts that cell out of the earlier rule. So the
    // rules compare by the cells each one decides, and a cell that changed its rule still differs.
    test('overlapping validation rules compare by the cells each one decides', () => {
        const list = (text: string): DataValidationRule => ({ type: 'list', options: [{ text }] });
        const cell = (row: number, column: number): Rect => [row, column, row, column];
        const column: Rect = [55, 4, 61, 4];
        const rules = (...entries: { ranges: Rect[]; value: string }[]) => [
            sheetOf({
                records: { validation: numbered(entries.map(({ ranges, value }) => ({ ranges, rule: list(value) }))) },
            }),
        ];
        const classify = (b: ListedSheet[]) =>
            classifyDifferences({
                warnings: new Map(),
                a: importedOf(
                    rules(
                        { ranges: [cell(54, 2), column], value: 'yes,no' },
                        { ranges: [cell(50, 4), cell(54, 2)], value: 'wall' },
                    ),
                ),
                b: importedOf(b),
                media: { a: new Map(), b: new Map() },
            }).map(({ kind, listed, count }) => [kind, listed, count]);
        expect(
            classify(
                rules({ ranges: [cell(50, 4), cell(54, 2)], value: 'wall' }, { ranges: [column], value: 'yes,no' }),
            ),
        ).toEqual([]);
        expect(
            classify(
                rules({ ranges: [cell(50, 4)], value: 'wall' }, { ranges: [cell(54, 2), column], value: 'yes,no' }),
            ),
        ).toEqual([['validation', false, 1]]);
    });

    // The audit reads which rule decides each cell on each side by itself, never through the writer's cut, so a cut
    // that gives a cell to the wrong rule, or drops a rule, shows.
    test("a cut that gives a cell to the wrong rule, or drops a rule the cap didn't count, differs", () => {
        const list = (text: string): DataValidationRule => ({ type: 'list', options: [{ text }] });
        const range = (row: number[], column: number[]): Rect => [row[0], column[0], row[1], column[1]];
        type Validations = ListedSheet['records']['validation'];
        const classify = (warnings: Map<string, number>, a: Validations, b: Validations) =>
            classifyDifferences({
                warnings,
                a: importedOf([sheetOf({ records: { validation: a } })]),
                b: importedOf([sheetOf({ records: { validation: b } })]),
                media: { a: new Map(), b: new Map() },
            }).map(({ kind, listed, count }) => [kind, listed, count]);
        // A cut that lets the lower rule keep the cell the higher one holds.
        const overlapping = numbered([
            { ranges: [range([0, 9], [0, 0])], rule: list('a') },
            { ranges: [range([4, 4], [0, 0])], rule: list('b') },
        ]);
        const reversed = numbered([
            { ranges: [range([4, 4], [0, 0])], rule: list('b') },
            { ranges: [range([0, 9], [0, 0])], rule: list('a') },
        ]);
        expect(classify(new Map(), overlapping, reversed)).toEqual([['validation', false, 1]]);
        // A rule the cuts leave past the range cap is dropped, which only the counted warning lists.
        const rows = Array.from({ length: 8192 }, (_, r) => range([r, r], [0, 9]));
        const cells = Array.from({ length: 8192 }, (_, i) => range([2 * i, 2 * i], [4, 4]));
        const capped = numbered([
            { ranges: rows, rule: list('a') },
            { ranges: cells, rule: list('b') },
        ]);
        const written = numbered([{ ranges: cells, rule: list('b') }]);
        expect(classify(new Map(), capped, written)).toEqual([['validation', false, 1]]);
        expect(classify(new Map([['validations-dropped', 1]]), capped, written)).toEqual([
            ['validations dropped', true, 1],
        ]);
    });

    // A rule over the whole sheet under many scattered cells. A cut of the whole grid at every range's edges makes a
    // block for each pair of edges, 16 times as many for the cells of one sheet as for the same cells over 16.
    test('a sheet-wide rule under many scattered cells costs what the cells do', async () => {
        const list = (text: string): DataValidationRule => ({ type: 'list', options: [{ text }] });
        const sheet = (value1: string, cells: number) => {
            const scattered = Array.from({ length: cells }, (_, i): Rect => [3 * i, 3 * i, 3 * i, 3 * i]);
            const validation = numbered([
                { ranges: [[0, 0, 1048575, 16383]], rule: list(value1) },
                { ranges: scattered, rule: list('b') },
            ]);
            return importedOf([sheetOf({ records: { validation } })]);
        };
        const media = { a: new Map(), b: new Map() };
        const compare = (cells: number) => {
            const [a, b] = [sheet('a', cells), sheet('c', cells)];
            return () => classifyDifferences({ warnings: new Map(), a, b, media });
        };
        const [many, few] = [compare(800), compare(50)];
        expect(many().map(({ kind, listed, count }) => [kind, listed, count])).toEqual([['validation', false, 1]]);
        // Four times the same cells on both sides, so that a fast machine too takes long enough to measure.
        const rounds = (run: () => void, times: number) => () => {
            for (let i = 0; i < times; i++) run();
        };
        const ratio = await costRatio({ run: rounds(many, 4) }, { run: rounds(few, 4 * 16) });
        expect(ratio).toBeLessThan(5);
    });

    test('a prompt cut to the length Excel holds is listed when the cut is counted', () => {
        const prompt = (help: string) => [
            sheetOf({
                records: {
                    validation: {
                        v: {
                            ranges: [[0, 0, 9, 0]],
                            order: 'a0',
                            rule: { type: 'number', condition: 'equal', values: [1], help },
                        },
                    },
                },
            }),
        ];
        const classify = (warnings: Map<string, number>, b: string) =>
            classifyDifferences({
                warnings,
                a: importedOf(prompt('p'.repeat(300))),
                b: importedOf(prompt(b)),
                media: { a: new Map(), b: new Map() },
            }).map(({ kind, listed, count }) => [kind, listed, count]);
        const counted = new Map([['validation-prompts-cut', 1]]);
        expect(classify(counted, 'p'.repeat(255))).toEqual([['validation prompts cut', true, 1]]);
        expect(classify(new Map(), 'p'.repeat(255))).toEqual([['validation', false, 1]]);
        expect(classify(counted, 'p'.repeat(254))).toEqual([['validation', false, 1]]);
    });

    // A location names a cell, so the writer's link to a sheet comes back a link to its A1, and to that sheet only.
    test("a link to a sheet that comes back as a link to the sheet's A1 is listed", () => {
        const linked = (link: CellLink) => [sheetOf({ id: 's1', cells: [[0, 0, { v: 'go', link }]] })];
        const classify = (b: CellLink) =>
            classifyDifferences({
                warnings: new Map(),
                a: importedOf(linked({ type: 'sheet', sheet: 's1' })),
                b: importedOf(linked(b)),
                media: { a: new Map(), b: new Map() },
            }).map(({ kind, listed, count }) => [kind, listed, count]);
        expect(classify({ type: 'range', ref: { sheet: 's1', rect: [0, 0, 0, 0] } })).toEqual([
            ['sheet links as cell links', true, 1],
        ]);
        expect(classify({ type: 'range', ref: { sheet: 's1', rect: [1, 1, 1, 1] } })).toEqual([
            ['cell link', false, 1],
        ]);
        expect(classify({ type: 'range', ref: { sheet: 's2', rect: [0, 0, 0, 0] } })).toEqual([
            ['cell link', false, 1],
        ]);
    });

    test("a picture over the same box whose media changed its type or its pixels differs, whatever it's named", () => {
        const image = (mediaName: string) => [
            sheetOf({ records: { image: { i: { index: 'a0', x: 0, y: 0, width: 10, height: 10, mediaName } } } }),
        ];
        const classify = (b: { contentType: string; width: number; height: number }) =>
            classifyDifferences({
                warnings: new Map(),
                a: importedOf(image('one.png')),
                b: importedOf(image('two.png')),
                media: {
                    a: new Map([['one.png', { contentType: 'image/png', width: 4, height: 4 }]]),
                    b: new Map([['two.png', b]]),
                },
            }).map(({ kind, listed, count }) => [kind, listed, count]);
        expect(classify({ contentType: 'image/png', width: 4, height: 4 })).toEqual([]);
        expect(classify({ contentType: 'image/jpeg', width: 4, height: 4 })).toEqual([['image', false, 1]]);
        expect(classify({ contentType: 'image/png', width: 2, height: 2 })).toEqual([['image', false, 1]]);
    });

    test('a chart whose series came back under other ids is alike, one whose series changed its colour is not', () => {
        // Two series, the second's first bar red, under the ids a source names them by.
        const bars = (ids: [string, string], color: string | null = null): ChartSpec => {
            const spec = defaultChartSpec('column', {
                source: 'inline',
                categories: ['a', 'b'],
                series: ids.map((id, i) => ({ id, name: `S${i}`, values: [i, i + 1] })),
            });
            const [first, second] = ids;
            return {
                ...spec,
                series: { ...spec.series, [first]: { ...chartSeriesStyle(spec, first), color } },
                points: { [second]: { 0: { color: '#ff0000' } } },
            };
        };
        const chart = (spec: ChartSpec) => [
            sheetOf({
                records: {
                    chart: { c: { index: 'a0', x: 0, y: 0, width: 10, height: 10, ...newChartSpecParts(spec) } },
                },
            }),
        ];
        const classify = (b: ChartSpec) =>
            classifyDifferences({
                warnings: new Map(),
                a: importedOf(chart(bars(['4F2A9C1E-0001', '4F2A9C1E-0002']))),
                b: importedOf(chart(b)),
                media: { a: new Map(), b: new Map() },
            }).map(({ kind, listed, count }) => [kind, listed, count]);
        expect(classify(bars(['x-0', 'x-1']))).toEqual([]);
        expect(classify(bars(['x-0', 'x-1'], '#00ff00'))).toEqual([['chart', false, 1]]);
    });
});
