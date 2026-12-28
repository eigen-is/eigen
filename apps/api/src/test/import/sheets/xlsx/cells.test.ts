import { describe, expect, test } from 'bun:test';
import { parseStored, printA1, storedText } from '@workspace/formula/text';
import type { CellLink } from '@workspace/lib/sheets';
import { REFERENCE_COLUMN_COUNT } from '@workspace/lib/sheets';
import type { Span } from '@workspace/lib/sheets/ops';
import { readBudget } from '../../../../lib/import/sheets/batches';
import { cellKey } from '../../../../lib/import/sheets/grid';
import { readGrid } from '../../../../lib/import/sheets/xlsx/cells';
import { readInBatches } from '../../../../lib/import/sheets/xlsx/package';
import { readSharedStrings } from '../../../../lib/import/sheets/xlsx/strings';
import { readLooks } from '../../../../lib/import/sheets/xlsx/styles';
import { parseOoxml } from '../../../../lib/ooxml/ooxml';
import { MAX_ROW_HEIGHT_PT } from '../../../../lib/ooxml/spreadsheetml';
import { SML, sheetXml } from '../../../fixtures/xlsx';

// A worksheet's grid: each cell's value, formula and look, the row heights and hidden rows.

const PALETTE = ['#FFFFFF', '#000000'];
const STYLES = `<numFmts><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts><fonts><font/><font><b/></font></fonts><fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill></fills><borders><border/><border><bottom style="thin"/></border></borders><cellXfs><xf/><xf numFmtId="14"/><xf numFmtId="164"/><xf fontId="1" fillId="2"/><xf><alignment horizontal="left"/></xf><xf borderId="1"/><xf numFmtId="10" fillId="2"/></cellXfs>`;
const [DATE, CUSTOM_DATE, BOLD_FILLED, LEFT, BORDERED, PERCENT_FILLED] = [1, 2, 3, 4, 5, 6];

function read(
    data: string,
    options: {
        strings?: string[];
        date1904?: boolean;
        links?: [row: number, column: number, link: CellLink][];
        inline?: (formula: string) => string;
        // Column spans and the cellXfs index each names.
        columns?: [Span, number][];
    } = {},
) {
    const charged: [number, number][] = [];
    const stored: string[] = [];
    const sst = new TextEncoder().encode(
        `<sst xmlns="${SML}">${(options.strings ?? []).map((si) => `<si>${si}</si>`).join('')}</sst>`,
    );
    const part = new TextEncoder().encode(sheetXml({ data }));
    const budget = readBudget('Too large');
    const looks = readLooks(parseOoxml(`<styleSheet xmlns="${SML}">${STYLES}</styleSheet>`) ?? undefined, PALETTE);
    const grid = readGrid(readInBatches(part, 'sheetData', 'row', budget).children, {
        looks,
        columns: (options.columns ?? []).map(([span, index]) => [span, looks[index]]),
        strings: readSharedStrings(sst, PALETTE, budget),
        date1904: options.date1904 ?? false,
        palette: PALETTE,
        charge: (cells, text) => charged.push([cells, text]),
        chargeValue: () => {},
        stored: (formula, row, column) => {
            stored.push(formula);
            const key = storedText(`=${options.inline?.(formula) ?? formula}`, row, column, () => undefined);
            return typeof key === 'string' ? key : undefined;
        },
        fixed: () => false,
        lost: () => {},
        links: new Map((options.links ?? []).map(([row, column, link]) => [cellKey(row, column), link])),
    });
    const at = (ref: string) => {
        const column = ref.charCodeAt(0) - 65;
        const row = Number(ref.slice(1)) - 1;
        return grid.cells.find((entry) => entry.row === row && entry.column === column);
    };
    const cell = (ref: string) => at(ref)?.cell;
    const look = (ref: string) => at(ref)?.look.attrs;
    // A formula as the formula bar shows it at its cell.
    const formula = (ref: string) => {
        const place = at(ref);
        const tree = place?.cell?.f === undefined ? undefined : parseStored(place.cell.f);
        return tree && !('reason' in tree)
            ? printA1(tree, place?.row ?? 0, place?.column ?? 0, () => undefined)
            : undefined;
    };
    return { grid, cell, look, formula, charged, stored };
}

function thrown(run: () => unknown): unknown {
    try {
        run();
    } catch (error) {
        return error;
    }
    throw new Error('expected a throw');
}

describe('a value', () => {
    test('a number wears its format, with no alignment of its own', () => {
        const { cell, look } = read('<row r="1"><c r="A1"><v>1.5</v></c><c r="B1" s="6"><v>0.25</v></c></row>');
        expect(cell('A1')).toEqual({ v: 1.5 });
        expect(look('A1')).toEqual({});
        expect(cell('B1')).toEqual({ v: 0.25 });
        expect(look('B1')).toEqual({ bg: '#FFFF00', fa: '0.00%' });
    });

    test('strings shared, inline and formula-made, a rich one in its runs alone', () => {
        const { cell, formula } = read(
            '<row r="1"><c r="A1" t="s"><v>1</v></c><c r="B1" t="inlineStr"><is><r><rPr><b/></rPr><t>in</t></r><r><t>line</t></r></is></c><c r="C1" t="str"><f>"a"&amp;"b"</f><v>ab</v></c><c r="D1" t="s"><v>9</v></c><c r="E1" t="s"><v>0</v></c></row>',
            { strings: ['<t>zero</t>', '<r><rPr><i/></rPr><t>ri</t></r><r><t>ch</t></r>'] },
        );
        // A rich cell keeps its text in its runs alone, as the editor writes one.
        expect(cell('A1')).toEqual({ s: [{ v: 'ri', it: 1 }, { v: 'ch' }] });
        expect(cell('B1')).toEqual({ s: [{ v: 'in', bl: 1 }, { v: 'line' }] });
        expect(cell('E1')).toEqual({ v: 'zero' });
        expect(cell('C1')?.v).toBe('ab');
        expect(formula('C1')).toBe('="a"&"b"');
        // An index past the shared strings is no value.
        expect(cell('D1')).toBeUndefined();
    });

    test("a run without properties is in its cell's font, one with them in its own; an empty run is none", () => {
        const { cell, look } = read(
            `<row r="1"><c r="A1" s="${BOLD_FILLED}" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>`,
            {
                strings: [
                    '<r><t>plain</t></r><r><rPr><i/></rPr><t>it</t></r><r><rPr><b/></rPr><t/></r>',
                    '<r><t/></r>',
                ],
            },
        );
        expect(cell('A1')).toEqual({
            s: [
                { v: 'plain', bl: 1 },
                { v: 'it', it: 1 },
            ],
        });
        expect(look('A1')).toEqual({ bl: 1, bg: '#FFFF00' });
        // Runs with no text are a string with none.
        expect(cell('B1')).toEqual({ v: '' });
    });

    test('booleans and errors, and an error type that names no error is text', () => {
        const { cell } = read(
            '<row r="1"><c r="A1" t="b"><v>1</v></c><c r="B1" t="b"><v>0</v></c><c r="C1" t="e"><v>#N/A</v></c><c r="D1" t="e"><v>#OOPS</v></c></row>',
        );
        expect(cell('A1')).toEqual({ v: true });
        expect(cell('B1')).toEqual({ v: false });
        expect(cell('C1')).toEqual({ v: '#N/A', e: 1 });
        expect(cell('D1')).toEqual({ v: '#OOPS' });
    });

    test('a number in a date format is a date serial; an ISO date cell too, which wears a date format', () => {
        const { cell, look } = read(
            `<row r="1"><c r="A1" s="${DATE}"><v>45000</v></c><c r="B1" s="${CUSTOM_DATE}"><v>45000.5</v></c><c r="C1" t="d"><v>2023-03-15T12:00:00</v></c><c r="D1" t="d"><v>not a date</v></c><c r="E1" t="d"><v>2023-02-30</v></c></row>`,
        );
        expect(cell('A1')).toEqual({ v: 45000 });
        expect(look('A1')).toEqual({ fa: 'MM-dd-yy' });
        expect(cell('B1')).toEqual({ v: 45000.5 });
        expect(look('B1')).toEqual({ fa: 'yyyy\\-MM\\-dd' });
        expect(cell('C1')).toEqual({ v: 45000.5 });
        expect(look('C1')).toEqual({ fa: 'M/d/yyyy' });
        expect(cell('D1')).toBeUndefined();
        expect(cell('E1')).toBeUndefined();
    });

    test("a 1904 workbook's dates move to the 1900 system; its other numbers stay", () => {
        const { cell, grid } = read(
            `<row r="1"><c r="A1" s="${DATE}"><v>43538</v></c><c r="B1"><v>43538</v></c></row>`,
            { date1904: true },
        );
        expect(cell('A1')?.v).toBe(45000);
        expect(cell('B1')?.v).toBe(43538);
        expect([...grid.dates]).toEqual([cellKey(0, 0)]);
    });

    test('a negative zero is zero', () => {
        expect(Object.is(read('<row r="1"><c r="A1"><v>-0</v></c></row>').cell('A1')?.v, 0)).toBe(true);
    });

    test('an empty cell with no look that shows is none; a fill with no value is the look alone', () => {
        const { cell, look, grid } = read(
            `<row r="1"><c r="A1"/><c r="B1"><v></v></c><c r="C1" s="${PERCENT_FILLED}"/><c r="D1" s="${LEFT}"/></row>`,
        );
        expect(grid.cells).toHaveLength(1);
        expect(cell('C1')).toBeUndefined();
        expect(look('C1')).toEqual({ bg: '#FFFF00', fa: '0.00%' });
    });
});

describe('a formula', () => {
    test('keeps its cached value, zero too, as its stored key', () => {
        const { cell, formula } = read(
            '<row r="1"><c r="A1"><f>SUM(B1:B2)</f><v>0</v></c><c r="B1"><f>NOW()</f></c></row>',
        );
        expect(cell('A1')).toEqual({ v: 0, f: '=SUM(RC[1]:R[1]C[1])' });
        expect(formula('A1')).toBe('=SUM(B1:B2)');
        expect(cell('B1')).toEqual({ f: '=NOW()' });
    });

    test('on a rich string keeps the formula and its cached text, plain', () => {
        const { cell } = read(
            '<row r="1"><c r="A1" t="s"><f>B1</f><v>0</v></c><c r="B1" t="inlineStr"><f>C1</f><is><r><rPr><b/></rPr><t>in</t></r><r><t>line</t></r></is></c></row>',
            { strings: ['<r><rPr><i/></rPr><t>ri</t></r><r><t>ch</t></r>'] },
        );
        expect(cell('A1')).toMatchObject({ v: 'rich' });
        expect(cell('B1')).toMatchObject({ v: 'inline' });
        expect(cell('A1')?.s).toBeUndefined();
    });

    test("a shared formula's copies store its anchor's key, which reads from each copy's own cells", () => {
        const { cell, formula, stored } = read(
            '<row r="1"><c r="C1"><f t="shared" ref="C1:D3" si="0">A1*$B$1+B$1</f><v>1</v></c><c r="D1"><f t="shared" si="0"/><v>2</v></c></row><row r="3"><c r="C3"><f t="shared" si="0"/><v>3</v></c><c r="D3"><f t="shared" si="7"/><v>4</v></c></row>',
        );
        expect(formula('C1')).toBe('=A1*$B$1+B$1');
        expect(formula('D1')).toBe('=B1*$B$1+C$1');
        expect(formula('C3')).toBe('=A3*$B$1+B$1');
        expect(cell('D1')?.f).toBe(cell('C1')?.f);
        // The anchor's text is read once.
        expect(stored).toEqual(['A1*$B$1+B$1']);
        // A copy of a formula nothing defined keeps its value alone.
        expect(cell('D3')).toEqual({ v: 4 });
    });

    test('a shared formula without text is a copy, also when it repeats the range', () => {
        const copy = '<f t="shared" ref="C1:C3" si="0"/>';
        const { formula } = read(
            `<row r="1"><c r="C1"><f t="shared" ref="C1:C3" si="0">A1*2</f></c></row><row r="2"><c r="C2">${copy}</c></row><row r="3"><c r="C3"><f t="shared" si="0"> </f></c></row>`,
        );
        expect([formula('C2'), formula('C3')]).toEqual(['=A2*2', '=A3*2']);
    });

    test("an array formula sits on its anchor; a data table's cells keep their values", () => {
        const { cell, formula } = read(
            '<row r="1"><c r="A1"><f t="array" ref="A1:A2">B1:B2*2</f><v>2</v></c><c r="B1"><f t="dataTable" ref="B1:B2" dt2D="0" dtr="0" r1="C1"/><v>5</v></c></row><row r="2"><c r="A2"><v>4</v></c></row>',
        );
        expect(formula('A1')).toBe('=B1:B2*2');
        expect(cell('A2')).toEqual({ v: 4 });
        expect(cell('B1')).toEqual({ v: 5 });
    });

    test('an empty formula is none, and one too long to store keeps its value alone', () => {
        const { cell } = read(
            `<row r="1"><c r="A1"><f></f><v>1</v></c><c r="B1"><f>${'C1+'.repeat(4000)}C1</f><v>2</v></c></row>`,
        );
        expect(cell('A1')).toEqual({ v: 1 });
        expect(cell('B1')).toEqual({ v: 2 });
    });
});

describe('a look', () => {
    test("a cell written without a style is style 0 over its row's and column's looks; an empty one stays only where it shows otherwise", () => {
        const { grid, look } = read(
            `<row r="1" s="${BOLD_FILLED}" customFormat="1"><c r="A1"><v>1</v></c><c r="B1"/></row><row r="2" s="${LEFT}"><c r="B2"><v>2</v></c><c r="C2" s="${BORDERED}"/><c r="D2" s="0"/></row>`,
            {
                columns: [[[1, 3], BORDERED]],
                links: [
                    [0, 5, { type: 'webpage', address: 'https://example.com/' }],
                    [4, 1, { type: 'webpage', address: 'https://example.com/' }],
                ],
            },
        );
        expect([look('A1'), look('B1'), look('B2'), look('C2'), look('D2')]).toEqual([{}, {}, {}, undefined, {}]);
        // A link the grid holds no cell for wears what its place does.
        expect([look('F1'), look('B5')]).toEqual([{ bl: 1, bg: '#FFFF00' }, { bdb: { style: 1, color: '#000000' } }]);
        expect(grid.looks.map(({ look: { attrs }, ...span }) => ({ ...span, attrs }))).toEqual([
            { rows: [0, 0], columns: [0, REFERENCE_COLUMN_COUNT - 1], attrs: { bl: 1, bg: '#FFFF00' } },
        ]);
    });

    test("a cell wears its format's keys; an aligned number keeps its alignment; format 0 is none", () => {
        const { look } = read(
            `<row r="1"><c r="A1" s="${BOLD_FILLED}" t="s"><v>0</v></c><c r="B1" s="${LEFT}"><v>3</v></c><c r="C1" s="0"><v>4</v></c></row>`,
            { strings: ['<t>x</t>'] },
        );
        expect(look('A1')).toEqual({ bl: 1, bg: '#FFFF00' });
        expect(look('B1')).toEqual({ ht: 1 });
        expect(look('C1')).toEqual({});
    });

    test('a border is worn on an empty cell too', () => {
        const { grid, look } = read(
            `<row r="2"><c r="B2" s="${BORDERED}"/><c r="C2" s="${BORDERED}"><v>1</v></c></row>`,
        );
        expect(look('B2')).toEqual({ bdb: { style: 1, color: '#000000' } });
        expect(look('C2')).toEqual({ bdb: { style: 1, color: '#000000' } });
        expect(grid.cells.map(({ row, column, cell }) => [row, column, cell])).toEqual([
            [1, 1, undefined],
            [1, 2, { v: 1 }],
        ]);
    });
});

describe('the grid', () => {
    test('a cell or row without its reference is the one after the previous', () => {
        const { grid } = read(
            '<row><c><v>1</v></c><c><v>2</v></c><c r="E1"><v>3</v></c><c><v>4</v></c></row><row r="4"><c><v>5</v></c></row><row><c r="B5"><v>6</v></c></row>',
        );
        expect(grid.cells.map(({ row, column, cell }) => [row, column, cell?.v])).toEqual([
            [0, 0, 1],
            [0, 1, 2],
            [0, 4, 3],
            [0, 5, 4],
            [3, 0, 5],
            [4, 1, 6],
        ]);
    });

    test('row heights as written, the custom ones, and hidden rows, with cells or without; a height that draws no pixel is hidden', () => {
        const { grid } = read(
            '<row r="1" ht="30" customHeight="1"><c r="A1"><v>1</v></c></row><row r="2" ht="15"/><row r="3" hidden="1" ht="0"/><row r="4" hidden="true" ht="abc"><c r="A4"><v>1</v></c></row><row r="5" ht="0" customHeight="1"/><row r="6" ht="0.05" customHeight="1"/>',
        );
        expect(grid.rows).toEqual([
            [[0, 0], { height: 30, custom: true }],
            [[1, 1], { height: 15 }],
            [[2, 2], { hidden: true }],
            [[3, 3], { hidden: true }],
            [[4, 4], { hidden: true }],
            [[5, 5], { hidden: true }],
        ]);
    });

    test('no row is taller than a person may set, whatever height a file names', () => {
        const { grid } = read('<row r="1" ht="1e400" customHeight="1"/><row r="2" ht="500"/>');
        expect(grid.rows.map(([, { height }]) => height)).toEqual([MAX_ROW_HEIGHT_PT, MAX_ROW_HEIGHT_PT]);
    });

    test('a row or column past the grid has too many cells; a reference that is none is no valid file', () => {
        expect(thrown(() => read('<row r="1048577"/>'))).toMatchObject({
            status: 413,
            message: 'Spreadsheet has too many cells',
        });
        expect(thrown(() => read('<row r="1"><c r="XFE1"><v>1</v></c></row>'))).toMatchObject({ status: 413 });
        expect(thrown(() => read('<row r="1"><c r="AAAAAAAAAAAAAAAAAAAA1"><v>1</v></c></row>'))).toMatchObject({
            status: 413,
        });
        expect(read('<row r="1"><c r="XFD1"><v>1</v></c></row>').grid.cells[0].column).toBe(16_383);
        expect(thrown(() => read('<row r="0"/>'))).toMatchObject({ status: 400, message: 'Not a valid xlsx file' });
        expect(thrown(() => read('<row r="1"><c r="11"><v>1</v></c></row>'))).toMatchObject({ status: 400 });
    });

    test('charges each place it emits with the characters of its value and formula, a border alone too', () => {
        const { charged } = read(
            `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><f>A1</f><v>12</v></c><c r="C1" s="${BORDERED}"/><c r="D1"/></row>`,
            { strings: ['<t>abc</t>'] },
        );
        expect(charged).toEqual([
            [1, 3],
            [1, '=RC[-1]'.length],
            [1, 0],
        ]);
    });

    // The runs are a copy per cell: a shared string of a million runs in a few cells is millions of objects.
    test("charges a rich string's runs, each as a cell, and their text before it builds them", () => {
        const { charged } = read('<row r="1"><c r="A1" t="s"><v>0</v></c></row>', {
            strings: ['<r><rPr><b/></rPr><t>ab</t></r><r><t>c</t></r><r><t/></r>'],
        });
        expect(charged).toEqual([
            [2, 3],
            [1, 0],
        ]);
    });

    test("charges each row's height and hidden flag it keeps, once per row", () => {
        const { charged } = read('<row r="1" hidden="1" ht="30"/><row r="1" hidden="1" ht="20"/><row r="2" ht="15"/>');
        expect(charged).toEqual([
            [1, 0],
            [1, 0],
            [1, 0],
        ]);
    });

    test("a shared formula's names are written in at its anchor, which its copies share", () => {
        const { formula } = read(
            '<row r="1"><c r="C1"><f>Rate</f></c><c r="D1"><f t="shared" ref="D1:D2" si="0">A1*Rate</f></c></row><row r="2"><c r="D2"><f t="shared" si="0"/></c></row>',
            { inline: (text) => text.replaceAll('Rate', 'Data!$B$1') },
        );
        expect(formula('C1')).toBe('=Data!$B$1');
        expect(formula('D1')).toBe('=A1*Data!$B$1');
        expect(formula('D2')).toBe('=A2*Data!$B$1');
    });

    // Excel writes neither; read as written, a value that is no finite number is text.
    test('a number that is no number is its text', () => {
        const { cell } = read(
            '<row r="1"><c r="A1"><v>abc</v></c><c r="B1"><v>INF</v></c><c r="C1"><v>1e999</v></c><c r="D1"><v>0x10</v></c><c r="E1"><v> -1.5E+3 </v></c></row>',
        );
        expect(['A1', 'B1', 'C1', 'D1'].map((ref) => cell(ref)?.v)).toEqual(['abc', 'INF', '1e999', '0x10']);
        expect(cell('E1')?.v).toBe(-1500);
    });

    test("a cell naming another row than its row's is dropped, and a cell met again keeps the first", () => {
        const { grid, cell } = read(
            '<row r="1"><c r="A2"><v>1</v></c><c r="B1"><v>2</v></c><c r="B1"><v>3</v></c></row><row r="1"><c r="B1"><v>4</v></c><c r="C1"><v>5</v></c></row>',
        );
        expect(cell('A2')).toBeUndefined();
        expect(cell('B1')).toEqual({ v: 2 });
        expect(cell('C1')).toEqual({ v: 5 });
        expect(grid.cells).toHaveLength(2);
    });

    test("a link takes the grid's cell there, charged for its text alone, and one the grid lacks is a cell of its own", () => {
        const link = { type: 'sheet' as const, sheet: 'sheet-1' };
        const { grid, cell, charged } = read('<row r="1"><c r="A1"><v>1</v></c><c r="B1"/></row>', {
            links: [
                [0, 0, link],
                [4, 2, link],
            ],
        });
        expect(cell('A1')).toEqual({ v: 1, link });
        expect(cell('C5')).toEqual({ link });
        expect(grid.cells).toHaveLength(2);
        expect(charged).toEqual([[0, 0]]);
    });
});
