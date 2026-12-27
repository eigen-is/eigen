import { describe, expect, test } from 'bun:test';
import { parseStored, printA1, sheetFinder, storedText } from '@workspace/formula/text';
import type { DataValidationRule } from '@workspace/lib/sheets';
import { MAX_CONDITIONAL_FORMATS, MAX_RULE_RANGES, MAX_VALIDATIONS, REFERENCE_ROW_COUNT } from '@workspace/lib/sheets';
import { MAX_HELP_TEXT, MAX_LIST_OPTIONS } from '@workspace/lib/sheets/limits';
import type { Rect } from '@workspace/lib/sheets/ops';
import type { CountedWarningCode } from '../../../../lib/document/transform/protocol';
import { cellKey } from '../../../../lib/import/sheets/xlsx/cells';
import { readRules } from '../../../../lib/import/sheets/xlsx/rules';
import { readDxfs } from '../../../../lib/import/sheets/xlsx/styles';
import { parseOoxml } from '../../../../lib/ooxml/ooxml';
import { ruleList, rulesByCell } from '../../../fixtures/imported-sheets';
import { SML, sheetXml } from '../../../fixtures/xlsx';

// A worksheet's conditional formats and data validations, Excel 2010's extensions besides, and each rule's output
// charged before it is built.

const PALETTE = ['#FFFFFF', '#000000', '#E7E6E6', '#44546A', '#4472C4'];
const X14 = 'http://schemas.microsoft.com/office/spreadsheetml/2009/9/main';
const XM = 'http://schemas.microsoft.com/office/excel/2006/main';

const DXFS = readDxfs(
    parseOoxml(
        `<styleSheet xmlns="${SML}"><dxfs count="5">
<dxf><font><color rgb="FF9C0006"/></font><fill><patternFill><bgColor rgb="FFFFC7CE"/></patternFill></fill></dxf>
<dxf><fill><patternFill patternType="solid"><fgColor rgb="FF00FF00"/><bgColor rgb="FF0000FF"/></patternFill></fill></dxf>
<dxf><font><b/><color theme="4"/></font><fill><patternFill patternType="none"><bgColor rgb="FFFF0000"/></patternFill></fill></dxf>
<dxf><fill><gradientFill><stop position="0"><color rgb="FFFF0000"/></stop></gradientFill></fill></dxf>
<dxf><fill><patternFill><bgColor indexed="64"/></patternFill></fill></dxf>
<dxf><font><b val="0"/><i/><u/><strike val="1"/><sz val="14"/><name val="Arial"/></font></dxf>
<dxf><font><b val="1"/><i val="false"/><u val="none"/><strike val="0"/></font></dxf>
</dxfs></styleSheet>`,
    ) ?? undefined,
    PALETTE,
);

type Options = {
    date1904?: boolean;
    charge?: (cells: number, text: number) => void;
    chargeElements?: (count: number) => void;
    lost?: (code: CountedWarningCode) => void;
    dates?: number[][];
    inline?: (formula: string) => string;
};

// A sheet is named by its id here, so a key reads back with the names it was typed with.
const named = (name: string) => ({ id: name });

// The workbook a list's source names its sheet in, as the file writes the names; the rules are on Here.
const findSheet = sheetFinder([
    { id: 'sheet-0', name: 'Here' },
    { id: 'sheet-1', name: 'Other Sheet' },
    { id: 'sheet-2', name: 'Lists' },
]);

function keyAt(typed: string, row: number, column: number): string | undefined {
    const key = storedText(typed, row, column, named);
    return typeof key === 'string' ? key : undefined;
}

// A formula rule's key as it reads at its first range's top-left, where the reader made it.
function typedOf(rule: { ranges: readonly Rect[]; conditionValue?: readonly (string | number)[] }): string | false {
    const tree = parseStored(String(rule.conditionValue?.[0]));
    return 'reason' in tree ? false : printA1(tree, rule.ranges[0][0], rule.ranges[0][1], (id) => id);
}

function read(after: string, options: Options = {}) {
    const charged: { cells: number; text: number }[] = [];
    const inline = options.inline ?? ((formula: string) => formula);
    const rules = readRules(parseOoxml(sheetXml({ after })) ?? undefined, {
        id: 'sheet-0',
        dxfs: DXFS,
        palette: PALETTE,
        date1904: options.date1904 ?? false,
        charge: options.charge ?? ((cells, text) => charged.push({ cells, text })),
        chargeElements: options.chargeElements ?? (() => {}),
        lost: options.lost ?? (() => {}),
        findSheet,
        formula: inline,
        key: (text, row, column) => keyAt(`=${inline(text)}`, row, column),
        dates: new Set((options.dates ?? []).map(([r, c]) => cellKey(r, c))),
    });
    return { ...rules, charged };
}

// The rule over each cell the validations read cover, for a check cell by cell.
function readByCell(after: string, options: Options = {}) {
    const { validation, ...rest } = read(after, options);
    return { ...rest, rules: rulesByCell(validation) };
}

const cf = (sqref: string, ...rules: string[]) =>
    `<conditionalFormatting sqref="${sqref}">${rules.join('')}</conditionalFormatting>`;
const dv = (...validations: string[]) => `<dataValidations>${validations.join('')}</dataValidations>`;
const extension = (inner: string) =>
    `<extLst><ext uri="{78C0D931-6437-407d-A8EE-F0AAD7539E65}" xmlns:x14="${X14}" xmlns:xm="${XM}">${inner}</ext></extLst>`;

describe('a dxf', () => {
    test('names its fill in bgColor, or fgColor first where both are, and its font color from the theme', () => {
        expect(DXFS.slice(0, 5)).toEqual([
            { fc: '#9C0006', bg: '#FFC7CE' },
            { bg: '#00FF00' },
            { fc: '#4472C4', bl: 1 },
            {},
            {},
        ]);
    });

    // A rule's look turns a key on, never off, so one that turns bold off keeps its italic.
    test('turns bold, italic, underline and strike on only, and keeps no size or face', () => {
        expect(DXFS.slice(5)).toEqual([{ it: 1, un: 1, cl: 1 }, { bl: 1 }]);
    });

    test('is none without a styles part', () => {
        expect(readDxfs(undefined, PALETTE)).toEqual([]);
    });
});

describe('a conditional format', () => {
    // A priority Excel requires and a file left out sorted as no number, which leaves the order to the sort.
    // A corner past the grid is read, so a range that reaches past it is cut to it, where parseA1Range refuses it.
    test("a sqref's ranges come corners in order and cut to the grid, and a piece that is no range or starts past it goes", () => {
        const sqref = "A1:B3 C5 'Q1'!$A$1:B2 C5:A2 B2:A99999999 XFE1 notarange A:A A0 A1:";
        const { conditionalFormat } = read(
            cf(sqref, '<cfRule type="cellIs" dxfId="0" priority="1" operator="equal"><formula>1</formula></cfRule>'),
        );
        expect(ruleList(conditionalFormat)[0].ranges).toEqual([
            [0, 0, 2, 1],
            [4, 2, 4, 2],
            [0, 0, 1, 1],
            [1, 0, 4, 2],
            [1, 0, REFERENCE_ROW_COUNT - 1, 1],
        ]);
    });

    test('a sheet holds as many formats as it may, and past them the ones Excel ranks lowest are counted and left out', () => {
        const rule = (priority: number) =>
            `<cfRule type="cellIs" dxfId="0" priority="${priority}" operator="equal"><formula>${priority}</formula></cfRule>`;
        const formats = (count: number) => {
            const lost: CountedWarningCode[] = [];
            const rules = Array.from({ length: count }, (_, i) => rule(i + 1));
            const { conditionalFormat } = read(cf('A1', ...rules), { lost: (code) => lost.push(code) });
            return {
                lost,
                kept: ruleList(conditionalFormat).map((kept) => 'conditionValue' in kept && kept.conditionValue),
            };
        };
        const full = formats(MAX_CONDITIONAL_FORMATS);
        expect(full.lost).toEqual([]);
        expect(full.kept).toHaveLength(MAX_CONDITIONAL_FORMATS);
        const past = formats(MAX_CONDITIONAL_FORMATS + 1);
        expect(past.lost).toEqual(['conditional-formats-dropped']);
        expect(past.kept).toHaveLength(MAX_CONDITIONAL_FORMATS);
        expect(past.kept[0]).toEqual([String(MAX_CONDITIONAL_FORMATS)]);
    });

    test('a rule without a priority ranks as priority 0, before every rule that has one', () => {
        const { conditionalFormat } = read(
            cf(
                'A1',
                '<cfRule type="cellIs" dxfId="0" operator="equal"><formula>1</formula></cfRule>',
                '<cfRule type="cellIs" dxfId="0" priority="2" operator="equal"><formula>2</formula></cfRule>',
                '<cfRule type="cellIs" dxfId="0" priority="1" operator="equal"><formula>3</formula></cfRule>',
            ),
        );
        expect(ruleList(conditionalFormat).map((rule) => 'conditionValue' in rule && rule.conditionValue)).toEqual([
            ['2'],
            ['3'],
            ['1'],
        ]);
    });

    test('a literal comparison keeps its operands, a quoted percent as its number, with its dxf', () => {
        const { conditionalFormat } = read(
            cf(
                'B1:B5',
                '<cfRule type="cellIs" dxfId="0" priority="1" operator="greaterThan"><formula>10</formula></cfRule>',
                '<cfRule type="cellIs" dxfId="1" priority="2" operator="lessThanOrEqual"><formula>"5%"</formula></cfRule>',
                '<cfRule type="cellIs" dxfId="1" priority="3" operator="between"><formula>2</formula><formula>"say ""hi"""</formula></cfRule>',
            ),
        );
        const range: Rect[] = [[0, 1, 4, 1]];
        // Each rule takes the next id and order key, so the last is the one that wins a cell.
        expect(Object.entries(conditionalFormat ?? {}).map(([id, { order }]) => [id, order])).toEqual([
            ['sheet-0/format-1', 'a0'],
            ['sheet-0/format-2', 'a1'],
            ['sheet-0/format-3', 'a2'],
        ]);
        // The lowest priority number wins in Excel and the last rule in the engine, so they come highest first.
        expect(ruleList(conditionalFormat)).toEqual([
            {
                type: 'default',
                ranges: range,
                look: { bg: '#00FF00' },
                conditionName: 'between',
                conditionValue: ['2', 'say "hi"'],
            },
            {
                type: 'default',
                ranges: range,
                look: { bg: '#00FF00' },
                conditionName: 'lessThanOrEqual',
                conditionValue: ['0.05'],
            },
            {
                type: 'default',
                ranges: range,
                look: { fc: '#9C0006', bg: '#FFC7CE' },
                conditionName: 'greaterThan',
                conditionValue: ['10'],
            },
        ]);
    });

    test('a comparison with a reference is a formula anchored at the first range, a missing dxf no look', () => {
        const { conditionalFormat } = read(
            cf(
                'C3:C9 A1',
                '<cfRule type="cellIs" priority="1" operator="notEqual"><formula>$A$1</formula></cfRule>',
                '<cfRule type="cellIs" dxfId="9" priority="2" operator="notBetween"><formula>$A$1</formula><formula>5</formula></cfRule>',
            ),
        );
        expect(ruleList(conditionalFormat).map(typedOf)).toEqual(['=NOT(AND(C3>=$A$1,C3<=5))', '=C3<>$A$1']);
        expect(ruleList(conditionalFormat)[0]).toMatchObject({
            conditionName: 'formula',
            look: {},
            ranges: [
                [2, 2, 8, 2],
                [0, 0, 0, 0],
            ],
        });
    });

    test("a formula rule holds its stored key, made at the first range's top-left; one past a key's bound goes", () => {
        const lost: CountedWarningCode[] = [];
        const long = Array.from({ length: 2000 }, () => 'A1048576').join('+');
        const { conditionalFormat } = read(
            cf(
                'A1:A3 C5',
                '<cfRule type="expression" priority="1"><formula>$B1&gt;5</formula></cfRule>',
                `<cfRule type="expression" priority="2"><formula>${long}</formula></cfRule>`,
            ),
            { lost: (code) => lost.push(code) },
        );
        expect(ruleList(conditionalFormat).map((rule) => rule.type === 'default' && rule.conditionValue)).toEqual([
            ['=RC2>5'],
        ]);
        expect(lost).toEqual(['conditional-formats-dropped']);
    });

    test('an expression, and the text and date rules Excel stores a formula for, are formula rules', () => {
        const formula = (type: string, text: string, priority: number) =>
            `<cfRule type="${type}" dxfId="0" priority="${priority}"><formula>${text}</formula></cfRule>`;
        const { conditionalFormat } = read(
            cf(
                'B2:B4 D2:D4',
                formula('expression', 'SUM(B2:$C$3)&gt;2', 7),
                formula('containsText', 'NOT(ISERROR(SEARCH(LEFT($A$1),B2)))', 6),
                formula('notContainsText', 'ISERROR(SEARCH("x",B2))', 5),
                formula('beginsWith', 'LEFT(B2,1)="a"', 4),
                formula('timePeriod', 'FLOOR(B2,1)=TODAY()', 3),
                formula('containsBlanks', 'LEN(TRIM(B2))=0', 2),
                formula('containsErrors', 'ISERROR(B2)', 1),
            ),
        );
        expect(ruleList(conditionalFormat).map(typedOf)).toEqual([
            '=SUM(B2:$C$3)>2',
            '=NOT(ISERROR(SEARCH(LEFT($A$1),B2)))',
            '=ISERROR(SEARCH("x",B2))',
            '=LEFT(B2,1)="a"',
            '=FLOOR(B2,1)=TODAY()',
            '=LEN(TRIM(B2))=0',
            '=ISERROR(B2)',
        ]);
    });

    test("a text rule is the engine's own when its formula searches a literal", () => {
        const { conditionalFormat } = read(
            cf(
                'A1:A3',
                '<cfRule type="containsText" dxfId="0" priority="1" operator="containsText" text="ignored"><formula>NOT(ISERROR(SEARCH("a ""b""",A1)))</formula></cfRule>',
            ),
        );
        expect(ruleList(conditionalFormat)).toEqual([
            {
                type: 'default',
                ranges: [[0, 0, 2, 0]],
                look: { fc: '#9C0006', bg: '#FFC7CE' },
                conditionName: 'textContains',
                conditionValue: ['a "b"'],
            },
        ]);
    });

    test('top and bottom, average and duplicate rules', () => {
        const { conditionalFormat } = read(
            cf(
                'A1:A9',
                '<cfRule type="top10" dxfId="0" priority="1" rank="3"/>',
                '<cfRule type="top10" dxfId="0" priority="2" bottom="1" percent="true"/>',
                '<cfRule type="aboveAverage" dxfId="0" priority="3"/>',
                '<cfRule type="aboveAverage" dxfId="0" priority="4" aboveAverage="0"/>',
                '<cfRule type="duplicateValues" dxfId="0" priority="5"/>',
                '<cfRule type="uniqueValues" dxfId="0" priority="6"/>',
            ),
        );
        expect(
            ruleList(conditionalFormat).map(
                (rule) => rule.type === 'default' && [rule.conditionName, rule.conditionValue],
            ),
        ).toEqual([
            ['duplicateValue', ['1']],
            ['duplicateValue', ['0']],
            ['belowAverage', []],
            ['aboveAverage', []],
            ['last10_percent', ['10']],
            ['top10', ['3']],
        ]);
    });

    test('a color scale keeps its stops lowest first, each where the file places it; a data bar is one solid color', () => {
        const scale = (priority: number, ...cfvos: string[]) =>
            `<cfRule type="colorScale" priority="${priority}"><colorScale>${cfvos.join('')}${[
                'FFF8696B',
                'FF63BE7B',
                'FF4472C4',
            ]
                .slice(0, cfvos.length)
                .map((rgb) => `<color rgb="${rgb}"/>`)
                .join('')}</colorScale></cfRule>`;
        const { conditionalFormat } = read(
            cf(
                'C1:C3',
                '<cfRule type="colorScale" priority="1"><colorScale><cfvo type="min"/><cfvo type="percentile" val="50"/><cfvo type="max"/><color rgb="FFF8696B"/><color theme="0" tint="-0.5"/><color theme="4"/></colorScale></cfRule>',
                '<cfRule type="dataBar" priority="2"><dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="FF638EC6"/></dataBar></cfRule>',
                scale(3, '<cfvo type="num" val="-2.5"/>', '<cfvo type="percent" val="40"/>', '<cfvo type="max"/>'),
                scale(4, '<cfvo type="percentile" val="10"/>', '<cfvo type="num" val="1E3"/>'),
            ),
        );
        const ranges: Rect[] = [[0, 2, 2, 2]];
        expect(ruleList(conditionalFormat)).toEqual([
            {
                type: 'colorGradation',
                ranges,
                stops: [
                    { color: '#F8696B', at: { percentile: 10 } },
                    { color: '#63BE7B', at: { number: 1000 } },
                ],
            },
            {
                type: 'colorGradation',
                ranges,
                stops: [
                    { color: '#F8696B', at: { number: -2.5 } },
                    { color: '#63BE7B', at: { percent: 40 } },
                    { color: '#4472C4', at: 'max' },
                ],
            },
            { type: 'dataBar', ranges, color: '#638EC6' },
            {
                type: 'colorGradation',
                ranges,
                stops: [
                    { color: '#F8696B', at: 'min' },
                    { color: '#808080', at: { percentile: 50 } },
                    { color: '#4472C4', at: 'max' },
                ],
            },
        ]);
    });

    // A scale from its lowest value to `cfvo`, in the 2007 schema.
    const scaleTo = (priority: number, cfvo: string) =>
        `<cfRule type="colorScale" priority="${priority}"><colorScale><cfvo type="min"/>${cfvo}<color rgb="FFF8696B"/><color rgb="FF63BE7B"/></colorScale></cfRule>`;
    const highStops = ({ conditionalFormat }: ReturnType<typeof read>) =>
        ruleList(conditionalFormat).map((rule) => rule.type === 'colorGradation' && rule.stops[1].at);

    test("a scale's stop at a cell, a name or a formula is read at A1, every reference absolute", () => {
        const rules = read(
            cf(
                'C5:C9',
                scaleTo(5, '<cfvo type="num" val="Red"/>'),
                scaleTo(4, '<cfvo type="num" val="$B$1"/>'),
                scaleTo(3, '<cfvo type="formula" val="MAX(A:A)"/>'),
                scaleTo(2, '<cfvo type="percent" val="B2"/>'),
                scaleTo(1, '<cfvo type="percentile" val="Lists!$A$1*10"/>'),
            ),
            { inline: (formula) => formula.replace('Red', 'Param!$B$34') },
        );
        expect(highStops(rules)).toEqual([
            { number: '=[Param]!R34C2' },
            { number: '=R1C2' },
            { number: '=MAX(C1:C1)' },
            { percent: '=R2C2' },
            { percentile: '=[Lists]!R1C1*10' },
        ]);
    });

    test("a scale's stop at a percent off the scale, a number past any float or a text that is no formula is counted and left out", () => {
        const lost: CountedWarningCode[] = [];
        const rules = read(
            cf(
                'A1:A3',
                scaleTo(1, '<cfvo type="num" val="A1+"/>'),
                scaleTo(2, '<cfvo type="autoMax"/>'),
                scaleTo(3, '<cfvo type="percent" val="120"/>'),
                scaleTo(4, '<cfvo type="percentile"/>'),
                scaleTo(5, '<cfvo type="num" val="1E999"/>'),
                scaleTo(6, '<cfvo type="max"/>'),
            ),
            { lost: (code) => lost.push(code) },
        );
        expect(highStops(rules)).toEqual(['max']);
        expect(lost).toEqual(Array(5).fill('conditional-formats-dropped'));
    });

    test("Excel 2010's color scale, which holds a stop on another sheet, is read by its own names", () => {
        const lost: CountedWarningCode[] = [];
        const { conditionalFormat, charged } = read(
            extension(
                '<x14:conditionalFormattings><x14:conditionalFormatting><x14:cfRule type="colorScale" priority="1" id="{1}"><x14:colorScale><x14:cfvo type="num"><xm:f>Param!$B$34</xm:f></x14:cfvo><x14:cfvo type="percentile"><xm:f>50</xm:f></x14:cfvo><x14:cfvo type="max"/><x14:color rgb="FFF8696B"/><x14:color theme="0" tint="-0.5"/><x14:color rgb="FF63BE7B"/></x14:colorScale></x14:cfRule><xm:sqref>B2:C9</xm:sqref></x14:conditionalFormatting></x14:conditionalFormattings>',
            ),
            { lost: (code) => lost.push(code) },
        );
        expect(ruleList(conditionalFormat)).toEqual([
            {
                type: 'colorGradation',
                ranges: [[1, 1, 8, 2]],
                stops: [
                    { color: '#F8696B', at: { number: '=[Param]!R34C2' } },
                    { color: '#808080', at: { percentile: 50 } },
                    { color: '#63BE7B', at: 'max' },
                ],
            },
        ]);
        expect(lost).toEqual([]);
        // Its range, then the text of its stops.
        expect(charged).toEqual([
            { cells: 1, text: 0 },
            { cells: 0, text: 'Param!$B$34'.length + '50'.length },
        ]);
    });

    describe("a data bar Excel 2010 writes twice, the 2007 one naming the 2010 one's id", () => {
        const bar = (id: string, color = 'theme="4"') =>
            `<cfRule type="dataBar" priority="1"><dataBar><cfvo type="min"/><cfvo type="max"/><color ${color}/></dataBar>${extension(`<x14:id>${id}</x14:id>`)}</cfRule>`;
        const looks = (attributes: string) =>
            `<x14:cfRule ${attributes}><x14:dataBar gradient="0"><x14:cfvo type="autoMin"/><x14:cfvo type="autoMax"/></x14:dataBar></x14:cfRule>`;
        const readBoth = (rule: string, ...rules2010: string[]) => {
            const lost: CountedWarningCode[] = [];
            const { conditionalFormat } = read(
                cf('E4', rule) +
                    extension(
                        `<x14:conditionalFormattings><x14:conditionalFormatting>${rules2010.join('')}<xm:sqref>E4</xm:sqref></x14:conditionalFormatting></x14:conditionalFormattings>`,
                    ),
                { lost: (code) => lost.push(code) },
            );
            return { kept: ruleList(conditionalFormat), lost };
        };

        test('is one data bar, and nothing is lost', () => {
            expect(readBoth(bar('{A}'), looks('type="dataBar" id="{A}"'))).toEqual({
                kept: [{ type: 'dataBar', ranges: [[3, 4, 3, 4]], color: '#4472C4' }],
                lost: [],
            });
        });

        test.each([
            ['the 2007 bar has no color to read', bar('{A}', 'auto="1"'), [looks('type="dataBar" id="{A}"')]],
            ['the 2010 bar has an id no 2007 bar names', bar('{A}'), [looks('type="dataBar" id="{B}"')]],
            ['the 2010 bar has no id and the 2007 bar names an empty one', bar(''), [looks('type="dataBar"')]],
            [
                'a 2007 rule of another type names the id',
                `<cfRule type="duplicateValues" priority="1">${extension('<x14:id>{A}</x14:id>')}</cfRule>`,
                [looks('type="dataBar" id="{A}"')],
            ],
            ['a 2010 rule of another type has the id', bar('{A}'), [looks('type="iconSet" id="{A}"')]],
            ['a second 2010 bar has the id', bar('{A}'), Array(2).fill(looks('type="dataBar" id="{A}"'))],
        ])('counts one loss when %s', (_, rule, rules2010) => {
            expect(readBoth(rule, ...rules2010).lost).toEqual(['conditional-formats-dropped']);
        });
    });

    test('a highlight that stops the rules after it keeps its stop', () => {
        const { conditionalFormat } = read(
            cf(
                'A1:A3',
                '<cfRule type="cellIs" dxfId="0" priority="1" stopIfTrue="1" operator="equal"><formula>1</formula></cfRule>',
                '<cfRule type="expression" dxfId="1" priority="2" stopIfTrue="true"><formula>A1&gt;2</formula></cfRule>',
                '<cfRule type="cellIs" dxfId="1" priority="3" stopIfTrue="0" operator="equal"><formula>3</formula></cfRule>',
            ),
        );
        expect(ruleList(conditionalFormat).map((rule) => rule.type === 'default' && rule.stop)).toEqual([
            undefined,
            1,
            1,
        ]);
    });

    test('what the engine has no rule for is dropped, the rest of the block kept', () => {
        const { conditionalFormat } = read(
            cf(
                'A1:A3',
                '<cfRule type="iconSet" priority="1"><iconSet iconSet="3Arrows"><cfvo type="percent" val="0"/><cfvo type="percent" val="33"/><cfvo type="percent" val="67"/></iconSet></cfRule>',
                '<cfRule type="colorScale" priority="2"><colorScale><cfvo type="min"/><cfvo type="max"/><color indexed="2"/><color rgb="FF000000"/></colorScale></cfRule>',
                '<cfRule type="dataBar" priority="3"><dataBar><cfvo type="min"/><cfvo type="max"/><color auto="1"/></dataBar></cfRule>',
                '<cfRule type="cellIs" priority="4" operator="constructor"><formula>1</formula></cfRule>',
                '<cfRule type="expression" priority="5"/>',
                '<cfRule type="cellIs" dxfId="0" priority="6" operator="equal"><formula>1</formula></cfRule>',
            ) +
                cf(
                    'nowhere',
                    '<cfRule type="cellIs" dxfId="0" priority="7" operator="equal"><formula>1</formula></cfRule>',
                ),
        );
        expect(ruleList(conditionalFormat)).toEqual([
            {
                type: 'default',
                ranges: [[0, 0, 2, 0]],
                look: { fc: '#9C0006', bg: '#FFC7CE' },
                conditionName: 'equal',
                conditionValue: ['1'],
            },
        ]);
    });

    test('each rule left out is counted, one the engine has none for or one over no range', () => {
        const lost: CountedWarningCode[] = [];
        read(
            cf(
                'A1:A3',
                '<cfRule type="iconSet" priority="1"><iconSet iconSet="3Arrows"/></cfRule>',
                '<cfRule type="cellIs" dxfId="0" priority="2" operator="equal"><formula>1</formula></cfRule>',
            ) +
                cf(
                    'nowhere',
                    '<cfRule type="cellIs" dxfId="0" priority="3" operator="equal"><formula>1</formula></cfRule>',
                    '<cfRule type="expression" dxfId="0" priority="4"><formula>A1</formula></cfRule>',
                ),
            { lost: (code) => lost.push(code) },
        );
        expect(lost).toEqual(Array(3).fill('conditional-formats-dropped'));
    });

    test('a range is cut to the grid, and one starting past it dropped', () => {
        const { conditionalFormat } = read(
            cf(
                `B2:A99999999 XFE1 ${'A'.repeat(300)}1 C1:${'Z'.repeat(300)}2`,
                '<cfRule type="expression" priority="1"><formula>1</formula></cfRule>',
            ),
        );
        expect(ruleList(conditionalFormat)[0].ranges).toEqual([
            [1, 0, 1048575, 1],
            [0, 2, 1, 16383],
        ]);
    });

    test("Excel 2010's rules hold their formulas and look themselves, ordered among the others by priority", () => {
        const { conditionalFormat } = read(
            cf(
                'A1:A5',
                '<cfRule type="cellIs" dxfId="0" priority="1" operator="lessThan"><formula>0</formula></cfRule>',
            ) +
                extension(
                    `<x14:conditionalFormattings><x14:conditionalFormatting><x14:cfRule type="cellIs" priority="2" operator="greaterThan" id="{1}"><xm:f>3</xm:f><x14:dxf><font><color rgb="FF9C0006"/></font><fill><patternFill patternType="solid"><fgColor rgb="FFFFC7CE"/></patternFill></fill></x14:dxf></x14:cfRule><x14:cfRule type="expression" priority="3" id="{2}"><xm:f>Other!$A$1&gt;G3</xm:f><x14:dxf/></x14:cfRule><x14:cfRule type="dataBar" id="{3}"><x14:dataBar><x14:cfvo type="autoMin"/><x14:cfvo type="autoMax"/></x14:dataBar></x14:cfRule><xm:sqref>G3:G4</xm:sqref></x14:conditionalFormatting></x14:conditionalFormattings>`,
                ),
        );
        const ranges: Rect[] = [[2, 6, 3, 6]];
        expect(ruleList(conditionalFormat)).toEqual([
            {
                type: 'default',
                ranges,
                look: {},
                conditionName: 'formula',
                conditionValue: ['=[Other]!R1C1>RC'],
            },
            {
                type: 'default',
                ranges,
                look: { fc: '#9C0006', bg: '#FFC7CE' },
                conditionName: 'greaterThan',
                conditionValue: ['3'],
            },
            {
                type: 'default',
                ranges: [[0, 0, 4, 0]],
                look: { fc: '#9C0006', bg: '#FFC7CE' },
                conditionName: 'lessThan',
                conditionValue: ['0'],
            },
        ]);
    });

    test('each range is charged once for each rule before it is built, and each rule its formulas, kept or not', () => {
        const { charged } = read(
            cf(
                'A1:A5 C1 nowhere E1:F2',
                '<cfRule type="expression" priority="1"><formula>A1&gt;1</formula></cfRule>',
                '<cfRule type="iconSet" priority="2"><iconSet/></cfRule>',
            ),
        );
        expect(charged).toEqual([
            { cells: 2, text: 0 },
            { cells: 2, text: 0 },
            { cells: 2, text: 0 },
            { cells: 0, text: 4 },
            { cells: 0, text: 0 },
        ]);
        const refusal = new Error('over budget');
        expect(() =>
            read(cf('A1:A2', '<cfRule type="expression" priority="1"><formula>1</formula></cfRule>'), {
                charge: () => {
                    throw refusal;
                },
            }),
        ).toThrow(refusal);
    });

    // A sqref of millions of references, parsed whatever they emit, held the reader for 10 to 16 s.
    test('each reference of a sqref is charged before it is parsed, and a block without rules reads none of its', () => {
        let references = 0;
        const chargeElements = (count: number) => {
            references += count;
        };
        read(cf('A1:A5 nowhere C1', '<cfRule type="expression" priority="1"><formula>1</formula></cfRule>'), {
            chargeElements,
        });
        expect(references).toBe(3);
        references = 0;
        const list = (sqref: string) =>
            dv(`<dataValidation type="list" sqref="${sqref}"><formula1>"a"</formula1></dataValidation>`);
        read(`${cf('A1 B1 C1')}${list('XFD1048576 A1')}`, { chargeElements });
        expect(references).toBe(2);
        const refusal = new Error('over budget');
        expect(() =>
            read(list('A1'), {
                chargeElements: () => {
                    throw refusal;
                },
            }),
        ).toThrow(refusal);
    });

    // A 1904 workbook's date cell holds its serial from 1904, which the reader moves to the 1900 system: a comparison
    // with a date moves with it, one with a number doesn't.
    test("a 1904 workbook's comparison over dates counts from 1904", () => {
        const rule = (sqref: string) =>
            cf(
                sqref,
                '<cfRule type="cellIs" dxfId="0" priority="1" operator="between"><formula>43000</formula><formula>"x"</formula></cfRule>',
            );
        const { conditionalFormat } = read(`${rule('A1:A3')}${rule('B1')}`, { date1904: true, dates: [[0, 0]] });
        expect(
            ruleList(conditionalFormat).map((format) => 'conditionValue' in format && format.conditionValue),
        ).toEqual([
            ['44462', 'x'],
            ['43000', 'x'],
        ]);
    });
});

describe('a data validation', () => {
    const list = (sqref: string, formula: string, attributes = '') =>
        `<dataValidation type="list" allowBlank="1" sqref="${sqref}"${attributes}><formula1>${formula}</formula1></dataValidation>`;

    const options = (...texts: string[]): DataValidationRule => ({
        type: 'list',
        options: texts.map((text) => ({ text })),
    });
    const source = (sheet: string, rect: Rect): DataValidationRule => ({ type: 'list', source: { sheet, rect } });

    test('a literal list is a list of its options on every cell of its ranges', () => {
        const { rules } = readByCell(dv(list('B2:B3 D1', '"Red,Green,Blue"')));
        const expected = options('Red', 'Green', 'Blue');
        expect(rules).toEqual({ '1_1': expected, '2_1': expected, '0_3': expected });
    });

    test('a literal splits on its commas, each option as written, the empty and repeated ones left out', () => {
        const { rules } = readByCell(dv(list('A1', '"Red, Blue,,Red, Blue ,"')));
        expect(rules).toEqual({ '0_0': options('Red', ' Blue', ' Blue ') });
    });

    // A source names its sheet by id, its own when the file names none, so a rename or a paste keeps its cells.
    test('a list over a range reads it by sheet; a defined name, an empty list or a custom rule is dropped', () => {
        const { rules } = readByCell(
            dv(
                list('A1', "'Other Sheet'!$B$1:$B$5"),
                list('A2', '=$C$1:$C$3'),
                list('A9', 'lists!A:A'),
                list('A10', '$E$4:$D$2'),
                list('A3', 'MyNamedRange'),
                // A name shaped like a cell past Excel's last column.
                list('A8', 'UkRegion2'),
                list('A4', '""'),
                '<dataValidation type="custom" sqref="A5"><formula1>A5&gt;0</formula1></dataValidation>',
                '<dataValidation sqref="A6"/>',
                '<dataValidation type="constructor" sqref="A7"><formula1>1</formula1></dataValidation>',
            ),
        );
        expect(rules).toEqual({
            '0_0': source('sheet-1', [0, 1, 4, 1]),
            '1_0': source('sheet-0', [0, 2, 2, 2]),
            '8_0': source('sheet-2', [0, 0, REFERENCE_ROW_COUNT - 1, 0]),
            '9_0': source('sheet-0', [1, 3, 3, 4]),
        });
    });

    test("a list over a sheet the workbook doesn't have keeps its rule, its source none", () => {
        const { rules } = readByCell(dv(list('A1', "'Gone'!$A$1:$A$3", ' showInputMessage="1" prompt="Pick"')));
        expect(rules).toEqual({ '0_0': { type: 'list', source: null, help: 'Pick' } });
    });

    // The reader hands each sheet its names' inliner; a name left as written is still no list.
    test('a list or a bound from a defined name reads what the name refers to, as a formula rule does', () => {
        const names: Record<string, string> = { Colours: 'Lists!$A$1:$A$3', Most: '10' };
        const { rules, conditionalFormat } = readByCell(
            `${cf('A1', '<cfRule type="expression" dxfId="0" priority="1"><formula>A1&gt;Most</formula></cfRule>')}${dv(
                list('A1', 'Colours'),
                list('A2', 'Unknown'),
                '<dataValidation type="whole" operator="lessThan" sqref="A3"><formula1>Most</formula1></dataValidation>',
            )}`,
            { inline: (formula) => formula.replace(/[A-Z][a-z]+$/, (name) => names[name] ?? name) },
        );
        expect(rules).toEqual({
            '0_0': source('sheet-2', [0, 0, 2, 0]),
            '2_0': { type: 'number', kind: 'whole', condition: 'lessThan', values: [10] },
        });
        expect(ruleList(conditionalFormat).map(typedOf)).toEqual(['=A1>10']);
    });

    test('each validation the engine has no rule for is counted; one that allows any value holds no rule', () => {
        const lost: CountedWarningCode[] = [];
        read(
            dv(
                list('A1', '=$C$1:$C$3'),
                list('A2', 'MyNamedRange'),
                '<dataValidation type="custom" sqref="A3"><formula1>A3&gt;0</formula1></dataValidation>',
                '<dataValidation type="whole" operator="greaterThan" sqref="A4"><formula1>$B$1</formula1></dataValidation>',
                '<dataValidation sqref="A5" showInputMessage="1" prompt="Any"/>',
            ),
            { lost: (code) => lost.push(code) },
        );
        expect(lost).toEqual(Array(3).fill('validations-dropped'));
    });

    test("numbers, lengths and dates keep Excel's comparison, a date as its day's serial", () => {
        const { rules } = readByCell(
            dv(
                '<dataValidation type="whole" sqref="A1"><formula1>1</formula1><formula2>10.7</formula2></dataValidation>',
                '<dataValidation type="decimal" operator="greaterThan" sqref="A2"><formula1>2.5</formula1></dataValidation>',
                '<dataValidation type="textLength" operator="lessThanOrEqual" sqref="A3"><formula1>5</formula1></dataValidation>',
                '<dataValidation type="date" operator="between" sqref="A4"><formula1>45292</formula1><formula2>45657</formula2></dataValidation>',
                '<dataValidation type="date" operator="greaterThan" sqref="A5"><formula1>45458.75</formula1></dataValidation>',
                '<dataValidation type="whole" operator="greaterThan" sqref="A6"><formula1>$B$1</formula1></dataValidation>',
                '<dataValidation type="whole" sqref="A7"><formula1>1</formula1></dataValidation>',
                '<dataValidation type="whole" operator="sideways" sqref="A8"><formula1>1</formula1></dataValidation>',
                '<dataValidation type="decimal" sqref="A9"><formula1>1E-7</formula1><formula2>-.5</formula2></dataValidation>',
                '<dataValidation type="whole" operator="notEqual" sqref="A10"><formula1>1E+3</formula1></dataValidation>',
            ),
        );
        expect(rules).toEqual({
            '0_0': { type: 'number', kind: 'whole', condition: 'between', values: [1, 10] },
            // Excel's decimal takes any number, as a number rule without a kind does.
            '1_0': { type: 'number', condition: 'greaterThan', values: [2.5] },
            '2_0': { type: 'length', condition: 'lessThanOrEqual', values: [5] },
            '3_0': { type: 'date', condition: 'between', values: [45292, 45657] },
            '4_0': { type: 'date', condition: 'greaterThan', values: [45458] },
            '8_0': { type: 'number', condition: 'between', values: [1e-7, -0.5] },
            '9_0': { type: 'number', kind: 'whole', condition: 'notEqual', values: [1000] },
        });
    });

    test.each([
        ['whole', '100-B2'],
        ['decimal', '5%'],
        ['textLength', '5+LEN(B1)'],
        ['date', '45292+D1'],
        ['date', '45292-1'],
    ])('a %s limit the file calculates, such as %s, loses its rule and is counted', (type, formula) => {
        const bounds = (first: string, second: string) =>
            `<dataValidation type="${type}" sqref="A1"><formula1>${first}</formula1><formula2>${second}</formula2></dataValidation>`;
        const lost: CountedWarningCode[] = [];
        const { rules } = readByCell(dv(bounds(formula, '50000'), bounds('1', formula)), {
            lost: (code) => lost.push(code),
        });
        expect(rules).toEqual({});
        expect(lost).toEqual(['validations-dropped', 'validations-dropped']);
    });

    // Excel holds none of these, but a file can, and a book that holds one would not open.
    test.each([
        [
            'a date before 1900',
            '<dataValidation type="date" operator="greaterThan" sqref="A1"><formula1>-5</formula1></dataValidation>',
        ],
        [
            'a negative length',
            '<dataValidation type="textLength" operator="lessThan" sqref="A1"><formula1>-1</formula1></dataValidation>',
        ],
        [
            'a list of too many options',
            list('A1', `"${Array.from({ length: MAX_LIST_OPTIONS + 1 }, (_, i) => i).join(',')}"`),
        ],
        [
            'a prompt past the help a rule holds',
            list('A1', '"a"', ` showInputMessage="1" prompt="${'p'.repeat(MAX_HELP_TEXT + 1)}"`),
        ],
    ])('%s loses its rule and is counted', (_, validation) => {
        const lost: CountedWarningCode[] = [];
        expect(readByCell(dv(validation), { lost: (code) => lost.push(code) }).rules).toEqual({});
        expect(lost).toEqual(['validations-dropped']);
    });

    test("a 1904 workbook's date serial counts from 1904", () => {
        const { rules } = readByCell(
            dv(
                '<dataValidation type="date" operator="lessThan" sqref="A1"><formula1>43830</formula1></dataValidation>',
            ),
            { date1904: true },
        );
        expect(rules?.['0_0']).toEqual({ type: 'date', condition: 'lessThan', values: [45292] });
    });

    test('a prompt is help when it shows, and an error rejects the value unless it only warns', () => {
        const { rules } = readByCell(
            dv(
                list('A1', '"Yes,No"', ' showInputMessage="1" promptTitle="Pick" prompt="Choose Yes or No"'),
                list('A2', '"Yes,No"', ' showErrorMessage="true" error="Invalid"'),
                list('A3', '"Yes,No"', ' showErrorMessage="1" errorStyle="warning"'),
                list('A4', '"Yes,No"', ' showInputMessage="1"'),
                list('A5', '"Yes,No"', ' prompt="Hidden"'),
            ),
        );
        const yesNo = options('Yes', 'No');
        expect(rules).toEqual({
            '0_0': { ...yesNo, help: 'Choose Yes or No' },
            '1_0': { ...yesNo, reject: 1 },
            '2_0': yesNo,
            '3_0': yesNo,
            '4_0': yesNo,
        });
    });

    test('reads a whole column or row whole, one range each, and the last of two rules on a cell wins', () => {
        const { validation } = read(
            dv(list('C1:C1048576', '"Yes,No"'), list('A1:XFD1', '"x"'), list('C2 B5:A4', '"Later"')),
        );
        expect(Object.values(validation ?? {}).map(({ ranges }) => ranges)).toEqual([
            [[0, 2, 1048575, 2]],
            [[0, 0, 0, 16383]],
            [
                [1, 2, 1, 2],
                [3, 0, 4, 1],
            ],
        ]);
        const last = (r: number, c: number) =>
            Object.entries(validation ?? {})
                .filter(([, { ranges }]) =>
                    ranges.some(([top, left, bottom, right]) => r >= top && r <= bottom && c >= left && c <= right),
                )
                .map(([id]) => id)
                .at(-1);
        expect(last(1, 2)).toBe('sheet-0/validation-3');
        expect(last(5000, 2)).toBe('sheet-0/validation-1');
        expect(last(0, 2)).toBe('sheet-0/validation-2');
    });

    test("Excel 2010's lists name their source and ranges in its own elements", () => {
        const { rules } = readByCell(
            dv(list('A1', '"a,b"')) +
                extension(
                    `<x14:dataValidations count="2"><x14:dataValidation type="list" allowBlank="1" showInputMessage="1" prompt="From lists"><x14:formula1><xm:f>lists!$A$2:$A$22</xm:f></x14:formula1><xm:sqref>E2:E3 A1</xm:sqref></x14:dataValidation><x14:dataValidation type="whole"><x14:formula1><xm:f>1</xm:f></x14:formula1><x14:formula2><xm:f>9</xm:f></x14:formula2><xm:sqref>F1</xm:sqref></x14:dataValidation></x14:dataValidations>`,
                ),
        );
        const fromLists = { ...source('sheet-2', [1, 0, 21, 0]), help: 'From lists' };
        expect(rules).toEqual({
            '0_0': fromLists,
            '1_4': fromLists,
            '2_4': fromLists,
            '0_5': { type: 'number', kind: 'whole', condition: 'between', values: [1, 9] },
        });
    });

    test('each range is charged one cell and the rule its options and help, before the rule is built', () => {
        const { charged } = read(
            dv(
                list('A1:B2 Z9000 C1', '"Yes,No"', ' showInputMessage="1" prompt="Pick"'),
                '<dataValidation type="custom" sqref="A1:XFD1048576"><formula1>1</formula1></dataValidation>',
                '<dataValidation type="decimal" sqref="D1"><formula1>1</formula1><formula2>10.5</formula2></dataValidation>',
            ),
        );
        expect(charged).toEqual([
            { cells: 0, text: 9 },
            { cells: 1, text: 0 },
            { cells: 1, text: 0 },
            { cells: 1, text: 0 },
            { cells: 0, text: 5 },
            { cells: 1, text: 0 },
        ]);
        const refusal = new Error('over budget');
        expect(() =>
            read(dv(list('A1:XFD1048576', '"x"')), {
                charge: (cells) => {
                    if (cells > 0) throw refusal;
                },
            }),
        ).toThrow(refusal);
    });

    // A crafted file can repeat one reference by the thousand. The rule keeps each cell once.
    test('a sqref that repeats or stacks its ranges reads as the fewest ranges that cover them', () => {
        const { validation } = read(dv(list(`${'B2 '.repeat(5000)}B3 B4:B6 C2:C6`, '"x"')));
        expect(Object.values(validation ?? {}).map(({ ranges }) => ranges)).toEqual([[[1, 1, 5, 2]]]);
    });

    test('a validation over more separate ranges than a rule may hold is counted and left out', () => {
        const lost: CountedWarningCode[] = [];
        const apart = Array.from({ length: MAX_RULE_RANGES + 1 }, (_, i) => `A${2 * i + 1}`).join(' ');
        const { validation } = read(dv(list(apart, '"x"'), list('C1', '"y"')), {
            lost: (code) => lost.push(code),
        });
        expect(lost).toEqual(['validations-dropped']);
        expect(Object.values(validation ?? {}).map(({ rule }) => rule)).toEqual([options('y')]);
    });

    test('the validations past the rules a sheet may hold are counted and left out', () => {
        const lost: CountedWarningCode[] = [];
        const rules = Array.from({ length: MAX_VALIDATIONS + 2 }, (_, i) => list(`A${i + 1}`, '"x"'));
        const { validation } = read(dv(...rules), { lost: (code) => lost.push(code) });
        expect(lost).toEqual(['validations-dropped', 'validations-dropped']);
        expect(Object.keys(validation ?? {})).toHaveLength(MAX_VALIDATIONS);
    });
});

test('a formula rule past the bound of a stored formula is dropped and counted', () => {
    const lost: string[] = [];
    const long = `${'A1+'.repeat(2730)}A1`;
    const { conditionalFormat } = read(
        cf(
            'A1',
            `<cfRule type="expression" priority="1"><formula>${long}</formula></cfRule>`,
            `<cfRule type="expression" priority="2"><formula>${long.slice(3)}</formula></cfRule>`,
        ),
        { lost: (code) => lost.push(code) },
    );
    expect(Object.keys(conditionalFormat ?? {})).toHaveLength(1);
    expect(lost).toEqual(['conditional-formats-dropped']);
});

test('a sheet without rules has none', () => {
    expect(read('')).toEqual({ charged: [] });
    expect(
        readRules(undefined, {
            id: 'sheet-0',
            dxfs: [],
            palette: [],
            date1904: false,
            charge: () => {},
            chargeElements: () => {},
            lost: () => {},
            findSheet,
            formula: (formula) => formula,
            key: () => undefined,
            dates: new Set(),
        }),
    ).toEqual({});
});
