import { describe, expect, test } from 'bun:test';
import type { ConditionalFormatRecord, ValidationRecord } from '@workspace/lib/sheets/ops';
import { countCalls } from '@workspace/lib/test/count-calls';
import type { ListedSheet } from '@workspace/lib/test/sheet-runs';
import { escapeXml } from '@workspace/lib/xml';
import type { TransformWarning } from '../../../../lib/document/transform/protocol';
import { readOds } from '../../../../lib/import/sheets/ods/from-ods';
import { importedBook } from '../../../fixtures/imported-sheets';
import { countOdfWork } from '../../../fixtures/odf-work';
import type { OdsParts } from '../../../fixtures/ods';
import { buildOds, cell, cellStyle, float, readParts, row, table } from '../../../fixtures/ods';

const RED = cellStyle('Red_20_Cell', '<style:text-properties fo:color="#ff0000"/>', 'style:display-name="Red Cell"');
const BOLD = cellStyle('Bold', '<style:text-properties fo:font-weight="bold"/>');

const condition = (value: string, style = 'Red Cell', base = 'Sheet.A1') =>
    `<calcext:condition calcext:apply-style-name="${style}" calcext:value="${escapeXml(value)}" calcext:base-cell-address="${base}"/>`;
const format = (ranges: string, ...rules: string[]) =>
    `<calcext:conditional-format calcext:target-range-address="${ranges}">${rules.join('')}</calcext:conditional-format>`;
const formats = (...list: string[]) => `<calcext:conditional-formats>${list.join('')}</calcext:conditional-formats>`;
const map = (value: string, style = 'Red_20_Cell') =>
    `<style:map style:condition="${escapeXml(value)}" style:apply-style-name="${style}" style:base-cell-address="Sheet.A1"/>`;
const validation = (name: string, value: string, inside = '') =>
    `<table:content-validation table:name="${name}" table:condition="${escapeXml(value)}" table:base-cell-address="Sheet.A1">${inside}</table:content-validation>`;
const validations = (...list: string[]) => `<table:content-validations>${list.join('')}</table:content-validations>`;
const under = (name: string, more = '') => cell(`table:content-validation-name="${name}" ${more}`);
const styled = (name: string, more = '') => cell(`table:style-name="${name}" ${more}`);

// The rules of the first sheet in their order, the last of which wins.
const inOrder = <R extends { order: string }>(rules: Record<string, R> | undefined) =>
    Object.values(rules ?? {})
        .toSorted((a, b) => (a.order < b.order ? -1 : 1))
        .map(({ order: _, ...rule }) => rule);
const formatsOf = ({ records }: ListedSheet) => inOrder<ConditionalFormatRecord>(records.conditionalFormat);
const validationsOf = ({ records }: ListedSheet) => inOrder<ValidationRecord>(records.validation);

function read(parts: OdsParts) {
    const { sheets, warnings } = readParts({ common: RED + BOLD, ...parts });
    return { formats: formatsOf(sheets[0]), validations: validationsOf(sheets[0]), warnings };
}

const listed = (...rules: string[]) => read({ body: table(row(float(1)) + formats(...rules)) });
const DROPPED: TransformWarning[] = [{ code: 'conditional-formats-dropped', count: 1 }];

describe('a listed format', () => {
    test.each<[string, string, unknown[]]>([
        ['>7', 'greaterThan', ['7']],
        ['<=7', 'lessThanOrEqual', ['7']],
        ['!=5', 'notEqual', ['5']],
        ['="a"', 'equal', ['a']],
        // As LibreOffice writes the text a "b", and as the grammar does.
        ['="a "b""', 'equal', ['a "b"']],
        ['="a ""b"""', 'equal', ['a "b"']],
        ['between(1,9)', 'between', ['1', '9']],
        ['not-between(1,9)', 'notBetween', ['1', '9']],
        ['contains-text("a,b")', 'textContains', ['a,b']],
        ['not-contains-text("a")', 'formula', ['=ISERROR(SEARCH("a",RC))']],
        ['begins-with("a")', 'formula', ['=LEFT(RC,LEN("a"))="a"']],
        ['ends-with("a")', 'formula', ['=RIGHT(RC,LEN("a"))="a"']],
        ['duplicate', 'duplicateValue', ['0']],
        ['unique', 'duplicateValue', ['1']],
        ['top-elements(3)', 'top10', ['3']],
        ['bottom-percent(20)', 'last10_percent', ['20']],
        ['above-average', 'aboveAverage', []],
        ['below-equal-average', 'belowAverage', []],
        ['is-error', 'formula', ['=ISERROR(RC)']],
        ['is-no-error', 'formula', ['=NOT(ISERROR(RC))']],
        ['formula-is([.A1]>[.$B$1])', 'formula', ['=RC>R1C2']],
    ])('%s is read', (value, conditionName, conditionValue) => {
        expect<unknown>(listed(format('Sheet.A1:Sheet.A9', condition(value)))).toEqual({
            formats: [
                { type: 'default', look: { fc: '#FF0000' }, conditionName, conditionValue, ranges: [[0, 0, 8, 0]] },
            ],
            validations: [],
            warnings: [],
        });
    });

    test('counts its formula from its base cell, on all its ranges', () => {
        const { formats } = listed(
            format('Sheet.B2:Sheet.B9 Sheet.D2', condition('formula-is([.A1])', 'Bold', 'Sheet.B2')),
        );
        expect<unknown>(formats).toEqual([
            {
                type: 'default',
                look: { bl: 1 },
                conditionName: 'formula',
                conditionValue: ['=R[-1]C[-1]'],
                ranges: [
                    [1, 1, 8, 1],
                    [1, 3, 1, 3],
                ],
            },
        ]);
    });

    test('of days is the formula Excel has for it', () => {
        const days = (date: string) =>
            listed(format('Sheet.A1', `<calcext:date-is calcext:style="Bold" calcext:date="${date}"/>`));
        const [week] = days('last-week').formats;
        expect(week).toMatchObject({
            look: { bl: 1 },
            conditionValue: ['=AND(RC>=TODAY()-WEEKDAY(TODAY())+-6,RC<TODAY()-WEEKDAY(TODAY())+1)'],
        });
        for (const date of ['today', 'last-7-days', 'next-month', 'this-year']) expect(days(date).warnings).toEqual([]);
        expect(days('someday').warnings).toEqual(DROPPED);
    });

    test('is a bar or a scale', () => {
        const stop = (type: string, value: string, color: string) =>
            `<calcext:color-scale-entry calcext:type="${type}" calcext:value="${value}" calcext:color="${color}"/>`;
        const { formats, warnings } = listed(
            format('Sheet.A1', '<calcext:data-bar calcext:positive-color="#638ec6"/>'),
            format(
                'Sheet.A1',
                `<calcext:color-scale>${stop('minimum', '0', '#ffffff')}${stop('percentile', '50', '#ffff00')}${stop('formula', '=[.$B$1]', '#ff0000')}</calcext:color-scale>`,
            ),
        );
        expect(warnings).toEqual([]);
        expect<unknown>(formats).toEqual([
            {
                type: 'colorGradation',
                stops: [
                    { color: '#FFFFFF', at: 'min' },
                    { color: '#FFFF00', at: { percentile: 50 } },
                    { color: '#FF0000', at: { number: '=R1C2' } },
                ],
                ranges: [[0, 0, 0, 0]],
            },
            { type: 'dataBar', color: '#638EC6', ranges: [[0, 0, 0, 0]] },
        ]);
    });

    test.each([
        ['icons', format('Sheet.A1', '<calcext:icon-set/>')],
        ['a condition no one knows', format('Sheet.A1', condition('is-nice'))],
        ['no place', format('', condition('>1'))],
    ])('with %s is counted', (_what, list) => {
        expect(listed(list)).toEqual({ formats: [], validations: [], warnings: DROPPED });
    });

    test('that comes first has a cell, so it is the last', () => {
        const { formats } = listed(
            format('Sheet.A1', condition('>1'), condition('>2')),
            format('Sheet.A1', condition('>3')),
        );
        expect(formats.map((rule) => 'conditionValue' in rule && rule.conditionValue)).toEqual([['3'], ['2'], ['1']]);
    });
});

describe('a format on the styles of its cells', () => {
    const first = cellStyle('a', map('cell-content()>5') + map('of:is-true-formula([.B1]=1)', 'Bold'));
    const second = cellStyle('b', map('cell-content()>5') + map('cell-content-is-between(1,2)', 'Bold'));

    test('is one rule over every style that holds it', () => {
        const { formats, warnings } = read({
            automatic: first + second,
            body: table(row(styled('a') + styled('b')) + row(styled('a') + styled('b'))),
        });
        expect(warnings).toEqual([]);
        expect(formats.map((rule) => 'conditionName' in rule && [rule.conditionName, rule.ranges])).toEqual([
            ['formula', [[0, 0, 1, 0]]],
            ['between', [[0, 1, 1, 1]]],
            ['greaterThan', [[0, 0, 1, 1]]],
        ]);
    });

    test('is on the cells that take their style from their column', () => {
        const { formats } = read({
            automatic: cellStyle('a', map('cell-content()>5')),
            body: table(
                `<table:table-column/><table:table-column table:default-cell-style-name="a"/>${row(float(1, 'table:number-columns-repeated="3"'), 'table:number-rows-repeated="4"')}`,
            ),
        });
        expect(formats.map(({ ranges }) => ranges)).toEqual([[[0, 1, 3, 1]]]);
    });

    test('is not read where the sheet lists its formats', () => {
        const { formats: rules } = read({
            automatic: cellStyle('a', map('cell-content()>5')),
            body: table(row(styled('a')) + formats(format('Sheet.A1', condition('>5')))),
        });
        expect(rules).toHaveLength(1);
    });

    test('asks for work by the cells of a file, and by every style that takes the formats of its parent', async () => {
        const work = (styles: number, cells: number) => {
            const maps = Array.from({ length: 100 }, (_, at) => map(`cell-content()>${at}`)).join('');
            const size = (at: number) => `<style:text-properties fo:font-size="${at + 1}pt"/>`;
            const bytes = buildOds({
                common: RED + cellStyle('p', maps),
                automatic: Array.from({ length: styles }, (_, at) =>
                    cellStyle(`s${at}`, size(at), 'style:parent-style-name="p"'),
                ).join(''),
                body: table(row(Array.from({ length: cells }, (_, at) => styled(`s${at % styles}`)).join(''))),
            });
            return countCalls(Number.POSITIVE_INFINITY, countOdfWork, () => {
                importedBook(bytes, readOds);
            });
        };
        expect((await work(2, 4000)) / (await work(2, 1000))).toBeLessThan(5);
        expect((await work(200, 200)) - (await work(100, 200))).toBeGreaterThan(100 * 100);
    });
});

describe('a validation', () => {
    const validated = (value: string, inside = '') =>
        read({ body: validations(validation('v', value, inside)) + table(row(under('v'))) });

    test.each<[string, object]>([
        [
            'of:cell-content-is-in-list("a";"b;c";"d ""e""")',
            { type: 'list', options: [{ text: 'a' }, { text: 'b;c' }, { text: 'd "e"' }] },
        ],
        [
            'of:cell-content-is-in-list([$Sheet.$B$1:.$B$5])',
            { type: 'list', source: { sheet: 'sheet-0', rect: [0, 1, 4, 1] } },
        ],
        [
            'of:cell-content-is-whole-number() and cell-content-is-between(1,10)',
            { type: 'number', kind: 'whole', condition: 'between', values: [1, 10] },
        ],
        [
            'cell-content-is-decimal-number() and cell-content()>=0.5',
            { type: 'number', condition: 'greaterThanOrEqual', values: [0.5] },
        ],
        [
            'of:cell-content-is-date() and cell-content-is-not-between(45000,45009)',
            { type: 'date', condition: 'notBetween', values: [45000, 45009] },
        ],
        ['of:cell-content-text-length()<=5', { type: 'length', condition: 'lessThanOrEqual', values: [5] }],
        ['of:cell-content-text-length-is-between(2,5)', { type: 'length', condition: 'between', values: [2, 5] }],
        // As Excel writes a rule on a length.
        ['msoxl:is-true-formula(GTE(LEN(A1);(9)))', { type: 'length', condition: 'greaterThanOrEqual', values: [9] }],
    ])('%s is read', (value, rule) => {
        expect<unknown>(validated(value)).toEqual({
            formats: [],
            validations: [{ ranges: [[0, 0, 0, 0]], rule }],
            warnings: [],
        });
    });

    test('keeps its help, and rejects where its error stops', () => {
        const help = (shown: boolean) =>
            `<table:help-message table:display="${shown}"><text:p>One</text:p><text:p>two</text:p></table:help-message>`;
        const error = (type: string, shown = true) =>
            `<table:error-message table:message-type="${type}" table:display="${shown}"/>`;
        const ruleOf = (inside: string) => validated('cell-content-text-length()=1', inside).validations[0].rule;
        const rule = { type: 'length', condition: 'equal', values: [1] };
        expect<unknown>(ruleOf(help(true) + error('stop'))).toEqual({ ...rule, help: 'One\ntwo', reject: 1 });
        expect<unknown>(ruleOf(help(false) + error('warning'))).toEqual(rule);
        expect<unknown>(ruleOf(error('stop', false))).toEqual(rule);
    });

    test('is one rule over all its cells', () => {
        const { validations: rules } = read({
            body:
                validations(validation('v', 'cell-content-text-length()=1')) +
                table(
                    row(under('v', 'table:number-columns-repeated="3"'), 'table:number-rows-repeated="4"') +
                        row(cell() + under('v')),
                ),
        });
        expect(rules.map(({ ranges }) => ranges)).toEqual([
            [
                [0, 0, 3, 2],
                [4, 1, 4, 1],
            ],
        ]);
    });

    test('of cells that are gone is counted', () => {
        expect(validated('of:cell-content-is-in-list(#REF!)').warnings).toEqual([
            { code: 'validations-dropped', count: 1 },
        ]);
    });

    test('on dates counts from the file’s first day, as a format does', () => {
        const from1904 =
            '<table:calculation-settings><table:null-date table:date-value="1904-01-01"/></table:calculation-settings>';
        const day = '<number:date-style style:name="d"><number:year number:style="long"/></number:date-style>';
        const { formats: colored, validations: rules } = read({
            automatic: day + cellStyle('day', '', 'style:data-style-name="d"'),
            body:
                from1904 +
                validations(validation('v', 'cell-content-is-date() and cell-content()>1')) +
                table(
                    row(float(1, 'table:style-name="day" table:content-validation-name="v"') + float(1)) +
                        formats(
                            format('Sheet.A1', condition('>1')),
                            format('Sheet.B1', condition('>1', 'Bold', 'Sheet.B1')),
                        ),
                ),
        });
        expect<unknown>(colored).toMatchObject([{ conditionValue: ['1'] }, { conditionValue: ['1463'] }]);
        expect(rules).toMatchObject([{ rule: { type: 'date', values: [1463] } }]);
    });

    test('Eigen has no rule for is counted once', () => {
        const parts = {
            body:
                validations(validation('v', 'is-true-formula(ISEVEN([.A1]))'), validation('unused', 'nonsense')) +
                table(row(under('v')) + row(cell() + under('v'))),
        };
        expect<unknown>(read(parts).warnings).toEqual([{ code: 'validations-dropped', count: 1 }]);
    });

    test('without a condition lets everything in, so none is lost', () => {
        const parts = { body: validations('<table:content-validation table:name="v"/>') + table(row(under('v'))) };
        expect(read(parts)).toEqual({ formats: [], validations: [], warnings: [] });
    });
});
