// Audits an xlsx importer on a corpus. For each file it records the outcome, the import's time and peak memory, what
// the imported sheets hold per feature beside what the package's XML holds, and a fingerprint per cell, so compare can
// set two runs side by side. Its roundtrip command is the xlsx writer's gate. Every import runs in a child process of
// its own, so a hang or a blow-up is cut and recorded. A run with no valid arguments prints its usage.

import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isDateFormat } from '@workspace/formula/format';
import { parseA1Range, rangeToA1, toA1 } from '@workspace/formula/text';
import type { DataValidationRule, SingleRange } from '@workspace/lib/sheets';
import {
    cellFontName,
    coalescedRanges,
    orderedRules,
    rangesOverlap,
    SHEET_DEFAULT_FONT,
    SHEET_DEFAULT_FONT_SIZE,
} from '@workspace/lib/sheets';
import type { CellAttrs, CellContent, LineAttrs, Rect, SheetContent } from '@workspace/lib/sheets/ops';
import { isTexts } from '@workspace/lib/sheets/ops-validate';
import { resolveWebLink } from '@workspace/lib/validation';
import { unquoteSheetName } from '@workspace/sheet/engine';
import { peakRss } from '../lib/document/transform/peak-rss';
import type { SheetsImportJob } from '../lib/document/transform/protocol';
import { lossCounter } from '../lib/document/transform/protocol';
import { TRANSFORM_LIMITS } from '../lib/document/transform/runner';
import { sheetNames } from '../lib/export/sheets/xlsx/package';
import { cut } from '../lib/export/sheets/xlsx/strings';
import type { writeXlsx } from '../lib/export/sheets/xlsx/to-xlsx';
import type { readXlsx } from '../lib/import/sheets/from-xlsx';
import { CONTENT_TYPES_NS, PACKAGE_RELATIONSHIPS_NS, R_NS, SML_NS } from '../lib/ooxml/ooxml';
import { uriReference } from '../lib/ooxml/opc';
import { MAX_FORMULA_STRING_LENGTH, MAX_PROMPT_LENGTH, SPREADSHEETML } from '../lib/ooxml/spreadsheetml';
import type { ZipWriteEntry } from '../lib/ooxml/zip';
import { MAX_DECOMPRESSED_BYTES, openZip, writeZip } from '../lib/ooxml/zip';
import type {
    RoundtripDifference as BaseDifference,
    CorpusFile,
    DifferenceGroup,
    Listed,
    RoundtripGate,
    RoundtripMeta,
    RoundtripOptions,
} from './office-audit';
import {
    canonical,
    cellText,
    chartFields,
    chartsNotImported,
    classify,
    DEFAULT_MAX_RSS_MB,
    listCorpus,
    lossCounts,
    MB,
    message,
    officeMedia,
    roundtripChild,
    roundtripLine,
    runRoundtrip as runGate,
    seconds,
    spawnChild,
} from './office-audit';

const FEATURES = [
    ['sheets', 'Sheets'],
    ['hiddenSheets', 'Hidden sheets'],
    ['tabColors', 'Tab colours'],
    ['cells', 'Cells with a value'],
    ['numbers', 'Number cells'],
    ['dates', 'Date cells'],
    ['texts', 'Text cells'],
    ['booleans', 'Boolean cells'],
    ['errors', 'Error cells'],
    ['richText', 'Rich text cells'],
    ['formulas', 'Formulas'],
    ['sharedFormulas', 'Shared formula copies'],
    ['bold', 'Bold cells'],
    ['italic', 'Italic cells'],
    ['underline', 'Underlined cells'],
    ['strike', 'Struck-through cells'],
    ['font', 'Cells with a font'],
    ['size', 'Cells with a font size'],
    ['color', 'Cells with a text colour'],
    ['fill', 'Cells with a fill'],
    ['borders', 'Cells with borders'],
    ['alignment', 'Aligned cells'],
    ['wrap', 'Wrapped cells'],
    ['rotation', 'Rotated cells'],
    ['numberFormats', 'Cells with a number format'],
    ['merges', 'Merges'],
    ['columnWidths', 'Column widths'],
    ['rowHeights', 'Row heights'],
    ['hiddenRows', 'Hidden rows'],
    ['hiddenColumns', 'Hidden columns'],
    ['frozen', 'Frozen panes'],
    ['gridlinesOff', 'Sheets without gridlines'],
    ['filters', 'Filters'],
    ['conditionalFormats', 'Conditional format rules'],
    ['validations', 'Validated cells'],
    ['hyperlinks', 'Hyperlinks'],
    ['images', 'Images'],
    ['charts', 'Charts'],
    ['text', 'Text (characters)'],
] as const;

export type Feature = (typeof FEATURES)[number][0];

// What the snapshot can't tell: a shared formula's copy is a formula like any other there.
const SOURCE_ONLY = new Set<Feature>(['sharedFormulas']);

// Compared per sheet as a whole, in the sheet's own shape: its fields, its lines, its looks laid out and its records
// of each type.
const RECORD_TYPES = [
    'merge',
    'filter',
    'filterColumn',
    'comment',
    'conditionalFormat',
    'validation',
    'image',
    'chart',
] as const;

// A cell's three faces, each fingerprinted: what it holds, how it computes it, and how it looks.
const FACETS = ['value', 'formula', 'look'] as const;
type Facet = (typeof FACETS)[number];

// The corner of each sheet whose cells keep their text, so a difference found there reads as what changed.
const SAMPLE_ROWS = 10;
const SAMPLE_COLUMNS = 26;

// Wider than any sheet: a cell's row and column as one number.
const ROW_STRIDE = 1_048_576;
const LAST_ROW = ROW_STRIDE - 1;
const LAST_COLUMN = 16_383;

type Outcome = 'ok' | 'refused' | 'crash' | 'timeout' | 'memory';

type SheetSummary = { name: string; cells: number; hashes: Record<string, number> };

// What the gzipped cells file holds: per sheet, flat [r, c, value, formula, look] fingerprints, and the sampled
// corner's texts by `r_c`, one per facet.
type Cells = { prints: [string, number[]][]; sample: Record<string, Record<string, string[]>> };

type Snapshot = { counts: Map<Feature, number>; sheets: SheetSummary[]; cells: Cells };

type FileResult = {
    file: string;
    bytes: number;
    outcome: Outcome;
    status?: number;
    error?: string;
    ms: number;
    cpuMs?: number;
    rssMb: number;
    imported: Record<string, number>;
    source: Record<string, number>;
    sourceError?: string;
    auditError?: string;
    sheets: SheetSummary[];
};

type RunMeta = {
    name: string;
    importer: string;
    corpora: string[];
    files: number;
    outcomes: Partial<Record<Outcome, number>>;
    importMs: number;
    maxRssMb: number;
    totalMs: number;
    load: [number, number];
};

// What the child reports, one JSON line each, in this order; a child cut short leaves the lines it wrote.
type ChildReport =
    | {
          kind: 'import';
          outcome: 'ok' | 'refused' | 'crash';
          status?: number;
          error?: string;
          ms: number;
          cpuMs: number;
          rssMb: number;
      }
    | { kind: 'snapshot'; imported: Record<string, number>; sheets: SheetSummary[] }
    | { kind: 'source'; source: Record<string, number> }
    | { kind: 'source'; error: string };

function bump(counts: Map<Feature, number>, feature: Feature, n = 1): void {
    if (n > 0) counts.set(feature, (counts.get(feature) ?? 0) + n);
}

const size = (value: object | undefined) => (value ? Object.keys(value).length : 0);

// A sheet's bands as runs per column block: each block covers its columns up to the next block's first, and each run
// its rows up to the next run's start, wearing the look it names, 0 the plain one.
type Block = { first: number; starts: number[]; looks: number[] };

function blocksOf(sheet: SheetContent): Block[] {
    const blocks: Block[] = [];
    for (let at = 0; at < sheet.bands.length; at += 2 + 2 * sheet.bands[at + 1]) {
        const block: Block = { first: sheet.bands[at], starts: [], looks: [] };
        for (let pair = at + 2; pair < at + 2 + 2 * sheet.bands[at + 1]; pair += 2) {
            block.starts.push(sheet.bands[pair]);
            block.looks.push(sheet.bands[pair + 1]);
        }
        blocks.push(block);
    }
    return blocks;
}

// The last index whose entry is at most `at`, or -1.
function lastAtMost(sorted: readonly number[], at: number): number {
    let [low, high] = [0, sorted.length - 1];
    while (low <= high) {
        const middle = (low + high) >> 1;
        if (sorted[middle] <= at) low = middle + 1;
        else high = middle - 1;
    }
    return high;
}

// The look a sheet's bands give a place, `firsts` its blocks' first columns.
function lookIn(
    sheet: SheetContent,
    blocks: readonly Block[],
    firsts: readonly number[],
    row: number,
    column: number,
): CellAttrs {
    const block = blocks[lastAtMost(firsts, column)];
    const id = block ? (block.looks[lastAtMost(block.starts, row)] ?? 0) : 0;
    return id === 0 ? {} : (sheet.looks[id - 1] ?? {});
}

// An import's sheets, their formulas naming its texts.
type Imported = { sheets: readonly SheetContent[]; formulas: readonly string[] };

// A sheet's cells one by one, each with what it holds, its formula as text, as the audit compares them field by field.
function cellsOf(sheet: SheetContent, formulas: readonly string[]): [row: number, column: number, cell: CellContent][] {
    return sheet.cells.flatMap(([column, top, ...run]) =>
        run.map((cell, at): [number, number, CellContent] => {
            if (typeof cell !== 'object') return [top + at, column, { v: cell }];
            if (Array.isArray(cell)) return [top + at, column, { f: formulas[cell[0]], v: cell[1], e: cell[2] }];
            return [top + at, column, { ...cell, f: cell.f === undefined ? undefined : formulas[cell.f] }];
        }),
    );
}

function facetsOf(cell: CellContent, look: CellAttrs): [string, string, string] {
    return [canonical({ v: cell.v, e: cell.e, s: cell.s }), cell.f ?? '', canonical(look)];
}

// The lines one by one, as the source counts them.
const linesWith = (lines: SheetContent['rows'], has: (attrs: LineAttrs) => boolean) =>
    lines.reduce((sum, [[first, last], attrs]) => sum + (has(attrs) ? last - first + 1 : 0), 0);

// ── Imported: what the sheets hold ──────────────────────────────────────────────────────────────────────────────

export function tallySheets({ sheets, formulas }: Imported): Snapshot {
    const counts = new Map<Feature, number>();
    const summaries: SheetSummary[] = [];
    const cells: Cells = { prints: [], sample: {} };
    for (const sheet of sheets) {
        const { fields, records } = sheet;
        const blocks = blocksOf(sheet);
        const firsts = blocks.map(({ first }) => first);
        bump(counts, 'sheets');
        if (fields.hide) bump(counts, 'hiddenSheets');
        if (fields.color) bump(counts, 'tabColors');
        const prints: number[] = [];
        const corner: Record<string, string[]> = {};
        for (const [r, c, cell] of cellsOf(sheet, formulas)) {
            const look = lookIn(sheet, blocks, firsts, r, c);
            const facets = facetsOf(cell, look);
            prints.push(r, c, ...facets.map((facet) => Bun.hash.crc32(facet)));
            if (r < SAMPLE_ROWS && c < SAMPLE_COLUMNS) corner[`${r}_${c}`] = facets;
            const value = cell.v;
            const runs = cell.s ?? [];
            if ((value !== undefined && value !== '') || runs.length > 0) bump(counts, 'cells');
            if (cell.e === 1) bump(counts, 'errors');
            else if (typeof value === 'number' && look.fa !== undefined && isDateFormat(look.fa)) bump(counts, 'dates');
            else if (typeof value === 'number') bump(counts, 'numbers');
            else if (typeof value === 'boolean') bump(counts, 'booleans');
            else if ((typeof value === 'string' && value !== '') || runs.length > 0) bump(counts, 'texts');
            if (runs.length > 1) bump(counts, 'richText');
            if (cell.f) bump(counts, 'formulas');
            if (look.bl === 1) bump(counts, 'bold');
            if (look.it === 1) bump(counts, 'italic');
            if (look.un) bump(counts, 'underline');
            if (look.cl === 1) bump(counts, 'strike');
            if (look.ff !== undefined) bump(counts, 'font');
            if (look.fs !== undefined) bump(counts, 'size');
            if (look.fc !== undefined) bump(counts, 'color');
            if (look.bg !== undefined) bump(counts, 'fill');
            if (look.bdt || look.bdb || look.bdl || look.bdr || look.bdd) bump(counts, 'borders');
            if (look.ht !== undefined || look.vt !== undefined) bump(counts, 'alignment');
            if (look.tb === '2') bump(counts, 'wrap');
            if (look.rt) bump(counts, 'rotation');
            if (cell.link) bump(counts, 'hyperlinks');
            if (look.fa && look.fa !== 'General') bump(counts, 'numberFormats');
            const text = typeof value === 'string' ? value.length : 0;
            bump(counts, 'text', text || runs.reduce((sum, run) => sum + run.v.length, 0));
        }
        bump(counts, 'merges', size(records.merge));
        bump(
            counts,
            'columnWidths',
            linesWith(sheet.columns, ({ size }) => size !== undefined),
        );
        bump(
            counts,
            'rowHeights',
            linesWith(sheet.rows, ({ size }) => size !== undefined),
        );
        bump(
            counts,
            'hiddenRows',
            linesWith(sheet.rows, ({ hidden }) => hidden === 1),
        );
        bump(
            counts,
            'hiddenColumns',
            linesWith(sheet.columns, ({ hidden }) => hidden === 1),
        );
        if (fields.frozenRows || fields.frozenColumns) bump(counts, 'frozen');
        if (fields.grid === 0) bump(counts, 'gridlinesOff');
        if (size(records.filter) > 0) bump(counts, 'filters');
        bump(counts, 'conditionalFormats', size(records.conditionalFormat));
        bump(counts, 'validations', size(records.validation));
        bump(counts, 'images', size(records.image));
        bump(counts, 'charts', size(records.chart));
        const { name: _name, order: _order, ...rest } = fields;
        const looks = blocks.map(({ first, starts, looks: ids }) => [
            first,
            starts.map((start, i) => [start, ids[i] === 0 ? {} : sheet.looks[ids[i] - 1]]),
        ]);
        const hashes = Object.fromEntries([
            ['fields', Bun.hash.crc32(canonical(rest))],
            ['rows', Bun.hash.crc32(canonical(sheet.rows))],
            ['columns', Bun.hash.crc32(canonical(sheet.columns))],
            ['looks', Bun.hash.crc32(canonical(looks))],
            // Each type's records whatever ids an import gave them.
            ...RECORD_TYPES.map((type) => {
                const held = Object.values(records[type] ?? {}).map((record) => canonical(record));
                return [type, Bun.hash.crc32(canonical(held.sort()))];
            }),
        ]);
        summaries.push({ name: fields.name, cells: prints.length / 5, hashes });
        cells.prints.push([fields.name, prints]);
        cells.sample[fields.name] = corner;
    }
    return { counts, sheets: summaries, cells };
}

// ── Source: what the package's XML holds ────────────────────────────────────────────────────────────────────────

// Any namespace prefix, as a Strict or prefixed package writes them.
const P = '(?:[\\w.-]+:)?';
const tag = (pattern: string) => new RegExp(pattern.replaceAll('§', P), 'g');

// Counted in the snapshot's units: cells, merges, columns, rows, rules and links one by one.
const SHEET_RULES: [Feature, RegExp][] = [
    ['tabColors', tag('<§tabColor\\s')],
    ['cells', tag('<§(?:v|is)>')],
    ['errors', tag('<§c\\s[^>]*\\bt="e"')],
    ['formulas', tag('<§f[\\s>/]')],
    // A copy names its group and no range: the range is its anchor's.
    ['sharedFormulas', tag('<§f\\s(?![^>]*\\bref=)[^>]*\\bt="shared"')],
    ['merges', tag('<§mergeCell\\s')],
    ['rowHeights', tag('<§row\\s[^>]*\\bcustomHeight="(?:1|true)"')],
    ['hiddenRows', tag('<§row\\s[^>]*\\bhidden="(?:1|true)"')],
    ['frozen', tag('<§pane\\s[^>]*\\bstate="frozen')],
    ['gridlinesOff', tag('<§sheetView\\s[^>]*\\bshowGridLines="(?:0|false)"')],
    ['filters', tag('<§autoFilter[\\s>/]')],
    ['conditionalFormats', tag('<§cfRule\\s')],
    ['hyperlinks', tag('<§hyperlink\\s')],
];
const COLUMN = tag('<§col\\s([^>]*)>');
const HIDDEN_SHEET = tag('<§sheet\\s[^>]*\\bstate="(?:hidden|veryHidden)"');
const SHEET_ENTRY = tag('<§sheet\\s');
const PICTURE = tag('<§pic>');
const OFFICE_DOCUMENT = /<Relationship\s[^>]*Type="[^"]*\/officeDocument"[^>]*>/;
const PART = /^[^/]+\.xml$/;
const MAX_COLUMN = 16_384;

function attribute(attributes: string, name: string): string | undefined {
    return new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attributes)?.[1];
}

export function tallySource(bytes: Uint8Array): Map<Feature, number> {
    const zip = openZip(bytes);
    const latin1 = new TextDecoder('latin1');
    const read = (part: string) => {
        const data = zip.read(part);
        return data ? latin1.decode(data) : '';
    };
    const relationship = OFFICE_DOCUMENT.exec(read('_rels/.rels'))?.[0] ?? '';
    const workbook = (attribute(relationship, 'Target') ?? 'xl/workbook.xml').replace(/^\//, '');
    const base = path.posix.dirname(workbook);
    // The part's name in the folder beside the workbook, if it is there.
    const inFolder = (name: string, folder: string) => {
        const prefix = base === '.' ? `${folder}/` : `${base}/${folder}/`;
        return name.startsWith(prefix) ? name.slice(prefix.length) : '';
    };
    const counts = new Map<Feature, number>();
    const book = read(workbook);
    bump(counts, 'sheets', book.match(SHEET_ENTRY)?.length ?? 0);
    bump(counts, 'hiddenSheets', book.match(HIDDEN_SHEET)?.length ?? 0);
    for (const name of zip.names()) {
        // Not Excel 2016's chartEx parts, which the reader leaves out.
        if (/^chart(?!Ex)[^/]*\.xml$/.test(inFolder(name, 'charts'))) bump(counts, 'charts');
        if (PART.test(inFolder(name, 'drawings'))) bump(counts, 'images', read(name).match(PICTURE)?.length ?? 0);
        if (!PART.test(inFolder(name, 'worksheets'))) continue;
        const xml = read(name);
        for (const [feature, rule] of SHEET_RULES) bump(counts, feature, xml.match(rule)?.length ?? 0);
        for (const [, attributes] of xml.matchAll(COLUMN)) {
            const min = Number(attribute(attributes, 'min'));
            const max = Math.min(Number(attribute(attributes, 'max')), MAX_COLUMN);
            const columns = min >= 1 && max >= min ? max - min + 1 : 0;
            if (attribute(attributes, 'width')) bump(counts, 'columnWidths', columns);
            if (/^(?:1|true)$/.test(attribute(attributes, 'hidden') ?? '')) bump(counts, 'hiddenColumns', columns);
        }
    }
    return counts;
}

// ── Running an importer ─────────────────────────────────────────────────────────────────────────────────────────

// A package of the given sheets, each body what its <worksheet> holds, a stylesheet of one bold differential format,
// and any more parts.
export function xlsxPackage(
    sheets: { name: string; body: string; state?: 'hidden' | 'veryHidden' }[],
    parts: ZipWriteEntry[] = [],
): Uint8Array {
    const relationships = (list: string) =>
        `<Relationships xmlns="${PACKAGE_RELATIONSHIPS_NS}">${list}</Relationships>`;
    const numbered = sheets.map((sheet, index) => ({ ...sheet, n: index + 1 }));
    return writeZip([
        {
            name: '[Content_Types].xml',
            data: `<Types xmlns="${CONTENT_TYPES_NS}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${SPREADSHEETML}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${SPREADSHEETML}.styles+xml"/>${numbered.map(({ n }) => `<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="${SPREADSHEETML}.worksheet+xml"/>`).join('')}</Types>`,
        },
        {
            name: '_rels/.rels',
            data: relationships(`<Relationship Id="rId1" Type="${R_NS}/officeDocument" Target="xl/workbook.xml"/>`),
        },
        {
            name: 'xl/workbook.xml',
            data: `<workbook xmlns="${SML_NS}" xmlns:r="${R_NS}"><sheets>${numbered.map(({ name, state, n }) => `<sheet name="${name}" sheetId="${n}"${state ? ` state="${state}"` : ''} r:id="rId${n}"/>`).join('')}</sheets></workbook>`,
        },
        {
            name: 'xl/_rels/workbook.xml.rels',
            data: relationships(
                `<Relationship Id="rIdStyles" Type="${R_NS}/styles" Target="styles.xml"/>${numbered
                    .map(
                        ({ n }) =>
                            `<Relationship Id="rId${n}" Type="${R_NS}/worksheet" Target="worksheets/sheet${n}.xml"/>`,
                    )
                    .join('')}`,
            ),
        },
        {
            name: 'xl/styles.xml',
            data: `<styleSheet xmlns="${SML_NS}"><fonts count="1"><font/></fonts><fills count="1"><fill/></fills><borders count="1"><border/></borders><cellXfs count="1"><xf/></cellXfs><dxfs count="1"><dxf><font><b/></font></dxf></dxfs></styleSheet>`,
        },
        ...numbered.map(({ body, n }) => ({
            name: `xl/worksheets/sheet${n}.xml`,
            data: `<worksheet xmlns="${SML_NS}" xmlns:r="${R_NS}">${body}</worksheet>`,
        })),
        ...parts,
    ]);
}

// Imported before the file, so the modules an importer loads on first use don't count as the file's time.
const WARM_UP = xlsxPackage([{ name: 'S', body: '<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>' }]);

const DEFAULT_IMPORTER = path.join(import.meta.dir, '../lib/import/sheets/from-xlsx.ts');
const DEFAULT_TIMEOUT_MS = TRANSFORM_LIMITS.import.deadlineMs;
const OUTCOMES: Outcome[] = ['ok', 'refused', 'crash', 'timeout', 'memory'];

const DEFAULT_WRITER = path.join(import.meta.dir, '../lib/export/sheets/xlsx/to-xlsx.ts');

// Another importer may answer synchronously.
type Read = { sheets: unknown; formulas: unknown };
type Importer = (...args: Parameters<typeof readXlsx>) => Read | Promise<Read>;

// Every import reads a workbook of its own, each sheet under its place's id.
const READ_OPTIONS: Parameters<typeof readXlsx>[1] = {
    maxMediaBytes: MAX_DECOMPRESSED_BYTES,
    reserved: [],
    sheetId: (index) => `sheet-${index}`,
};

function isImporter(value: unknown): value is Importer {
    return typeof value === 'function';
}

function isWriter(value: unknown): value is typeof writeXlsx {
    return typeof value === 'function';
}

function isSheets(value: unknown): value is SheetContent[] {
    return (
        Array.isArray(value) &&
        value.every(
            (sheet) => isRecord(sheet) && isRecord(sheet['fields']) && typeof sheet['fields']['name'] === 'string',
        )
    );
}

// A workbook or template, or one a download suffixed (Zenodo's name.xlsx__content).
const WORKBOOK = /\.xl[st][xm](?![a-z0-9])/i;

async function importOne(
    file: CorpusFile,
    options: { importer: string; timeoutMs: number; maxRssMb: number; cells: string; reports: string },
): Promise<FileResult> {
    fs.mkdirSync(path.dirname(options.cells), { recursive: true });
    const { reports, cut, observedMb, wallMs, why } = await spawnChild<ChildReport>(
        import.meta.path,
        ['child', file.absolute, '--importer', options.importer, '--cells', options.cells],
        options,
    );
    const imported = reports.find((report) => report.kind === 'import');
    const snapshot = reports.find((report) => report.kind === 'snapshot');
    const source = reports.find((report) => report.kind === 'source');
    return {
        file: file.key,
        bytes: fs.statSync(file.absolute).size,
        outcome: imported?.outcome ?? cut ?? 'crash',
        status: imported?.status,
        error: imported ? imported.error : why,
        ms: Math.round(imported?.ms ?? (cut === 'timeout' ? options.timeoutMs : wallMs)),
        cpuMs: imported && Math.round(imported.cpuMs),
        rssMb: Math.round(imported?.rssMb ?? observedMb),
        imported: snapshot?.imported ?? {},
        source: source && 'source' in source ? source.source : {},
        sourceError: source ? ('error' in source ? source.error : undefined) : why,
        auditError: imported?.outcome === 'ok' && !snapshot ? why : undefined,
        sheets: snapshot?.sheets ?? [],
    };
}

// The child is handed only the file's path, so its peak memory is that import's alone and nothing in a corpus is ever
// run. The importer module exports `readXlsx` with the signature of ours.
export async function runAudit(options: {
    corpora: string[];
    out: string;
    importer?: string;
    name: string;
    timeoutMs?: number;
    maxRssMb?: number;
}): Promise<RunMeta> {
    const started = performance.now();
    const load = os.loadavg()[0];
    const importer = path.resolve(options.importer ?? DEFAULT_IMPORTER);
    const files = listCorpus(options.corpora, WORKBOOK, 'workbooks');
    fs.mkdirSync(options.out, { recursive: true });
    for (const folder of ['files', 'cells'])
        fs.rmSync(path.join(options.out, folder), { recursive: true, force: true });
    const results: FileResult[] = [];
    for (const [index, file] of files.entries()) {
        const result = await importOne(file, {
            importer,
            timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
            maxRssMb: options.maxRssMb ?? DEFAULT_MAX_RSS_MB,
            cells: path.join(options.out, 'cells', `${file.key}.json.gz`),
            reports: path.join(options.out, 'child.jsonl'),
        });
        results.push(result);
        const target = path.join(options.out, 'files', `${file.key}.json`);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, `${JSON.stringify(result)}\n`);
        console.log(
            `[${index + 1}/${files.length}] ${file.key}: ${result.outcome}${result.status ? ` ${result.status}` : ''}, ${result.ms} ms, ${result.rssMb} MB`,
        );
    }
    const meta: RunMeta = {
        name: options.name,
        importer,
        corpora: options.corpora.map((corpus) => path.resolve(corpus)),
        files: results.length,
        outcomes: Object.fromEntries(
            OUTCOMES.map((outcome) => [outcome, results.filter((result) => result.outcome === outcome).length]),
        ),
        importMs: results.reduce((sum, result) => sum + result.ms, 0),
        maxRssMb: Math.max(...results.map((result) => result.rssMb)),
        totalMs: Math.round(performance.now() - started),
        load: [load, os.loadavg()[0]],
    };
    fs.writeFileSync(path.join(options.out, 'run.json'), `${JSON.stringify(meta, null, 2)}\n`);
    fs.writeFileSync(path.join(options.out, 'summary.md'), summaryMarkdown(meta, results));
    return meta;
}

// The child: imports one file, then tallies what it made and what the package holds, reporting after each step.
async function child(file: string, options: { importer: string; cells: string; reports: string }): Promise<void> {
    const report = (line: ChildReport) => fs.appendFileSync(options.reports, `${JSON.stringify(line)}\n`);
    const module: unknown = await import(options.importer);
    const importer = typeof module === 'object' && module !== null && 'readXlsx' in module && module.readXlsx;
    if (!isImporter(importer)) throw new Error(`${options.importer} exports no readXlsx`);
    // A failed warm-up is the file's to show.
    await Promise.resolve()
        .then(() => importer(Buffer.from(WARM_UP), READ_OPTIONS))
        .catch(() => undefined);
    const data = Buffer.from(await Bun.file(file).arrayBuffer());
    const cpu = process.cpuUsage();
    const started = performance.now();
    const outcome = await Promise.resolve()
        .then(() => importer(data, READ_OPTIONS))
        .then(
            ({ sheets, formulas }) => ({ sheets, formulas }),
            (error: unknown) => ({ error }),
        );
    const used = process.cpuUsage(cpu);
    const measured = {
        ms: performance.now() - started,
        cpuMs: (used.user + used.system) / 1000,
        rssMb: peakRss() / MB,
    };
    if ('error' in outcome) {
        const { error } = outcome;
        const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined;
        report(
            typeof status === 'number'
                ? { kind: 'import', outcome: 'refused', status, error: message(error), ...measured }
                : { kind: 'import', outcome: 'crash', error: message(error), ...measured },
        );
    } else if (!isSheets(outcome.sheets) || !isTexts(outcome.formulas)) {
        report({ kind: 'import', outcome: 'crash', error: 'malformed result', ...measured });
    } else {
        report({ kind: 'import', outcome: 'ok', ...measured });
        const snapshot = tallySheets({ sheets: outcome.sheets, formulas: outcome.formulas });
        fs.writeFileSync(options.cells, Bun.gzipSync(JSON.stringify(snapshot.cells)));
        report({ kind: 'snapshot', imported: Object.fromEntries(snapshot.counts), sheets: snapshot.sheets });
    }
    try {
        report({ kind: 'source', source: Object.fromEntries(tallySource(data)) });
    } catch (error) {
        report({ kind: 'source', error: message(error) });
    }
}

// ── Reports ─────────────────────────────────────────────────────────────────────────────────────────────────────

type Row = { files: number; source: number; imported: number; matched: number };

// A feature the source counts keeps each file's min(imported, source); a crash keeps nothing.
function aggregate(results: FileResult[]): Map<Feature, Row> {
    const rows = new Map<Feature, Row>(
        FEATURES.map(([feature]) => [feature, { files: 0, source: 0, imported: 0, matched: 0 }]),
    );
    for (const result of results) {
        for (const [feature, row] of rows) {
            const source = result.source[feature] ?? 0;
            const imported = result.imported[feature] ?? 0;
            if (source > 0 || imported > 0) row.files++;
            row.source += source;
            row.imported += imported;
            row.matched += Math.min(source, imported);
        }
    }
    return rows;
}

const counted = (feature: Feature, row: Row | undefined) => !SOURCE_ONLY.has(feature) && !!row && row.source > 0;

function kept(feature: Feature, row: Row | undefined): string {
    return row && counted(feature, row) ? `${((row.matched / row.source) * 100).toFixed(1)}%` : '–';
}

function median(values: number[]): number {
    const sorted = values.toSorted((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

const outcomeOf = (result: FileResult | undefined) =>
    result ? `${result.outcome}${result.status ? ` ${result.status}` : ''}` : '–';

const TOP_FILES = 15;

function summaryMarkdown(meta: RunMeta, results: FileResult[]): string {
    const rows = aggregate(results);
    const refusals = new Map<string, number>();
    for (const result of results) {
        if (result.outcome === 'ok') continue;
        const key = `| ${outcomeOf(result)} | ${cellText(result.error ?? '')} |`;
        refusals.set(key, (refusals.get(key) ?? 0) + 1);
    }
    const top = (by: (result: FileResult) => number) =>
        results
            .toSorted((a, b) => by(b) - by(a))
            .slice(0, TOP_FILES)
            .map(
                (result) =>
                    `| ${result.file} | ${outcomeOf(result)} | ${result.ms} | ${result.cpuMs ?? '–'} | ${result.rssMb} | ${(result.bytes / MB).toFixed(1)} |`,
            );
    const header = ['| File | Outcome | Import ms | CPU ms | Peak RSS MB | File MB |', '|---|---|---:|---:|---:|---:|'];
    return [
        `# xlsx audit: ${meta.name}`,
        '',
        `Importer \`${meta.importer}\` on ${meta.corpora.map((corpus) => `\`${corpus}\``).join(', ')}.`,
        '',
        '| Total | |',
        '|---|---|',
        `| Files | ${meta.files} |`,
        ...OUTCOMES.map((outcome) => `| ${outcome} | ${meta.outcomes[outcome] ?? 0} |`),
        `| Unreadable sources | ${results.filter((result) => result.sourceError).length} |`,
        `| Import time | ${seconds(meta.importMs)} |`,
        `| Peak RSS, largest | ${meta.maxRssMb} MB |`,
        `| Peak RSS, median | ${median(results.map((result) => result.rssMb))} MB |`,
        `| Total time | ${seconds(meta.totalMs)} |`,
        `| Load average | ${meta.load.map((load) => load.toFixed(1)).join(' → ')} |`,
        '',
        '## Not imported',
        '',
        '| Outcome | Message | Files |',
        '|---|---|---:|',
        ...[...refusals].sort(([, a], [, b]) => b - a).map(([key, n]) => `${key} ${n} |`),
        '',
        '## Slowest',
        '',
        ...header,
        ...top((result) => result.ms),
        '',
        '## Largest peak RSS',
        '',
        ...header,
        ...top((result) => result.rssMb),
        '',
        '## Features',
        '',
        `Imported is what the sheets hold; source what the package's XML holds, counted in the same units where it can be (cells, merges, columns, rows, rules and links one by one) and left out where it can't (styles, validated cells). Kept is the sum of each file's min(imported, source) over the source; a file not imported keeps nothing. Peak RSS is the child's whole process, the importer's modules included.`,
        '',
        '| Feature | Files | Source | Imported | Kept |',
        '|---|---:|---:|---:|---:|',
        ...FEATURES.map(([feature, label]) => {
            const row = rows.get(feature);
            const imported = SOURCE_ONLY.has(feature) ? '–' : (row?.imported ?? 0);
            return `| ${label} | ${row?.files ?? 0} | ${row?.source || '–'} | ${imported} | ${kept(feature, row)} |`;
        }),
        '',
    ].join('\n');
}

function readRun(out: string): { meta: RunMeta; results: Map<string, FileResult> } {
    const meta: RunMeta = JSON.parse(fs.readFileSync(path.join(out, 'run.json'), 'utf8'));
    const results = new Map<string, FileResult>();
    for (const file of [...new Bun.Glob('**/*.json').scanSync(path.join(out, 'files'))].sort()) {
        const result: FileResult = JSON.parse(fs.readFileSync(path.join(out, 'files', file), 'utf8'));
        results.set(result.file, result);
    }
    return { meta, results };
}

function readCells(out: string, file: string): Cells {
    const target = path.join(out, 'cells', `${file}.json.gz`);
    return fs.existsSync(target)
        ? JSON.parse(new TextDecoder().decode(Bun.gunzipSync(fs.readFileSync(target))))
        : { prints: [], sample: {} };
}

function readList(list: string): Set<string> {
    return new Set(
        fs
            .readFileSync(list, 'utf8')
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => line && !line.startsWith('#')),
    );
}

type Difference = Facet | 'only in A' | 'only in B';
type Example = { file: string; at: string; a: string; b: string; sampled: boolean };

const EXAMPLES_PER_FILE = 2;
const EXAMPLES = 12;
// Beyond noise: the study's machine ran at a load of 8 to 10.
const TIME_NOISE = { total: 1.1, file: 1.5, floor: 250 };
const RSS_NOISE = { total: 1.1, file: 1.25, floor: 64 };

// B worse than A beyond both the ratio and the floor.
const worse = (b: number, a: number, ratio: number, floor: number) => b > a * ratio && b - a > floor;

// Cell by cell, sheets matched by name: the cells each facet differs in, those only one run holds, and examples, the
// sampled corner's first.
function diffCells(outA: string, outB: string, file: string) {
    const counts = new Map<Difference, number>();
    const examples = new Map<Difference, Example[]>();
    const cellsA = readCells(outA, file);
    const cellsB = readCells(outB, file);
    const printsA = new Map(cellsA.prints);
    const note = (kind: Difference, sheet: string, r: number, c: number, facet: number) => {
        counts.set(kind, (counts.get(kind) ?? 0) + 1);
        const list = examples.get(kind) ?? [];
        examples.set(kind, list);
        const text = (cells: Cells) => cells.sample[sheet]?.[`${r}_${c}`]?.[facet] ?? '';
        const sampled = r < SAMPLE_ROWS && c < SAMPLE_COLUMNS;
        const example = { file, at: `${sheet}!${toA1(r, c)}`, a: text(cellsA), b: text(cellsB), sampled };
        const unsampled = list.findIndex((listed) => !listed.sampled);
        if (list.length < EXAMPLES_PER_FILE) list.push(example);
        else if (sampled && unsampled >= 0) list[unsampled] = example;
    };
    for (const [sheet, b] of cellsB.prints) {
        const a = printsA.get(sheet);
        if (!a) continue;
        const left = new Map<number, number>();
        for (let i = 0; i < a.length; i += 5) left.set(a[i] * ROW_STRIDE + a[i + 1], i);
        for (let i = 0; i < b.length; i += 5) {
            const j = left.get(b[i] * ROW_STRIDE + b[i + 1]);
            if (j === undefined) {
                note('only in B', sheet, b[i], b[i + 1], 0);
                continue;
            }
            left.delete(b[i] * ROW_STRIDE + b[i + 1]);
            for (const [index, facet] of FACETS.entries()) {
                if (a[j + 2 + index] !== b[i + 2 + index]) note(facet, sheet, b[i], b[i + 1], index);
            }
        }
        for (const j of left.values()) note('only in A', sheet, a[j], a[j + 1], 0);
    }
    return { counts, examples };
}

export function compareRuns(
    outA: string,
    outB: string,
    options: { heldout?: string; set?: 'tuned' | 'heldout' } = {},
): string {
    const a = readRun(outA);
    const b = readRun(outB);
    const heldout = options.heldout ? readList(options.heldout) : undefined;
    const inSet = (file: string) => !heldout || !options.set || heldout.has(file) === (options.set === 'heldout');
    const files = [...a.results.keys()].filter((file) => b.results.has(file) && inSet(file));
    const pairs = files.flatMap((file) => {
        const fa = a.results.get(file);
        const fb = b.results.get(file);
        return fa && fb ? [{ file, fa, fb }] : [];
    });
    const [nameA, nameB] = [a.meta.name, b.meta.name];
    const resultsA = pairs.map(({ fa }) => fa);
    const resultsB = pairs.map(({ fb }) => fb);
    const rowsA = aggregate(resultsA);
    const rowsB = aggregate(resultsB);

    // 1. Outcomes.
    const changed = pairs.filter(({ fa, fb }) => outcomeOf(fa) !== outcomeOf(fb));
    const lost = changed.filter(({ fa, fb }) => fa.outcome === 'ok' && fb.outcome !== 'ok');
    const capped = lost.filter(({ fb }) => fb.outcome === 'refused' && fb.status === 413);
    const broken = lost.length - capped.length;

    // 2. Features, and cell by cell.
    const below = FEATURES.filter(([feature]) => {
        const ra = rowsA.get(feature);
        const rb = rowsB.get(feature);
        if (!ra || !rb || !counted(feature, ra)) return false;
        return Math.round((rb.matched / rb.source) * 1000) < Math.round((ra.matched / ra.source) * 1000);
    });
    const differences = new Map<Difference, { cells: number; files: number; examples: Example[] }>();
    const sheetDiffs = new Map<string, { sheets: number; examples: string[] }>();
    const noteSheet = (feature: string, file: string, sheet: string) => {
        const entry = sheetDiffs.get(feature) ?? { sheets: 0, examples: [] };
        sheetDiffs.set(feature, entry);
        entry.sheets++;
        if (entry.examples.length < 5) entry.examples.push(`${file} ${sheet}`);
    };
    let sheetsCompared = 0;
    for (const { file, fa, fb } of pairs) {
        if (fa.outcome !== 'ok' || fb.outcome !== 'ok') continue;
        if (fa.sheets.map((sheet) => sheet.name).join('\n') !== fb.sheets.map((sheet) => sheet.name).join('\n'))
            noteSheet('names and order', file, '');
        for (const sheetA of fa.sheets) {
            const sheetB = fb.sheets.find((sheet) => sheet.name === sheetA.name);
            if (!sheetB) continue;
            sheetsCompared++;
            for (const feature of new Set([...Object.keys(sheetA.hashes), ...Object.keys(sheetB.hashes)])) {
                if (sheetA.hashes[feature] !== sheetB.hashes[feature]) noteSheet(feature, file, sheetA.name);
            }
        }
        const { counts, examples } = diffCells(outA, outB, file);
        for (const [kind, n] of counts) {
            const entry = differences.get(kind) ?? { cells: 0, files: 0, examples: [] };
            differences.set(kind, entry);
            entry.cells += n;
            entry.files++;
            entry.examples.push(...(examples.get(kind) ?? []));
        }
    }
    const differingCells = [...differences.values()].reduce((sum, entry) => sum + entry.cells, 0);

    // 3. Time and memory, over the files both import.
    const both = pairs.filter(({ fa, fb }) => fa.outcome === 'ok' && fb.outcome === 'ok');
    const sum = (pick: (pair: (typeof both)[number]) => number) => both.reduce((total, pair) => total + pick(pair), 0);
    const [msA, msB] = [sum(({ fa }) => fa.ms), sum(({ fb }) => fb.ms)];
    const [rssA, rssB] = [
        Math.max(0, ...both.map(({ fa }) => fa.rssMb)),
        Math.max(0, ...both.map(({ fb }) => fb.rssMb)),
    ];
    const slower = both
        .filter(({ fa, fb }) => worse(fb.ms, fa.ms, TIME_NOISE.file, TIME_NOISE.floor))
        .sort((x, y) => y.fb.ms - y.fa.ms - (x.fb.ms - x.fa.ms));
    const heavier = both
        .filter(({ fa, fb }) => worse(fb.rssMb, fa.rssMb, RSS_NOISE.file, RSS_NOISE.floor))
        .sort((x, y) => y.fb.rssMb - y.fa.rssMb - (x.fb.rssMb - x.fa.rssMb));
    const costly =
        worse(msB, msA, TIME_NOISE.total, TIME_NOISE.floor) || worse(rssB, rssA, RSS_NOISE.total, RSS_NOISE.floor);

    const verdict = (pass: boolean) => (pass ? 'pass' : '**FAIL**');
    const pass = broken === 0 && below.length === 0 && !costly;
    const set = heldout && options.set ? ` (${options.set} set)` : '';
    return [
        `# xlsx audit: ${nameA} vs ${nameB}${set}`,
        '',
        `**Gate: ${pass ? 'pass' : 'FAIL'}** on ${pairs.length} files.`,
        '',
        '| Criterion | Verdict | Detail |',
        '|---|---|---|',
        `| ${nameB} refuses nothing ${nameA} imports, but by a cap | ${verdict(broken === 0)} | ${broken} lost; ${capped.length} refused by a cap (413), each needs its ruling in LEDGER.md |`,
        `| Each feature kept at least as ${nameA} keeps it | ${verdict(below.length === 0)} | ${below.map(([, label]) => label).join(', ') || 'none below'}; ${differingCells} cell differences, each needs a ruled class |`,
        `| Time and peak RSS no worse beyond noise (×${TIME_NOISE.total} and ${TIME_NOISE.floor} ms, ×${RSS_NOISE.total} and ${RSS_NOISE.floor} MB) | ${verdict(!costly)} | ${seconds(msA)} → ${seconds(msB)}, largest ${rssA} → ${rssB} MB; ${slower.length} files slower, ${heavier.length} heavier |`,
        '',
        '## Outcomes',
        '',
        `| | ${nameA} | ${nameB} |`,
        '|---|---:|---:|',
        ...OUTCOMES.map(
            (outcome) =>
                `| ${outcome} | ${resultsA.filter((result) => result.outcome === outcome).length} | ${resultsB.filter((result) => result.outcome === outcome).length} |`,
        ),
        '',
        `| File | ${nameA} | ${nameB} | ${nameB} message |`,
        '|---|---|---|---|',
        ...changed.map(
            ({ file, fa, fb }) => `| ${file} | ${outcomeOf(fa)} | ${outcomeOf(fb)} | ${cellText(fb.error ?? '')} |`,
        ),
        '',
        '## Features',
        '',
        `| Feature | Files | Source | ${nameA} | ${nameB} | ${nameA} kept | ${nameB} kept |`,
        '|---|---:|---:|---:|---:|---:|---:|',
        ...FEATURES.map(([feature, label]) => {
            const ra = rowsA.get(feature);
            const rb = rowsB.get(feature);
            const imported = (row: Row | undefined) => (SOURCE_ONLY.has(feature) ? '–' : (row?.imported ?? 0));
            return `| ${label} | ${Math.max(ra?.files ?? 0, rb?.files ?? 0)} | ${ra?.source || '–'} | ${imported(ra)} | ${imported(rb)} | ${kept(feature, ra)} | ${kept(feature, rb)} |`;
        }),
        '',
        '## Sheets that differ',
        '',
        `Over ${sheetsCompared} sheets both import, matched by name.`,
        '',
        '| Feature | Sheets | Examples |',
        '|---|---:|---|',
        ...[...sheetDiffs].map(
            ([feature, entry]) => `| ${feature} | ${entry.sheets} | ${entry.examples.map(cellText).join('; ')} |`,
        ),
        '',
        '## Cells that differ',
        '',
        `A cell's value is v, e and s; its formula f, as stored; its look every key its bands give it. The text shows for the top-left ${SAMPLE_ROWS} × ${SAMPLE_COLUMNS} cells of each sheet.`,
        '',
        '| Difference | Cells | Files |',
        '|---|---:|---:|',
        ...[...differences].map(([kind, entry]) => `| ${kind} | ${entry.cells} | ${entry.files} |`),
        '',
        ...[...differences].flatMap(([kind, entry]) => [
            `### ${kind}`,
            '',
            `| File | Cell | ${nameA} | ${nameB} |`,
            '|---|---|---|---|',
            ...entry.examples
                .slice(0, EXAMPLES)
                .map(
                    (example) =>
                        `| ${example.file} | ${cellText(example.at)} | ${cellText(example.a)} | ${cellText(example.b)} |`,
                ),
            '',
        ]),
        '## Slower beyond noise',
        '',
        `| File | ${nameA} ms | ${nameB} ms |`,
        '|---|---:|---:|',
        ...slower.slice(0, TOP_FILES).map(({ file, fa, fb }) => `| ${file} | ${fa.ms} | ${fb.ms} |`),
        '',
        '## Heavier beyond noise',
        '',
        `| File | ${nameA} MB | ${nameB} MB |`,
        '|---|---:|---:|',
        ...heavier.slice(0, TOP_FILES).map(({ file, fa, fb }) => `| ${file} | ${fa.rssMb} | ${fb.rssMb} |`),
        '',
        ...[...a.results.keys()]
            .filter((file) => !b.results.has(file) && inSet(file))
            .map((file) => `Only in ${nameA}: ${file}`),
        ...[...b.results.keys()]
            .filter((file) => !a.results.has(file) && inSet(file))
            .map((file) => `Only in ${nameB}: ${file}`),
        '',
    ].join('\n');
}

// ── Round trip: the import, our export and its import again ─────────────────────────────────────────────────────

// One thing the two imports hold differently: a sheet's feature at a place, or a cell's key at its cell.
export type RoundtripDifference = BaseDifference & { sheet: string; cells?: { a?: CellContent; b?: CellContent } };

// A picture's media as a reader draws it, by its media name: its type and its pixels.
export type MediaFacts = ReadonlyMap<string, { contentType: string; width: number; height: number }>;

// What the writer reported cutting, by warning code, the sheets both imports made, and the media the writer was given
// beside the media the second import read.
export type RoundtripContext = {
    warnings: ReadonlyMap<string, number>;
    a: Imported;
    b: Imported;
    media: { a: MediaFacts; b: MediaFacts };
};

type Note = (feature: string, sheet: string, at: string, x: unknown, y: unknown) => void;

// The places each side's spans or runs start a new stretch at, both sides' together, from 0.
const edgesOf = (...sides: (readonly number[])[]) => [...new Set([0, ...sides.flat()])].sort((x, y) => x - y);

// Two sides' lines compared stretch by stretch, a stretch running from one side's span edge to the next.
function diffLines(feature: string, sheet: string, a: SheetContent['rows'], b: SheetContent['rows'], note: Note) {
    const edges = (lines: SheetContent['rows']) => lines.flatMap(([[first, last]]) => [first, last + 1]);
    // Spans stand in order, so the span a line lies in is the last that starts at or before it.
    const [firstsA, firstsB] = [a, b].map((lines) => lines.map(([[first]]) => first));
    const at = (lines: SheetContent['rows'], firsts: readonly number[], line: number): LineAttrs | undefined => {
        const span = lines[lastAtMost(firsts, line)];
        return span && line <= span[0][1] ? span[1] : undefined;
    };
    const stretches = edgesOf(edges(a), edges(b));
    for (const [i, first] of stretches.entries()) {
        const last = (stretches[i + 1] ?? first + 1) - 1;
        const stretch = first === last ? String(first) : `${first}:${last}`;
        note(feature, sheet, stretch, at(a, firstsA, first), at(b, firstsB, first));
    }
}

// Two sides' looks compared block by block, a block bounded by either side's band and run edges, each look key a
// difference of its own.
function diffLooks(sheet: string, a: SheetContent, b: SheetContent, note: Note) {
    const [blocksA, blocksB] = [blocksOf(a), blocksOf(b)];
    const [firstsA, firstsB] = [blocksA.map(({ first }) => first), blocksB.map(({ first }) => first)];
    const columns = edgesOf(firstsA, firstsB);
    for (const [i, left] of columns.entries()) {
        const right = (columns[i + 1] ?? LAST_COLUMN + 1) - 1;
        const runs = [blocksA[lastAtMost(firstsA, left)], blocksB[lastAtMost(firstsB, left)]];
        const rows = edgesOf(...runs.map((block) => block?.starts ?? []));
        for (const [j, top] of rows.entries()) {
            const bottom = (rows[j + 1] ?? LAST_ROW + 1) - 1;
            const [x, y] = [lookIn(a, blocksA, firstsA, top, left), lookIn(b, blocksB, firstsB, top, left)];
            if (canonical(x) === canonical(y)) continue;
            const range = rangeToA1({ row: [top, bottom], column: [left, right] });
            const keys = new Map<string, unknown>([...Object.entries(x)]);
            const other = new Map<string, unknown>([...Object.entries(y)]);
            for (const key of new Set([...keys.keys(), ...other.keys()]))
                note(`look ${key}`, sheet, range, keys.get(key), other.get(key));
        }
    }
}

// A sheet's parts compared one by one, its records by what they hold, never by the ids each import gave them.
function diffWorkbooks(a: Imported, b: Imported, media: RoundtripContext['media']): RoundtripDifference[] {
    const differences: RoundtripDifference[] = [];
    const note = (
        feature: string,
        sheet: string,
        at: string,
        x: unknown,
        y: unknown,
        cells?: { a?: CellContent; b?: CellContent },
    ) => {
        if (canonical(x) !== canonical(y))
            differences.push({ feature, sheet, at, a: x, b: y, ...(cells && { cells }) });
    };
    const listed = (feature: string, sheet: string, x: readonly unknown[], y: readonly unknown[]) => {
        for (const [index, item] of x.entries()) note(feature, sheet, String(index), item, y[index]);
        for (const [index, item] of y.slice(x.length).entries())
            note(feature, sheet, String(x.length + index), undefined, item);
    };
    // A record either side alone holds, by what it holds.
    const unordered = (feature: string, sheet: string, x: readonly unknown[], y: readonly unknown[]) => {
        const right = new Map(y.map((item) => [canonical(item), item]));
        for (const item of x) if (!right.delete(canonical(item))) note(feature, sheet, placeOf(item), item, undefined);
        for (const item of right.values()) note(feature, sheet, placeOf(item), undefined, item);
    };
    note('sheet count', '', '', a.sheets.length, b.sheets.length);
    for (const [index, sheetA] of a.sheets.entries()) {
        const sheetB = b.sheets[index];
        if (!sheetB) continue;
        const sheet = sheetA.fields.name;
        note('sheet name', sheet, String(index), sheetA.fields.name, sheetB.fields.name);
        // Each import orders its sheets with keys of its own, so the place in the list stands for the order.
        const { name: _a, order: _orderA, ...fieldsA } = sheetA.fields;
        const { name: _b, order: _orderB, ...fieldsB } = sheetB.fields;
        const [mapA, mapB] = [new Map(Object.entries(fieldsA)), new Map(Object.entries(fieldsB))];
        for (const field of new Set([...mapA.keys(), ...mapB.keys()]))
            note(field, sheet, '', mapA.get(field), mapB.get(field));
        diffLines('rows', sheet, sheetA.rows, sheetB.rows, note);
        diffLines('columns', sheet, sheetA.columns, sheetB.columns, note);
        diffLooks(sheet, sheetA, sheetB, note);
        const [recordsA, recordsB] = [sheetA.records, sheetB.records];
        // The sides compare by each rule's place in the order, as an import numbers its rules.
        const placed = (rules: SheetContent['records']['conditionalFormat']) =>
            orderedRules(rules).map(([, { order: _order, ...rule }]) => rule);
        listed('conditionalFormat', sheet, placed(recordsA.conditionalFormat), placed(recordsB.conditionalFormat));
        for (const difference of validationDifferences(recordsA.validation, recordsB.validation))
            note('validation', sheet, difference.at, difference.a, difference.b);
        // A chart's parts compared as one spec, its series ids by place.
        const charts = (records: SheetContent['records']) =>
            orderedByIndex(records.chart).map((chart) => chartFields(chart));
        listed('chart', sheet, charts(recordsA), charts(recordsB));
        listed('image', sheet, picturesOf(sheetA, media.a), picturesOf(sheetB, media.b));
        for (const type of ['merge', 'filter', 'filterColumn', 'comment'] as const)
            unordered(type, sheet, Object.values(recordsA[type] ?? {}), Object.values(recordsB[type] ?? {}));
        const cellsA = new Map(cellsOf(sheetA, a.formulas).map((placed) => [`${placed[0]}_${placed[1]}`, placed]));
        for (const [r, c, cellB] of cellsOf(sheetB, b.formulas)) {
            const key = `${r}_${c}`;
            const cells = { a: cellsA.get(key)?.[2], b: cellB };
            cellsA.delete(key);
            if (JSON.stringify(cells.a) === JSON.stringify(cells.b)) continue;
            const fieldsOfA = new Map<string, unknown>(Object.entries(cells.a ?? {}));
            const fieldsOfB = new Map<string, unknown>(Object.entries(cellB));
            for (const name of new Set([...fieldsOfA.keys(), ...fieldsOfB.keys()]))
                note(`cell ${name}`, sheet, toA1(r, c), fieldsOfA.get(name), fieldsOfB.get(name), cells);
        }
        for (const [r, c, cellA] of cellsA.values()) {
            const cells = { a: cellA };
            for (const [name, value] of Object.entries(cellA))
                note(`cell ${name}`, sheet, toA1(r, c), value, undefined, cells);
        }
    }
    return differences;
}

// Where a record lies, for a record that names its rect or its cell.
function placeOf(record: unknown): string {
    if (!isRecord(record)) return '';
    const rect = record['rect'];
    if (Array.isArray(rect) && rect.length === 4 && rect.every((edge) => typeof edge === 'number'))
        return rangeToA1({ row: [rect[0], rect[2]], column: [rect[1], rect[3]] });
    const [row, column] = [record['row'], record['column']];
    return typeof row === 'number' && typeof column === 'number' ? toA1(row, column) : '';
}

// A sheet's floating records in paint order.
function orderedByIndex<R extends { index: string }>(records: Readonly<Record<string, R>> | undefined): R[] {
    return Object.values(records ?? {}).toSorted((x, y) => (x.index < y.index ? -1 : x.index > y.index ? 1 : 0));
}

// Each import numbers its rules afresh, so the sides compare by the rule each cell gets, never by ids or ranges. A
// block is cut in two at a range's edge until each side gives it one rule, so a block no edge crosses is read once.
function validationDifferences(
    a: SheetContent['records']['validation'],
    b: SheetContent['records']['validation'],
): { at: string; a?: DataValidationRule; b?: DataValidationRule }[] {
    // Each side's ranges, each with its rule's place in the order, so the last place wins a cell.
    const [rankedA, rankedB] = [a, b].map((rules) =>
        orderedRules(rules).flatMap(([, { ranges, rule }], rank) =>
            ranges.map((rect) => ({ range: singleRange(rect), rank, rule })),
        ),
    );
    const all = [...rankedA, ...rankedB];
    if (all.length === 0) return [];
    const around = { row: [...all[0].range.row], column: [...all[0].range.column] };
    for (const { range } of all) {
        around.row = [Math.min(around.row[0], range.row[0]), Math.max(around.row[1], range.row[1])];
        around.column = [Math.min(around.column[0], range.column[0]), Math.max(around.column[1], range.column[1])];
    }
    const pairs = new Map<string, { a?: DataValidationRule; b?: DataValidationRule; blocks: SingleRange[] }>();
    const walk = (block: SingleRange, inA: readonly RankedRange[], inB: readonly RankedRange[]) => {
        const pair = { a: blockRule(block, inA), b: blockRule(block, inB) };
        if (pair.a && pair.b) {
            const [x, y] = [canonical(pair.a.rule ?? null), canonical(pair.b.rule ?? null)];
            if (x === y) return;
            const held = pairs.get(`${x} ${y}`);
            if (held) held.blocks.push(block);
            else pairs.set(`${x} ${y}`, { a: pair.a.rule, b: pair.b.rule, blocks: [block] });
            return;
        }
        for (const half of halves(block, [...inA, ...inB])) {
            const meets = ({ range }: RankedRange) => rangesOverlap(range, half);
            walk(half, inA.filter(meets), inB.filter(meets));
        }
    };
    walk(around, rankedA, rankedB);
    return [...pairs.values()].map(({ blocks, ...pair }) => ({
        at: coalescedRanges(blocks)
            .map((range) => rangeToA1(range))
            .join(' '),
        ...pair,
    }));
}

type RankedRange = { range: SingleRange; rank: number; rule: DataValidationRule };

const singleRange = ([top, left, bottom, right]: Rect): SingleRange => ({ row: [top, bottom], column: [left, right] });

// Undefined when the block's cells get different rules. The highest place wins a cell, so the block is one rule's when
// a range of the highest place covers it whole.
function blockRule(block: SingleRange, ranked: readonly RankedRange[]): { rule?: DataValidationRule } | undefined {
    if (ranked.length === 0) return {};
    let top = 0;
    for (const { rank } of ranked) top = Math.max(top, rank);
    const covering = ranked.find(
        ({ range, rank }) =>
            rank === top &&
            range.row[0] <= block.row[0] &&
            range.row[1] >= block.row[1] &&
            range.column[0] <= block.column[0] &&
            range.column[1] >= block.column[1],
    );
    return covering && { rule: covering.rule };
}

// A block cut in two at the middle one of the range edges inside it, along the axis more edges cross. A block whose
// cells get different rules always has such an edge: a range of the highest place meets it without covering it.
function halves(block: SingleRange, ranked: readonly RankedRange[]): SingleRange[] {
    const inside = (axis: 'row' | 'column') =>
        [...new Set(ranked.flatMap(({ range }) => [range[axis][0], range[axis][1] + 1]))]
            .filter((edge) => edge > block[axis][0] && edge <= block[axis][1])
            .sort((x, y) => x - y);
    const rows = inside('row');
    const columns = inside('column');
    if (rows.length >= columns.length) {
        const edge = rows[rows.length >> 1];
        return [
            { row: [block.row[0], edge - 1], column: block.column },
            { row: [edge, block.row[1]], column: block.column },
        ];
    }
    const edge = columns[columns.length >> 1];
    return [
        { row: block.row, column: [block.column[0], edge - 1] },
        { row: block.row, column: [edge, block.column[1]] },
    ];
}

// A sheet's pictures in paint order, by place, their media by order of first use, as an import names both afresh, and
// by what it draws.
function picturesOf(sheet: SheetContent, facts: MediaFacts): unknown[] {
    const media = new Map<string, number>();
    return orderedByIndex(sheet.records.image).map(({ index: _index, mediaName, ...image }) => {
        if (!media.has(mediaName)) media.set(mediaName, media.size);
        return { ...image, media: media.get(mediaName), file: facts.get(mediaName) };
    });
}

// A run's font without the keys that name the workbook's default, which draws the same as none.
function withoutDefaultFont(runs: unknown): unknown {
    return Array.isArray(runs)
        ? runs.map((run: unknown) => {
              if (!isRecord(run)) return run;
              const { fs: size, ff: face, ...rest } = run;
              return {
                  ...rest,
                  ...(size !== SHEET_DEFAULT_FONT_SIZE && { fs: size }),
                  ...(!isDefaultFace(face) && { ff: face }),
              };
          })
        : runs;
}

const isDefaultFace = (face: unknown) =>
    (typeof face === 'string' || typeof face === 'number') && cellFontName(face) === SHEET_DEFAULT_FONT.name;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

// The differences the writer explains, each kind with why it is no loss or a loss Excel's limits force. A difference
// none matches is unlisted, and fails the gate.
export const LISTED: Listed<RoundtripDifference, RoundtripContext>[] = [
    {
        kind: 'default font keys',
        why: "The import gives a cell of any but the default format its font whole, and our writer writes a cell whose font is the default with format 0, so a size or face equal to the workbook's default (Inter 10) comes and goes; both draw alike",
        matches: ({ feature, a, b }) =>
            (feature === 'look fs' &&
                (a === undefined || a === SHEET_DEFAULT_FONT_SIZE) &&
                (b === undefined || b === SHEET_DEFAULT_FONT_SIZE)) ||
            (feature === 'look ff' && (a === undefined || isDefaultFace(a)) && (b === undefined || isDefaultFace(b))) ||
            (feature === 'cell s' && canonical(withoutDefaultFont(a)) === canonical(withoutDefaultFont(b))),
    },
    {
        kind: 'single-cell merges',
        why: 'A merge of one cell merges nothing; the writer writes no mergeCell for it, as Excel writes none',
        matches: ({ feature, a, b }) =>
            feature === 'merge' &&
            isRecord(a) &&
            Array.isArray(a['rect']) &&
            a['rect'][0] === a['rect'][2] &&
            a['rect'][1] === a['rect'][3] &&
            b === undefined,
    },
    {
        kind: 'web links resolved',
        why: "A web link is written as resolveWebLink makes it, the address the editor opens, and as a relationship's URI, so a bare host gains its https:// and a character a URI can't hold its escape",
        matches: ({ feature, a, b }) =>
            feature === 'cell link' &&
            isRecord(a) &&
            isRecord(b) &&
            a['type'] === 'webpage' &&
            b['type'] === 'webpage' &&
            typeof a['address'] === 'string' &&
            b['address'] === uriReference(resolveWebLink(a['address']) ?? ''),
    },
    {
        kind: 'unwritable links dropped',
        why: "A web link resolveWebLink refuses (a script's address), which the editor never opens, or a cell link to no range (a defined name's Print_Area), which it can't follow, is left out and counted (links-dropped)",
        matches: ({ feature, a, b }, { warnings }) => {
            if (!warnings.has('links-dropped') || b !== undefined || feature !== 'cell link') return false;
            if (!isRecord(a) || typeof a['address'] !== 'string') return false;
            if (a['type'] === 'webpage') return resolveWebLink(a['address']) === null;
            return (
                a['type'] === 'cellrange' &&
                parseA1Range(a['address'].slice(a['address'].lastIndexOf('!') + 1)) === null
            );
        },
    },
    {
        kind: 'sheet links as cell links',
        why: "A link to a sheet is written as a location, which names a cell, so it comes back a link to the sheet's A1",
        matches: ({ feature, a, b }) =>
            feature === 'cell link' &&
            isRecord(a) &&
            isRecord(b) &&
            a['type'] === 'sheet' &&
            b['type'] === 'cellrange' &&
            typeof a['address'] === 'string' &&
            typeof b['address'] === 'string' &&
            b['address'].endsWith('!A1') &&
            unquoteSheetName(b['address'].slice(0, -3)) === a['address'],
    },
    {
        kind: 'list ranges absolute',
        why: "A list's range is written absolute, as the engine reads one list for every cell where Excel would shift a relative ref",
        matches: ({ feature, a, b }) =>
            feature === 'validation' &&
            isRecord(a) &&
            isRecord(b) &&
            a['type'] === 'dropdown' &&
            typeof a['value1'] === 'string' &&
            typeof b['value1'] === 'string' &&
            canonical({ ...a, value1: a['value1'].replaceAll('$', '') }) ===
                canonical({ ...b, value1: b['value1'].replaceAll('$', '') }),
    },
    {
        kind: 'list validations too long',
        why: 'Excel holds a list literal of at most 255 characters; a longer one is dropped and counted (validations-dropped)',
        matches: ({ feature, a, b }, { warnings }) =>
            feature === 'validation' &&
            warnings.has('validations-dropped') &&
            b === undefined &&
            isRecord(a) &&
            a['type'] === 'dropdown' &&
            typeof a['value1'] === 'string' &&
            a['value1'].length > MAX_FORMULA_STRING_LENGTH,
    },
    {
        kind: 'validations dropped',
        why: "A rule Excel can't hold, or one the cuts of later rules leave with more ranges than a rule may hold, is dropped and counted (validations-dropped), so its cells come back without a rule",
        matches: ({ feature, a, b }, { warnings }) =>
            feature === 'validation' && warnings.has('validations-dropped') && isRecord(a) && b === undefined,
    },
    {
        kind: 'validation prompts cut',
        why: 'Excel holds a validation prompt of at most 255 characters; a longer one is cut and counted (validation-prompts-cut)',
        matches: ({ feature, a, b }, { warnings }) =>
            feature === 'validation' &&
            warnings.has('validation-prompts-cut') &&
            isRecord(a) &&
            isRecord(b) &&
            typeof a['hintValue'] === 'string' &&
            a['hintValue'].length > MAX_PROMPT_LENGTH &&
            canonical(b) === canonical({ ...a, hintValue: cut(a['hintValue'], MAX_PROMPT_LENGTH) }),
    },
    {
        kind: 'sheet names repaired',
        why: 'A name Excel refuses (History, a forbidden character, past 31 characters, a duplicate in any case) is repaired and counted (sheet-names-changed)',
        matches: ({ feature, at, b }, { a: { sheets } }) =>
            feature === 'sheet name' &&
            b ===
                sheetNames(
                    sheets.map(({ fields }) => fields),
                    () => {},
                )[Number(at)],
    },
];

export function classifyDifferences(context: RoundtripContext): DifferenceGroup[] {
    return classify(
        diffWorkbooks(context.a, context.b, context.media),
        LISTED,
        context,
        (difference) => `${difference.sheet}!${difference.at}`,
    );
}

const XLSX_GATE: RoundtripGate = {
    format: 'xlsx',
    script: import.meta.path,
    pattern: WORKBOOK,
    noun: 'workbooks',
    writer: DEFAULT_WRITER,
    listed: LISTED,
};

// A picture's media by name, its type and pixel size as sharp reads them.
async function mediaFacts(
    media: { name: string; contentType: string; data: ArrayBuffer | Buffer }[],
): Promise<MediaFacts> {
    const { default: sharp } = await import('sharp');
    const facts = new Map<string, { contentType: string; width: number; height: number }>();
    for (const { name, contentType, data } of media) {
        const { width = 0, height = 0 } = await sharp(data).metadata();
        facts.set(name, { contentType, width, height });
    }
    return facts;
}

// The round trip's child: the file imported, written by our writer with its pictures prepared as an export prepares
// them, imported again, and the two imports compared.
async function xlsxRoundtripChild(
    file: string,
    options: { writer: string; reports: string; dump?: string },
): Promise<void> {
    const { readXlsx } = await import('../lib/import/sheets/from-xlsx');
    const { importXlsxBook } = await import('../lib/import/sheets/transform');
    const { engineBook, loadBook } = await import('@workspace/sheet/engine');
    const module: unknown = await import(options.writer);
    const write = typeof module === 'object' && module !== null && 'writeXlsx' in module && module.writeXlsx;
    if (!isWriter(write)) throw new Error(`${options.writer} exports no writeXlsx`);
    const job: SheetsImportJob = {
        kind: 'import',
        sourceFormat: 'xlsx',
        targetType: 'eigensheets',
        maxMediaBytes: MAX_DECOMPRESSED_BYTES,
        current: undefined,
    };
    await roundtripChild(options, async (step) => {
        const data = new Uint8Array(await Bun.file(file).arrayBuffer());
        const a = await step('import', () => readXlsx(data, READ_OPTIONS));
        const losses = lossCounter();
        const bytes = await step('export', async () => {
            // The writer writes the book the import stores, as an export reads it, with the pictures that import
            // named: each import names its media afresh.
            const stored = importXlsxBook(data.buffer, job, Date.now() + TRANSFORM_LIMITS.import.deadlineMs);
            const media = stored.images.map(({ name, contentType, data }) => ({
                name,
                contentType,
                data: Buffer.from(data),
            }));
            const prepared = await officeMedia(media);
            const book = loadBook(new TextDecoder().decode(stored.snapshotJson), []);
            if (typeof book === 'string') throw new Error(`The import stores no workbook that opens (${book})`);
            return write(engineBook(book), { title: '', media: prepared, lost: losses.lost });
        });
        const b = await step('reimport', () => readXlsx(bytes, READ_OPTIONS));
        const warnings = lossCounts(losses.warnings());
        const groups = await step('compare', async () => {
            // The first import's pictures as the writer was given them, under the names its sheets use.
            const media = { a: await mediaFacts(await officeMedia(a.media)), b: await mediaFacts(b.media) };
            return classifyDifferences({ warnings, a, b, media });
        });
        return { warnings, groups, charts: chartsNotImported(a.warnings, a.sheets) };
    });
}

// A file the first import refuses is skipped, so a reader that newly refuses one passes here, and a compare of two
// corpus runs catches it. The writer module (`--writer`) exports writeXlsx's signature.
export function runRoundtrip(options: RoundtripOptions): Promise<RoundtripMeta> {
    return runGate(XLSX_GATE, options);
}

// ── The held-out set ────────────────────────────────────────────────────────────────────────────────────────────

// A seeded draw by hash, half from the real-world files, so it holds at least as many real files as fixtures.
export function drawHeldout(options: { corpora: string[]; real: string[]; count: number; seed: string }): string[] {
    const rank = (key: string) => new Bun.CryptoHasher('sha256').update(`${options.seed}\n${key}`).digest('hex');
    const keys = listCorpus(options.corpora, WORKBOOK, 'workbooks').map(({ key }) => key);
    const isReal = (key: string) => options.real.some((prefix) => key.startsWith(prefix));
    const ranked = (real: boolean) =>
        keys.filter((key) => isReal(key) === real).sort((x, y) => (rank(x) < rank(y) ? -1 : 1));
    const real = ranked(true).slice(0, Math.ceil(options.count / 2));
    return [...real, ...ranked(false).slice(0, options.count - real.length)].sort();
}

if (import.meta.main) {
    const { values, positionals } = parseArgs({
        args: Bun.argv.slice(2),
        allowPositionals: true,
        options: {
            out: { type: 'string' },
            importer: { type: 'string' },
            writer: { type: 'string' },
            name: { type: 'string' },
            timeout: { type: 'string' },
            'max-rss': { type: 'string' },
            heldout: { type: 'string' },
            set: { type: 'string' },
            real: { type: 'string', multiple: true },
            count: { type: 'string' },
            seed: { type: 'string' },
            cells: { type: 'string' },
            reports: { type: 'string' },
            dump: { type: 'string' },
        },
    });
    const [command, ...rest] = positionals;
    const set = values.set === 'tuned' || values.set === 'heldout' ? values.set : undefined;
    if (command === 'child' && rest.length === 1 && values.importer && values.cells && values.reports) {
        await child(rest[0], { importer: values.importer, cells: values.cells, reports: values.reports });
    } else if (command === 'roundtrip-child' && rest.length === 1 && values.writer && values.reports) {
        await xlsxRoundtripChild(rest[0], { writer: values.writer, reports: values.reports, dump: values.dump });
    } else if (command === 'roundtrip' && rest.length > 0 && values.out) {
        const meta = await runRoundtrip({
            corpora: rest,
            out: values.out,
            writer: values.writer,
            dump: values.dump,
            timeoutMs: values.timeout ? Number(values.timeout) * 1000 : undefined,
            maxRssMb: values['max-rss'] ? Number(values['max-rss']) : undefined,
        });
        console.log(`${roundtripLine(meta)}: ${path.join(values.out, 'summary.md')}`);
        if (!meta.pass) process.exit(1);
    } else if (command === 'compare' && rest.length === 2 && (values.set === undefined || (set && values.heldout))) {
        console.log(compareRuns(rest[0], rest[1], { heldout: values.heldout, set }));
    } else if (command === 'run' && rest.length > 0 && values.out) {
        const meta = await runAudit({
            corpora: rest,
            out: values.out,
            importer: values.importer,
            name: values.name ?? path.basename(values.importer ?? DEFAULT_IMPORTER, '.ts'),
            timeoutMs: values.timeout ? Number(values.timeout) * 1000 : undefined,
            maxRssMb: values['max-rss'] ? Number(values['max-rss']) : undefined,
        });
        console.log(
            `${meta.files} files, ${OUTCOMES.map((outcome) => `${meta.outcomes[outcome] ?? 0} ${outcome}`).join(', ')}: ${path.join(values.out, 'summary.md')}`,
        );
    } else if (command === 'split' && rest.length > 0 && values.out) {
        const seed = values.seed ?? 'xlsx-r0';
        const heldout = drawHeldout({
            corpora: rest,
            real: values.real ?? [],
            count: Number(values.count ?? 100),
            seed,
        });
        fs.writeFileSync(
            values.out,
            `# Held-out xlsx files: seed ${seed}, real-world ${(values.real ?? []).join(' ')}\n${heldout.join('\n')}\n`,
        );
        console.log(`${heldout.length} held-out files: ${values.out}`);
    } else {
        console.error(
            [
                'Usage: bun apps/api/src/scripts/xlsx-audit.ts run <corpus dir...> --out <dir> [--importer <module>] [--name <label>] [--timeout <s>] [--max-rss <MB>]',
                '       bun apps/api/src/scripts/xlsx-audit.ts compare <runA> <runB> [--heldout <list> --set tuned|heldout]',
                '       bun apps/api/src/scripts/xlsx-audit.ts roundtrip <corpus dir...> --out <dir> [--writer <module>] [--dump <dir>] [--timeout <s>] [--max-rss <MB>]',
                '       bun apps/api/src/scripts/xlsx-audit.ts split <corpus dir...> --out <list> [--real <key prefix>...] [--count <n>] [--seed <s>]',
            ].join('\n'),
        );
        process.exit(1);
    }
}
