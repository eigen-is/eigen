import { describe, expect, spyOn, test } from 'bun:test';
import { parseA1Range, storedText } from '@workspace/formula/text';
import type {
    ConditionalFormatRule,
    DataValidationRule,
    DefaultConditionalFormatRule,
    RuleLook,
    SheetValidation,
    SingleRange,
} from '@workspace/lib/sheets';
import * as sheets from '@workspace/lib/sheets';
import { MAX_RULE_RANGES, REFERENCE_ROW_COUNT } from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, Rect, ValidationRecord } from '@workspace/lib/sheets/ops';
import { costRatio } from '@workspace/lib/test/cost-ratio';
import { countCalls } from '@workspace/lib/test/count-calls';
import { generateNKeysBetween } from '@workspace/lib/vector';
import { escapeXml } from '@workspace/lib/xml';
import type { CountedWarningCode } from '../../../../lib/document/transform/protocol';
import { rulesXml } from '../../../../lib/export/sheets/xlsx/rules';
import type { SheetSpec } from '../../../fixtures/sheets-book';
import { bookOf } from '../../../fixtures/sheets-book';
import { formatsOf, ruleAt, validationsByCell } from '../../../fixtures/validations';
import { gridContext } from '../../../fixtures/xlsx';

// A sheet's conditional formats and data validations as the writer writes them, in Excel's own form. The book holds
// each rule over its rectangles, on Sheet1 beside a sheet whose name a formula must quote.

const rectOf = ({ row, column }: SingleRange): Rect => [row[0], column[0], row[1], column[1]];

function formatRecord(rule: ConditionalFormatRule): ConditionalFormatRecord {
    return { ...rule, ranges: rule.ranges.map(rectOf) };
}

const OTHER: SheetSpec = { id: 's2', name: "Q1 'plan' data" };

// The write counts the overlap checks of its cut, the innermost step of every lookup the cut's fixes made fast. The
// spy throws once the count passes `maxChecks`, so a cut that checks every pair fails at once instead of in a minute.
async function written(
    {
        conditionalFormats = {},
        dataValidations = {},
    }: {
        conditionalFormats?: Record<string, ConditionalFormatRule>;
        dataValidations?: Record<string, SheetValidation>;
    },
    maxChecks = Number.POSITIVE_INFINITY,
) {
    const lost: CountedWarningCode[] = [];
    const conditionalFormat = Object.fromEntries(
        Object.entries(conditionalFormats).map(([id, rule]) => [id, formatRecord(rule)]),
    );
    const validation = Object.fromEntries(
        Object.entries(dataValidations).map(([id, { ranges, order, rule }]): [string, ValidationRecord] => [
            id,
            { ranges: ranges.map(rectOf), order, rule },
        ]),
    );
    const book = bookOf({ records: { conditionalFormat, validation } }, OTHER);
    const context = gridContext(book, (code) => lost.push(code));
    let xml = '';
    const checks = await countCalls(
        maxChecks,
        (count) => count(spyOn(sheets, 'rangesOverlap')),
        () => {
            xml = rulesXml(book.sheets()[0], context);
        },
    );
    expect(checks).toBeLessThanOrEqual(maxChecks);
    return { xml, lost };
}

type FormatList = Parameters<typeof formatsOf>[0];

const RANGE: SingleRange[] = [{ row: [0, 4], column: [1, 1] }];

// A formula as typed at a cell, B1 where RANGE starts unless given, as the key a rule holds.
function keyAt(typed: string, row = 0, column = 1): string {
    const key = storedText(typed, row, column, () => undefined);
    if (typeof key !== 'string') throw new Error(key.reason);
    return key;
}
const RED: RuleLook = { fc: '#9C0006', bg: '#FFC7CE' };

const condition = (
    conditionName: DefaultConditionalFormatRule['conditionName'],
    conditionValue: string[],
    look: RuleLook = RED,
    ranges = RANGE,
): Extract<FormatList[number], { type: 'default' }> => ({
    type: 'default',
    ranges,
    look,
    conditionName,
    conditionValue,
});

// Each rule's opening tag, in the file's order.
const cfRules = (xml: string) => [...xml.matchAll(/<cfRule [^>]*>/g)].map(([tag]) => tag);

describe('a conditional format', () => {
    test("every kind the engine evaluates is written as Excel's own rule, none lost", async () => {
        const rules: FormatList = [
            condition('greaterThan', ['10']),
            condition('greaterThanOrEqual', ['-1.5']),
            condition('lessThan', ['0']),
            condition('lessThanOrEqual', ['.5']),
            condition('equal', ['say "hi"']),
            condition('notEqual', ['x']),
            condition('between', ['2', '5']),
            condition('notBetween', ['2', 'b']),
            condition('textContains', ['a "b" & <c>']),
            condition('formula', [keyAt('=AND(B1>2,$A$1<>"")')]),
            condition('top10', ['7']),
            condition('top10_percent', ['15']),
            condition('last10', ['3']),
            condition('last10_percent', ['20']),
            condition('aboveAverage', []),
            condition('belowAverage', []),
            condition('duplicateValue', ['0']),
            condition('duplicateValue', ['1']),
            {
                type: 'colorGradation',
                ranges: RANGE,
                stops: [
                    { color: '#F8696B', at: 'min' },
                    { color: '#FFEB84', at: { percentile: 50 } },
                    { color: '#63BE7B', at: 'max' },
                ],
            },
            { type: 'dataBar', ranges: RANGE, color: '#638EC6' },
        ];
        const { xml, lost } = await written({ conditionalFormats: formatsOf(rules) });
        expect(lost).toEqual([]);
        // The looks and priorities have tests of their own.
        const forms = xml
            .replaceAll(/ (dxfId|priority)="\d+"/g, '')
            .match(/<cfRule .*?(?=<cfRule |<\/conditionalFormatting>)/g);
        expect(forms).toEqual([
            '<cfRule type="cellIs" operator="greaterThan"><formula>10</formula></cfRule>',
            '<cfRule type="cellIs" operator="greaterThanOrEqual"><formula>-1.5</formula></cfRule>',
            '<cfRule type="cellIs" operator="lessThan"><formula>0</formula></cfRule>',
            '<cfRule type="cellIs" operator="lessThanOrEqual"><formula>.5</formula></cfRule>',
            '<cfRule type="cellIs" operator="equal"><formula>&quot;say &quot;&quot;hi&quot;&quot;&quot;</formula></cfRule>',
            '<cfRule type="cellIs" operator="notEqual"><formula>&quot;x&quot;</formula></cfRule>',
            '<cfRule type="cellIs" operator="between"><formula>2</formula><formula>5</formula></cfRule>',
            '<cfRule type="cellIs" operator="notBetween"><formula>2</formula><formula>&quot;b&quot;</formula></cfRule>',
            '<cfRule type="containsText" operator="containsText" text="a &quot;b&quot; &amp; &lt;c&gt;"><formula>NOT(ISERROR(SEARCH(&quot;a &quot;&quot;b&quot;&quot; &amp; &lt;c&gt;&quot;,B1)))</formula></cfRule>',
            '<cfRule type="expression"><formula>AND(B1&gt;2,$A$1&lt;&gt;&quot;&quot;)</formula></cfRule>',
            '<cfRule type="top10" rank="7"/>',
            '<cfRule type="top10" percent="1" rank="15"/>',
            '<cfRule type="top10" bottom="1" rank="3"/>',
            '<cfRule type="top10" percent="1" bottom="1" rank="20"/>',
            '<cfRule type="aboveAverage"/>',
            '<cfRule type="aboveAverage" aboveAverage="0"/>',
            '<cfRule type="duplicateValues"/>',
            '<cfRule type="uniqueValues"/>',
            '<cfRule type="colorScale"><colorScale><cfvo type="min"/><cfvo type="percentile" val="50"/><cfvo type="max"/><color rgb="FFF8696B"/><color rgb="FFFFEB84"/><color rgb="FF63BE7B"/></colorScale></cfRule>',
            '<cfRule type="dataBar"><dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="FF638EC6"/></dataBar></cfRule>',
        ]);
    });

    test('the rules of the same ranges share a block, each with its look, priority and stop, read at the first cell', async () => {
        const bold: RuleLook = { fc: '#9C0006', bl: 1, it: 1, un: 1, cl: 1 };
        const apart: SingleRange[] = [
            { row: [2, 8], column: [3, 3] },
            { row: [0, 0], column: [0, 0] },
            { row: [1, 3], column: [2, 2] },
        ];
        const { xml } = await written({
            conditionalFormats: formatsOf([
                condition('textContains', ['a"b'], RED, apart),
                condition('formula', ['=LEN(RC)>2'], RED, apart),
                condition('duplicateValue', ['0'], RED, apart),
                { ...condition('equal', ['say "hi"'], bold), stop: 1 },
                {
                    type: 'colorGradation',
                    ranges: RANGE,
                    stops: [
                        { color: '#fff', at: 'min' },
                        { color: 'rgb(99, 190, 123)', at: 'max' },
                    ],
                },
                {
                    type: 'colorGradation',
                    ranges: RANGE,
                    stops: [
                        { color: '#F8696B', at: { number: -5 } },
                        { color: '#FFEB84', at: { percent: 50 } },
                        { color: '#63BE7B', at: { percentile: 90 } },
                    ],
                },
                { type: 'dataBar', ranges: RANGE, color: '#63c' },
            ]),
        });
        expect(xml).toBe(
            '<conditionalFormatting sqref="D3:D9 A1 C2:C4">' +
                '<cfRule type="containsText" dxfId="0" priority="7" operator="containsText" text="a&quot;b"><formula>NOT(ISERROR(SEARCH(&quot;a&quot;&quot;b&quot;,D3)))</formula></cfRule>' +
                '<cfRule type="expression" dxfId="0" priority="6"><formula>LEN(D3)&gt;2</formula></cfRule>' +
                '<cfRule type="duplicateValues" dxfId="0" priority="5"/>' +
                '</conditionalFormatting>' +
                '<conditionalFormatting sqref="B1:B5">' +
                '<cfRule type="cellIs" dxfId="1" priority="4" stopIfTrue="1" operator="equal"><formula>&quot;say &quot;&quot;hi&quot;&quot;&quot;</formula></cfRule>' +
                '<cfRule type="colorScale" priority="3"><colorScale><cfvo type="min"/><cfvo type="max"/><color rgb="FFFFFFFF"/><color rgb="FF63BE7B"/></colorScale></cfRule>' +
                '<cfRule type="colorScale" priority="2"><colorScale><cfvo type="num" val="-5"/><cfvo type="percent" val="50"/><cfvo type="percentile" val="90"/><color rgb="FFF8696B"/><color rgb="FFFFEB84"/><color rgb="FF63BE7B"/></colorScale></cfRule>' +
                '<cfRule type="dataBar" priority="1"><dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="FF6633CC"/></dataBar></cfRule>' +
                '</conditionalFormatting>',
        );
    });

    test("a scale's limit that is a formula is written as it reads at A1, without its =", async () => {
        const scale = (number: string, percent: string, percentile: string): FormatList[number] => ({
            type: 'colorGradation',
            ranges: RANGE,
            stops: [
                { color: '#F8696B', at: { number } },
                { color: '#FFEB84', at: { percent } },
                { color: '#63BE7B', at: { percentile } },
            ],
        });
        const { xml, lost } = await written({
            conditionalFormats: formatsOf([
                scale('=[s2]!R34C2', '=IF(R1C1="a<b",10,20)', '=R2C3'),
                scale('=[gone]!R1C1', '=5', '=R1C1'),
                // More text than Excel holds.
                scale(`=${Array(2700).fill('R1C1').join('+')}`, '=5', '=R1C1'),
            ]),
        });
        expect(xml.match(/<cfvo [^>]*>/g)).toEqual([
            `<cfvo type="num" val="${escapeXml("'Q1 ''plan'' data'!$B$34")}"/>`,
            '<cfvo type="percent" val="IF($A$1=&quot;a&lt;b&quot;,10,20)"/>',
            '<cfvo type="percentile" val="$C$2"/>',
            '<cfvo type="num" val="#REF!"/>',
            '<cfvo type="percent" val="5"/>',
            '<cfvo type="percentile" val="$A$1"/>',
        ]);
        expect(lost).toEqual(['conditional-formats-dropped']);
    });

    test('a formula is written without its = and with the prefix Excel stores a newer function under', async () => {
        const rules = [condition('formula', [keyAt('=XLOOKUP(B1,A:A,C:C)>0')])];
        const { xml } = await written({ conditionalFormats: formatsOf(rules) });
        expect(xml).toContain(
            '<cfRule type="expression" dxfId="0" priority="1"><formula>_xlfn.XLOOKUP(B1,A:A,C:C)&gt;0</formula>',
        );
    });

    test('equal looks share a dxf through the registry, and a rule without a look names none', async () => {
        const { xml } = await written({
            conditionalFormats: formatsOf([
                condition('greaterThan', ['1']),
                condition('lessThan', ['0'], { bg: '#00FF00' }),
                condition('equal', ['2']),
                condition('notEqual', ['3'], {}),
            ]),
        });
        expect(cfRules(xml).map((tag) => tag.match(/dxfId="(\d+)"/)?.[1])).toEqual(['0', '1', '0', undefined]);
    });

    test('the last rule has priority 1, a dropped rule leaves no gap, and the rest are dropped and counted', async () => {
        const long = `"${'x'.repeat(256)}"`;
        const { xml, lost } = await written({
            conditionalFormats: formatsOf([
                condition('greaterThan', ['1']),
                condition('occurrenceDate', ['2026-01-31']),
                condition('lessThan', ['0']),
                condition('duplicateValue', ['2']),
                {
                    type: 'colorGradation',
                    ranges: RANGE,
                    stops: [
                        { color: '#FFFFFF', at: 'min' },
                        { color: 'hsl(0, 50%, 50%)', at: 'max' },
                    ],
                },
                { type: 'dataBar', ranges: RANGE, color: 'transparent' },
                // A key within its bound that reads far down the grid as more text than Excel holds.
                condition('formula', [`=${Array(2700).fill('RC').join('+')}`], RED, [
                    { row: [999_999, 999_999], column: [1, 1] },
                ]),
                condition('equal', ['x'.repeat(256)]),
                condition('textContains', ['x'.repeat(256)]),
                condition('formula', [keyAt(`=B1=${long}`)]),
                condition('equal', ['3']),
            ]),
        });
        expect([...xml.matchAll(/priority="(\d+)" operator="(\w+)"/g)].map(([, n, operator]) => [n, operator])).toEqual(
            [
                ['3', 'greaterThan'],
                ['2', 'lessThan'],
                ['1', 'equal'],
            ],
        );
        expect(lost).toEqual(Array(8).fill('conditional-formats-dropped'));
    });

    // A number test that backtracks is quadratic in a run of digits: 100,000 of them took 9 s.
    // Past Excel's 255 characters a quoted string drops the rule, counted.
    test('weighs a text operand of 100,000 digits in linear time and drops it', async () => {
        const rule = (text: string) => ({ conditionalFormats: formatsOf([condition('equal', [text])]) });
        const digits = rule(`${'1'.repeat(100_000)}x`);
        const letters = rule('x'.repeat(100_000));
        expect(await written(digits)).toEqual({ xml: '', lost: ['conditional-formats-dropped'] });
        // One write of the digits against four thousand of as many letters, which no number test walks: far under 1,
        // and hundreds where the test backtracks.
        const ratio = await costRatio(
            { run: () => written(digits) },
            {
                run: async () => {
                    for (let i = 0; i < 4000; i++) await written(letters);
                },
            },
        );
        expect(ratio).toBeLessThan(1);
    });

    test("a rule's order key decides its priority, whatever its id", async () => {
        const { xml } = await written({
            conditionalFormats: {
                a: { ...condition('equal', ['3']), order: 'a2' },
                z: { ...condition('greaterThan', ['1']), order: 'a0' },
                m: { ...condition('lessThan', ['0']), order: 'a1' },
            },
        });
        expect([...xml.matchAll(/priority="(\d+)" operator="(\w+)"/g)].map(([, n, operator]) => [n, operator])).toEqual(
            [
                ['3', 'greaterThan'],
                ['2', 'lessThan'],
                ['1', 'equal'],
            ],
        );
    });

    test('a sheet without rules writes nothing', async () => {
        expect((await written({})).xml).toBe('');
        expect((await written({ conditionalFormats: {}, dataValidations: {} })).xml).toBe('');
    });
});

// Validation rules from a list, the last in the list winning where they overlap: the ids validation-1 and on, each
// with the next order key.
function numbered(rules: Pick<SheetValidation, 'ranges' | 'rule'>[]): Record<string, SheetValidation> {
    const orders = generateNKeysBetween(null, null, rules.length);
    return Object.fromEntries(rules.map((rule, i) => [`validation-${i + 1}`, { ...rule, order: orders[i] }]));
}

const list = (...texts: string[]): DataValidationRule => ({ type: 'list', options: texts.map((text) => ({ text })) });

// The options each cell's written list offers, read off the sqrefs, or undefined where none covers it. Two rules over
// one cell fail, as the file must hold no overlap.
function writtenLists(xml: string) {
    const rules = [...xml.matchAll(/<dataValidation [^>]*sqref="([^"]*)"><formula1>&quot;([^<]*)&quot;</g)].map(
        ([, sqref, options]) => ({ ranges: sqref.split(' ').map((ref) => parseA1Range(ref)), options }),
    );
    const covers = (range: ReturnType<typeof parseA1Range>, r: number, c: number) =>
        range !== null &&
        r >= range.start.row &&
        r <= range.end.row &&
        c >= range.start.column &&
        c <= range.end.column;
    return (r: number, c: number): string | undefined => {
        const covering = rules.filter(({ ranges }) => ranges.some((range) => covers(range, r, c)));
        expect(covering.length).toBeLessThanOrEqual(1);
        return covering[0]?.options;
    };
}

// The options of the book's list over a cell, as writtenLists reads them.
function listAt(validations: Record<string, SheetValidation>, r: number, c: number): string | undefined {
    const rule = ruleAt(validations, r, c);
    return rule?.type === 'list' && 'options' in rule ? rule.options.map(({ text }) => text).join(',') : undefined;
}

describe('a data validation', () => {
    test('each kind Excel holds is written as its own type, operator and formulas', async () => {
        const rules: DataValidationRule[] = [
            list('Red', ' Blue', 'say "hi"'),
            { type: 'list', source: { sheet: 's2', rect: [1, 0, 3, 0] } },
            { type: 'list', source: { sheet: 's1', rect: [0, 5, REFERENCE_ROW_COUNT - 1, 5] }, several: 1 },
            { type: 'list', source: null },
            { type: 'list', source: { sheet: 'gone', rect: [0, 0, 2, 0] } },
            { type: 'number', kind: 'whole', condition: 'between', values: [1, 10] },
            { type: 'number', condition: 'greaterThan', values: [0.5] },
            { type: 'number', condition: 'notEqual', values: [-1.5] },
            { type: 'length', condition: 'lessThanOrEqual', values: [12] },
            { type: 'date', condition: 'notBetween', values: [46027, 46387] },
            { type: 'date', condition: 'greaterThanOrEqual', values: [46027] },
            { type: 'date', condition: 'between', values: [46027, 46387] },
            { type: 'date', condition: 'lessThan', values: [46027] },
            { type: 'number', condition: 'equal', values: [3], reject: 1 },
            { type: 'number', condition: 'equal', values: [3], help: 'Not "3" & <b>' },
            { type: 'number', condition: 'equal', values: [3], help: '' },
        ];
        const { xml, lost } = await written({
            dataValidations: validationsByCell(Object.fromEntries(rules.map((rule, row) => [`${row}_0`, rule]))),
        });
        expect(lost).toEqual([]);
        expect(xml.match(/<dataValidation .*?<\/dataValidation>/g)).toEqual([
            '<dataValidation type="list" allowBlank="1" sqref="A1"><formula1>&quot;Red, Blue,say &quot;&quot;hi&quot;&quot;&quot;</formula1></dataValidation>',
            '<dataValidation type="list" allowBlank="1" sqref="A2"><formula1>&apos;Q1 &apos;&apos;plan&apos;&apos; data&apos;!$A$2:$A$4</formula1></dataValidation>',
            '<dataValidation type="list" allowBlank="1" sqref="A3"><formula1>Sheet1!$F$1:$F$1048576</formula1></dataValidation>',
            '<dataValidation type="list" allowBlank="1" sqref="A4"><formula1>#REF!</formula1></dataValidation>',
            '<dataValidation type="list" allowBlank="1" sqref="A5"><formula1>#REF!</formula1></dataValidation>',
            '<dataValidation type="whole" allowBlank="1" sqref="A6"><formula1>1</formula1><formula2>10</formula2></dataValidation>',
            '<dataValidation type="decimal" operator="greaterThan" allowBlank="1" sqref="A7"><formula1>0.5</formula1></dataValidation>',
            '<dataValidation type="decimal" operator="notEqual" allowBlank="1" sqref="A8"><formula1>-1.5</formula1></dataValidation>',
            '<dataValidation type="textLength" operator="lessThanOrEqual" allowBlank="1" sqref="A9"><formula1>12</formula1></dataValidation>',
            '<dataValidation type="date" operator="notBetween" allowBlank="1" sqref="A10"><formula1>46027</formula1><formula2>46387</formula2></dataValidation>',
            '<dataValidation type="date" operator="greaterThanOrEqual" allowBlank="1" sqref="A11"><formula1>46027</formula1></dataValidation>',
            '<dataValidation type="date" allowBlank="1" sqref="A12"><formula1>46027</formula1><formula2>46387</formula2></dataValidation>',
            '<dataValidation type="date" operator="lessThan" allowBlank="1" sqref="A13"><formula1>46027</formula1></dataValidation>',
            '<dataValidation type="decimal" operator="equal" allowBlank="1" showErrorMessage="1" sqref="A14"><formula1>3</formula1></dataValidation>',
            '<dataValidation type="decimal" operator="equal" allowBlank="1" showInputMessage="1" prompt="Not &quot;3&quot; &amp; &lt;b&gt;" sqref="A15"><formula1>3</formula1></dataValidation>',
            '<dataValidation type="decimal" operator="equal" allowBlank="1" sqref="A16"><formula1>3</formula1></dataValidation>',
        ]);
    });

    test("a list's source names its sheet as the workbook writes it, a repaired name too", () => {
        const book = bookOf(
            {
                records: {
                    validation: {
                        v: {
                            ranges: [[0, 0, 0, 0]],
                            order: 'a0',
                            rule: { type: 'list', source: { sheet: 's2', rect: [0, 1, 4, 1] } },
                        },
                    },
                },
            },
            { name: 'History' },
        );
        const xml = rulesXml(
            book.sheets()[0],
            gridContext(book, () => {}),
        );
        expect(xml).toContain('<formula1>&apos;History (2)&apos;!$B$1:$B$5</formula1>');
    });

    test('one element a rule over its ranges, the ranges and the rules in order of their top-left cells', async () => {
        // An L of the list, B5 and B2:C4, beside a column of numbers broken by a gap.
        const dataValidations: Record<string, SheetValidation> = {
            list: {
                ranges: [
                    { row: [4, 4], column: [1, 1] },
                    { row: [1, 3], column: [1, 2] },
                ],
                order: 'a0',
                rule: list('a', 'b'),
            },
            numbers: {
                ranges: [
                    { row: [0, 2], column: [4, 4] },
                    { row: [5, 5], column: [4, 4] },
                ],
                order: 'a1',
                rule: { type: 'number', condition: 'between', values: [1, 10] },
            },
        };
        const { xml } = await written({ dataValidations });
        expect([...xml.matchAll(/sqref="([^"]*)"/g)].map(([, sqref]) => sqref)).toEqual(['E1:E3 E6', 'B2:C4 B5']);
    });

    // Where rules overlap the last in order wins, and a file read back numbers its rules in the file's order. So the
    // export cuts each rule out of the cells a later rule holds, and no two sqrefs overlap.
    test('rules that overlap keep the winner of every cell in the file', async () => {
        const dataValidations = numbered([
            { ranges: [{ row: [5, 6], column: [1, 2] }], rule: list('x', 'y') },
            { ranges: [{ row: [0, 9], column: [0, 1] }], rule: list('a', 'b') },
        ]);
        const { xml } = await written({ dataValidations });
        expect([...xml.matchAll(/sqref="([^"]*)"/g)].map(([, sqref]) => sqref)).toEqual(['A1:B10', 'C6:C7']);
        const listOf = writtenLists(xml);
        for (let r = 0; r < 10; r += 1) {
            for (let c = 0; c < 3; c += 1) {
                expect(listOf(r, c)).toBe(listAt(dataValidations, r, c));
            }
        }
    });

    // Many small ranges over many others, every pair close, which a check per pair made take seconds.
    test('two rules of as many ranges as a rule may hold, close together, cut in a moment', async () => {
        const cells = (from: number) =>
            Array.from({ length: MAX_RULE_RANGES }, (_, i) => ({
                row: [from + 2 * i, from + 2 * i],
                column: [1, 1],
            }));
        const dataValidations = numbered([
            { ranges: cells(0), rule: list('a', 'b') },
            { ranges: cells(1), rule: list('c', 'd') },
        ]);
        // About 262 thousand checks; a check of each range against every range above is 67 million.
        const { xml, lost } = await written({ dataValidations }, 4_000_000);
        expect(lost).toEqual([]);
        const listOf = writtenLists(xml);
        for (const r of [0, 1, 2 * MAX_RULE_RANGES - 1]) {
            expect(listOf(r, 1)).toBe(listAt(dataValidations, r, 1));
        }
    });

    // Every rule's ranges spread over the rows of all the others, so each rule is near every range of every higher one,
    // which a check of each rule against those ranges made take seconds.
    test('as many rules as a sheet may hold, spread over each other, cut in a moment', async () => {
        const count = 1024;
        const dataValidations = numbered(
            Array.from({ length: count }, (_, k) => ({
                ranges: Array.from({ length: 64 }, (_, i) => ({
                    row: [count * i + k, count * i + k],
                    column: [1, 1],
                })),
                rule: list(`${k}`),
            })),
        );
        // About 2.1 million checks; a walk of every range of every higher rule per rule is 36 million.
        const { xml, lost } = await written({ dataValidations }, 8_500_000);
        expect(lost).toEqual([]);
        const listOf = writtenLists(xml);
        for (const r of [0, count - 1, count * 64 - 1]) {
            expect(listOf(r, 1)).toBe(listAt(dataValidations, r, 1));
        }
    });

    // Each rule in a band of rows of its own, with as many ranges as a rule may hold side by side, so a lookup that
    // walks a rule's own ranges, or every range above it, takes most of a minute.
    const bandList = (height: number) =>
        Array.from({ length: 64 }, (_, k) => ({
            ranges: Array.from({ length: MAX_RULE_RANGES }, (_, i) => ({
                row: [height * k, height * k + height - 1],
                column: [i, i],
            })),
            rule: list('a', 'b'),
        }));

    // Each rule's ranges as the file lists them, in the file's order of rules.
    const sqrefs = (xml: string) => [...xml.matchAll(/ sqref="([^"]*)"/g)].map(([, sqref]) => sqref.split(' '));

    test('many rules of many ranges, each in a band of its own, are kept whole in a moment', async () => {
        for (const height of [64, 16384]) {
            // 2,016 checks of the bounds; an index of the rule's own and lower ranges is 34 million or more.
            const { xml, lost } = await written({ dataValidations: numbered(bandList(height)) }, 260_000);
            expect(lost).toEqual([]);
            const ranges = sqrefs(xml);
            expect(ranges.map((each) => each.length)).toEqual(Array(64).fill(MAX_RULE_RANGES));
            expect(ranges.map(([first]) => first)).toEqual(
                Array.from({ length: 64 }, (_, k) => `A${height * k + 1}:A${height * k + height}`),
            );
        }
    });

    test('many rules of many ranges, each in a band a higher rule touches once, are cut in a moment', async () => {
        const dataValidations = numbered([
            ...bandList(64),
            {
                ranges: Array.from({ length: 64 }, (_, k) => ({ row: [64 * k, 64 * k], column: [0, 0] })),
                rule: list('x'),
            },
        ]);
        // 4,160 checks; an index of every rule's ranges, own and lower, is 34 million.
        const { xml, lost } = await written({ dataValidations }, 370_000);
        expect(lost).toEqual([]);
        const listOf = writtenLists(xml);
        for (const [r, c] of [
            [0, 0],
            [1, 0],
            [0, 1],
            [64 * 63, 0],
            [64 * 63 + 63, MAX_RULE_RANGES - 1],
        ]) {
            expect(listOf(r, c)).toBe(listAt(dataValidations, r, c));
        }
    });

    // Whole rows, each rule's a row in every band of 64, so each range covers too many square tiles to keep in them.
    // A lookup that checks every such range against every other takes most of a minute.
    test('many rules of whole rows, interleaved, are kept whole in a moment', async () => {
        const dataValidations = numbered(
            Array.from({ length: 64 }, (_, k) => ({
                ranges: Array.from({ length: 2048 }, (_, i) => ({
                    row: [64 * i + k, 64 * i + k],
                    column: [0, 16383],
                })),
                rule: list('a', 'b'),
            })),
        );
        // About 4.1 million checks; with whole rows in the list every lookup checks, over 200 million.
        const { xml, lost } = await written({ dataValidations }, 30_000_000);
        expect(lost).toEqual([]);
        expect(sqrefs(xml).map((ranges) => ranges.length)).toEqual(Array(64).fill(2048));
    });

    // A whole column sits in the index's grid of tall bands, while single cells sit in its square tiles and a whole row
    // in its wide bands. A lookup must find the overlaps across grids both ways: a column under higher cells and rows,
    // and cells and a row under a higher column.
    test('whole columns cut and are cut by cells and rows kept in the other grids', async () => {
        const column = (c: number) => ({ row: [0, REFERENCE_ROW_COUNT - 1], column: [c, c] });
        const row = (r: number) => ({ row: [r, r], column: [0, 16383] });
        const cell = (r: number, c: number) => ({ row: [r, r], column: [c, c] });
        const dataValidations = numbered([
            { ranges: [cell(19, 1), cell(19, 2), cell(29, 3), row(39)], rule: list('bottom') },
            { ranges: [column(1), column(3)], rule: list('columns') },
            { ranges: [cell(2, 1), row(9), cell(70_000, 3)], rule: list('top') },
        ]);
        const { xml, lost } = await written({ dataValidations });
        expect(lost).toEqual([]);
        const listOf = writtenLists(xml);
        for (const r of [0, 2, 9, 19, 29, 39, 70_000, REFERENCE_ROW_COUNT - 1]) {
            for (const c of [0, 1, 2, 3, 4, 16383]) {
                expect(listOf(r, c)).toBe(listAt(dataValidations, r, c));
            }
        }
    });

    // A cut can split each of a rule's ranges in two, and the importer drops a rule of more ranges than a rule may
    // hold. So the export joins what it cut, and drops and counts a rule still past the cap.
    test('a rule the cuts leave with more ranges than a rule may hold is dropped and counted', async () => {
        const rows = Array.from({ length: MAX_RULE_RANGES }, (_, r) => ({ row: [r, r], column: [0, 9] }));
        const cuts = Array.from({ length: MAX_RULE_RANGES }, (_, i) => ({ row: [2 * i, 2 * i], column: [4, 4] }));
        const column = [{ row: [0, 2 * MAX_RULE_RANGES - 1], column: [4, 4] }];
        const cut = await written({
            dataValidations: numbered([
                { ranges: rows, rule: list('a', 'b') },
                { ranges: cuts, rule: list('a', 'b') },
            ]),
        });
        expect(cut.lost).toEqual(['validations-dropped']);
        expect(sqrefs(cut.xml)).toHaveLength(1);
        const rejoined = await written({
            dataValidations: numbered([
                { ranges: rows, rule: list('a', 'b') },
                { ranges: column, rule: list('a', 'b') },
            ]),
        });
        expect(rejoined.lost).toEqual([]);
        expect(rejoined.xml).toContain('sqref="A1:D8192 F1:J8192"');
    });

    test('a whole-column rule writes the whole column', async () => {
        const ranges = [{ row: [0, REFERENCE_ROW_COUNT - 1], column: [1, 1] }];
        const { xml } = await written({ dataValidations: { v: { ranges, order: 'a0', rule: list('a', 'b') } } });
        expect(xml).toContain(`sqref="B1:B${REFERENCE_ROW_COUNT}"`);
    });

    test.each([
        ['contains', 'ISNUMBER(SEARCH(&quot;a&quot;&quot;b&quot;,B3))'],
        ['notContains', 'NOT(ISNUMBER(SEARCH(&quot;a&quot;&quot;b&quot;,B3)))'],
        ['exactly', 'EXACT(B3,&quot;a&quot;&quot;b&quot;)'],
    ] as const)('a text rule that %s is a custom formula on its first cell', async (match, formula) => {
        const { xml, lost } = await written({
            dataValidations: {
                v: {
                    ranges: [{ row: [2, 3], column: [1, 1] }],
                    order: 'a0',
                    rule: { type: 'text', match, text: 'a"b' },
                },
            },
        });
        expect(xml).toContain(
            `<dataValidation type="custom" allowBlank="1" sqref="B3:B4"><formula1>${formula}</formula1></dataValidation>`,
        );
        expect(lost).toEqual([]);
    });

    test('what Excel cannot hold is dropped, counted once a rule; a long prompt is cut and counted', async () => {
        const { xml, lost } = await written({
            dataValidations: {
                ...validationsByCell({
                    '3_0': list('x'.repeat(256)),
                    '4_0': { type: 'text', match: 'contains', text: 'x'.repeat(256) },
                    '5_0': list('Smith, J', 'Jones'),
                    '7_0': list('x'.repeat(255)),
                    '8_0': { type: 'number', condition: 'equal', values: [3], help: 'p'.repeat(300) },
                }),
                ticks: {
                    ranges: [{ row: [0, 1], column: [0, 0] }],
                    order: 'a0',
                    rule: { type: 'tickBox', checked: 'TRUE', unchecked: 'FALSE' },
                },
            },
        });
        expect(sqrefs(xml)).toEqual([['A8'], ['A9']]);
        expect(xml).toContain(` prompt="${'p'.repeat(255)}"`);
        expect(lost).toEqual([...Array(4).fill('validations-dropped'), 'validation-prompts-cut']);
    });

    test("a prompt is cut before a surrogate pair's halves, never between them", async () => {
        const { xml, lost } = await written({
            dataValidations: validationsByCell({
                '0_0': { type: 'number', condition: 'equal', values: [3], help: `${'p'.repeat(254)}😀` },
            }),
        });
        expect(xml).toContain(` prompt="${'p'.repeat(254)}"`);
        expect(lost).toEqual(['validation-prompts-cut']);
    });

    test('conditional formats come before validations, as CT_Worksheet orders them', async () => {
        const { xml } = await written({
            dataValidations: validationsByCell({ '0_0': list('a') }),
            conditionalFormats: formatsOf([condition('greaterThan', ['1'])]),
        });
        expect(xml.indexOf('<conditionalFormatting')).toBe(0);
        expect(xml.indexOf('<dataValidations')).toBeGreaterThan(0);
    });
});
