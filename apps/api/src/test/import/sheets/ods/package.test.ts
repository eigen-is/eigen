import { describe, expect, spyOn, test } from 'bun:test';
import { costRatio } from '@workspace/lib/test/cost-ratio';
import { countCalls } from '@workspace/lib/test/count-calls';
import * as xml from '../../../../lib/core/xml';
import { xmlElements } from '../../../../lib/core/xml';
import { MAX_PACKAGE_XML_BYTES } from '../../../../lib/core/xml-package';
import { BATCH_BYTES, MAX_ELEMENTS, readBudget } from '../../../../lib/import/sheets/batches';
import { readContent } from '../../../../lib/import/sheets/ods/package';
import { odfAttr, odfChild, odfChildren } from '../../../../lib/odf/odf';
import { cell, contentXml, row, table } from '../../../fixtures/ods';
import { present } from '../../../wait-test-helpers';

const TOO_LARGE = 'This spreadsheet is too large to import';
const named = (name: string) => `table:style-name="${name}"`;

function contentOf(xml: string, budget = readBudget(TOO_LARGE)) {
    const content = readContent(Buffer.from(xml), budget);
    const body = odfChild(present(content.root, 'a root'), 'office:body');
    const spreadsheet = body && odfChild(body, 'office:spreadsheet');
    return { ...content, tables: spreadsheet ? odfChildren(spreadsheet, 'table:table') : [] };
}

// The style name of every row of every table's own children, a list per table.
function rowNames(xml: string): (string | undefined)[][] {
    const { tables, rowsAt } = contentOf(xml);
    return tables.map((each) =>
        xmlElements(each).flatMap((child) => [...rowsAt(child)].map((found) => odfAttr(found, 'table:style-name'))),
    );
}

describe('rows cut out of the bytes', () => {
    test.each([
        ['rows side by side', row('', named('a')) + row('', named('b')), ['a', 'b']],
        ['an empty row', `<table:table-row ${named('a')}/>${row('', named('b'))}`, ['a', 'b']],
        ['a row after a column', `<table:table-column/>${row('', named('a'))}`, ['a']],
        ['a comment that looks like a row', `<!-- <table:table-row> -->${row('', named('a'))}`, ['a']],
        ['a comment between two rows', `${row('', named('a'))}<!-- > -->${row('', named('b'))}`, ['a', 'b']],
        [
            'CDATA that looks like the end of a row',
            `${row(`<table:table-cell><text:p><![CDATA[</table:table-row><x>]]></text:p></table:table-cell>`, named('a'))}${row('', named('b'))}`,
            ['a', 'b'],
        ],
        [
            'an attribute that holds a tag’s end',
            `<table:table-row table:x="/>" ${named('a')}>${cell()}</table:table-row>`,
            ['a'],
        ],
        [
            'a table in a cell',
            `${row(`<table:table-cell>${table(row('', named('inside')), 'T')}</table:table-cell>`, named('a'))}${row('', named('b'))}`,
            ['a', 'b'],
        ],
        ['an element whose name only starts alike', `<table:table-rowx/>${row('', named('a'))}`, ['a']],
        ['an instruction', `<?a <table:table-row> ?>${row('', named('a'))}`, ['a']],
        ['white space in a start tag', `<table:table-row\n ${named('a')}\n></table:table-row >`, ['a']],
    ])('%s', (_name, rows, names) => {
        expect(rowNames(contentXml(table(rows)))).toEqual([names]);
    });

    test('the prefix is the file’s own', () => {
        const xml = contentXml(table(row('', named('a'))))
            .replaceAll('table:', 't:')
            .replace('xmlns:table', 'xmlns:t');
        expect(rowNames(xml.replace('xmlns:t:', 'xmlns:table:'))).toEqual([['a']]);
    });

    test('a table that binds the prefix itself is still read', () => {
        const ns = 'xmlns:t="urn:oasis:names:tc:opendocument:xmlns:table:1.0"';
        const own = `<t:table ${ns}><t:table-row t:style-name="a"/></t:table>`;
        expect(rowNames(contentXml(own))).toEqual([['a']]);
        // A prefix bound on the table and used in a row that the root's prefix names.
        for (const space of [' ', '\n', '\t']) {
            const mixed = `<table:table${space}xmlns:x="urn:x"><table:table-row ${named('b')}><x:y/></table:table-row></table:table>`;
            expect(rowNames(contentXml(mixed))).toEqual([['b']]);
        }
    });

    test('a text full of what looks like a declaration costs what any text does', async () => {
        const read = (word: string) => {
            const xml = contentXml(table(row('', named('a'))) + word.repeat(40_000));
            return { run: () => Array.from({ length: 50 }, () => rowNames(xml)) };
        };
        expect(rowNames(contentXml(`${table(row('', named('a')))} xmlns`))).toEqual([['a']]);
        // About 1, and 100 when each is looked back from.
        expect(await costRatio(read(' xmlns'), read(' space'))).toBeLessThan(10);
    });

    test('a mark a file writes itself gives no rows twice', () => {
        const mark = '<rows xmlns="urn:eigen:cut-rows" run="0"/>';
        expect(rowNames(contentXml(table(mark + row('', named('a')) + mark))).flat()).toHaveLength(1);
    });

    test('marks a file writes itself have no batch parsed twice', async () => {
        const count = 40;
        // Half of the runs fill the first batch, and the marks before them go from one batch to the other and back.
        const run = row(cell('', 'x'.repeat((2 * BATCH_BYTES) / count)));
        const marks = Array.from({ length: count }, (_, index) => {
            const other = index % 2 === 0 ? index / 2 : count - (index + 1) / 2;
            return `<rows xmlns="urn:eigen:cut-rows" run="${other}"/>`;
        });
        const forged = contentXml(table(marks.join('')) + table(`${run}<table:x/>`.repeat(count)));
        const parsed = await countCalls(
            100 * forged.length,
            (counter) => counter(spyOn(xml, 'parseXml'), ([input]) => input.length),
            () => rowNames(forged),
        );
        expect(parsed).toBeLessThan(1.5 * forged.length);
    });

    test('rows of several tables and batches stay in their table and in order', () => {
        const wide = 'x'.repeat(BATCH_BYTES / 40);
        const rows = (prefix: string, count: number) =>
            Array.from({ length: count }, (_, index) => row(cell('', wide), named(`${prefix}${index}`))).join('');
        const counts = [100, 1, 0, 45, 2];
        const xml = contentXml(counts.map((count, index) => table(rows(`${index}-`, count))).join(''));
        expect(rowNames(xml)).toEqual(
            counts.map((count, index) => Array.from({ length: count }, (_, at) => `${index}-${at}`)),
        );
    });

    test('many short runs share a batch, charged a mark for each', () => {
        const count = 2000;
        const xml = contentXml(Array.from({ length: count }, () => table(row(cell()))).join(''));
        const rowsWithin = (elements: number) => {
            const budget = readBudget(TOO_LARGE);
            budget.elements.charge(MAX_ELEMENTS - elements);
            const { tables, rowsAt } = contentOf(xml, budget);
            return tables.flatMap((each) => xmlElements(each).flatMap((child) => [...rowsAt(child)]));
        };
        // Each row's two elements and its mark, and one start tag for the batch.
        const needed = 3 * count + xml.indexOf('<office:automatic-styles>');
        expect(rowsWithin(needed)).toHaveLength(count);
        expect(() => rowsWithin(needed - 1)).toThrow(TOO_LARGE);
    });

    test.each([
        ['what is left without the rows', table(row(cell())), 100],
        [
            'a file that is not cut',
            `<table:table xmlns:x="urn:x">${row(cell('', 'x'.repeat(10_000)))}</table:table>`,
            5000,
        ],
    ])('%s is charged before it is parsed', (_name, body, left) => {
        const budget = readBudget(TOO_LARGE);
        budget.chargeWhole(new Uint8Array(MAX_PACKAGE_XML_BYTES - left));
        expect(() => contentOf(contentXml(body), budget)).toThrow(TOO_LARGE);
    });

    test('a long start of the file is parsed with few batches', async () => {
        const rows = row(cell('', 'x'.repeat(BATCH_BYTES / 2))).repeat(16);
        const long = contentXml(table(rows)).replace('?>', `?><!--${'y'.repeat(4 * BATCH_BYTES)}-->`);
        const parsed = await countCalls(
            10 * long.length,
            (count) => count(spyOn(xml, 'parseXml'), ([input]) => input.length),
            () => expect(rowNames(long)).toEqual([Array.from({ length: 16 })]),
        );
        // Twice its length and what is left without the rows; a batch each megabyte parses four times it.
        expect(parsed).toBeLessThan(2.5 * long.length);
    });

    test('a file of more elements than the budget is refused before they are parsed', () => {
        const budget = readBudget(TOO_LARGE);
        budget.elements.charge(MAX_ELEMENTS - 3);
        expect(() => contentOf(contentXml(table(row(cell() + cell() + cell()))), budget)).toThrow(TOO_LARGE);
    });

    test('the attributes the file starts with are charged for each batch, which parses them again', () => {
        const start = ` xmlns:n="urn:${'n'.repeat(15_000)}"`;
        const rows = row(cell('', 'x'.repeat(BATCH_BYTES / 2))).repeat(16);
        const xml = contentXml(table(rows)).replace('<office:document-content', `$&${start}`);
        const spent = (content: string) => {
            const budget = readBudget(TOO_LARGE);
            const charge = spyOn(budget.elements, 'charge');
            const { tables, rowsAt } = contentOf(content, budget);
            for (const each of tables) for (const child of xmlElements(each)) for (const _ of rowsAt(child));
            return charge.mock.calls.reduce((sum, [units]) => sum + units, 0);
        };
        // Sixteen rows of half a batch take at least eight batches.
        expect(spent(xml) - spent(contentXml(table(rows)))).toBeGreaterThan(8 * start.length);
    });

    test.each([
        ['a column', (wide: string) => table(`<table:table-column ${wide}/>${row('')}`)],
        ['a row', (wide: string) => table(row('', wide))],
        ['a row of a file that is not cut', (wide: string) => table(row('', wide), 'T', ' xmlns:x="urn:x"')],
    ])('%s of far more attributes than any real one has is refused', (_name, body) => {
        const read = (count: number) =>
            rowNames(contentXml(body(Array.from({ length: count }, (_, index) => `table:a${index}=""`).join(' '))));
        expect(read(128)).toEqual([[undefined]]);
        expect(() => read(129)).toThrow('Too many attributes');
    });

    test('a row longer than a batch may be is refused', () => {
        const long = table(row(cell('', 'x'.repeat(12 * BATCH_BYTES))));
        expect(() => contentOf(contentXml(long))).toThrow(TOO_LARGE);
    });
});
