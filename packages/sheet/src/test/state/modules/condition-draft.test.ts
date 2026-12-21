import { describe, expect, test } from 'bun:test';
import { eigenColor } from '@workspace/lib/constants/colors';
import type { ConditionalFormatConditionName, RuleLook, ScaleStop } from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, DefaultRuleRecord } from '@workspace/lib/sheets/ops';
import { DEFAULT_COLORS } from '@workspace/ui/components/media';
import type { ConditionDraft, RuleProblem, ScalePoint } from '../../../state/modules/condition-draft';
import {
    BAR_PRESETS,
    conditionDraft,
    conditionRule,
    newConditionDraft,
    SCALE_PRESETS,
    STYLE_PRESETS,
    withKind,
} from '../../../state/modules/condition-draft';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';

// A scale's ends are the color picker's dull row.
const [GREEN, RED, BLUE, YELLOW] = ['emerald', 'red', 'blue', 'yellow'].map((name) => {
    const swatch = DEFAULT_COLORS.flat().find(({ label }) => label === `dull-${name}`);
    if (!swatch) throw new Error(`the picker has no dull ${name}`);
    return swatch.value;
});

const BOOK = bookContext(workbookOf({ name: 'Main' }, { id: 's2', name: 'Data' })).book;

const RANGES: DefaultRuleRecord['ranges'] = [
    [1, 1, 5, 1],
    [0, 3, 1_048_575, 3],
];

// A rule as the editor or an import stores one, over B2:B6 and D:D.
function stored(
    conditionName: ConditionalFormatConditionName,
    conditionValue: DefaultRuleRecord['conditionValue'],
    look: RuleLook = { bg: '#d0fae5' },
): DefaultRuleRecord {
    return { type: 'default', ranges: RANGES, order: 'a3', look, conditionName, conditionValue };
}

const scaleOf = (stops: ScaleStop[]): ConditionalFormatRecord => ({
    type: 'colorGradation',
    ranges: RANGES,
    order: 'a3',
    stops,
});
const STOPS: ScaleStop[] = [
    { color: '#f00', at: { number: 10 } },
    { color: '#ffffff', at: { percent: 40 } },
    { color: '#00ff00', at: { percentile: 90 } },
];

const CONDITIONS: Record<ConditionalFormatConditionName, DefaultRuleRecord['conditionValue']> = {
    greaterThan: ['5'],
    greaterThanOrEqual: [5],
    lessThan: [-2.5],
    lessThanOrEqual: ['5'],
    equal: ['FY2024'],
    notEqual: ['=A1'],
    textContains: ['late'],
    between: ['1', '9'],
    notBetween: [1, 9],
    occurrenceDate: ['2026-11-02'],
    duplicateValue: ['1'],
    top10: ['5000'],
    top10_percent: ['10'],
    last10: [3],
    last10_percent: ['10'],
    aboveAverage: [],
    belowAverage: [],
    formula: ['=RC>[s2]!R1C1'],
};

const ROUND_TRIPS: [string, ConditionalFormatRecord][] = [
    ['a formula that never parsed', stored('formula', ['==SUM('])],
    ['a formula that reads a sheet that is gone', stored('formula', ['=[gone]!R1C1>1'])],
    ['a look with a text color alone', stored('greaterThan', ['5'], { fc: '#e7000b' })],
    ['a look with no colors', stored('formula', ['=RC>1'], {})],
    ['a bold look that stops the rules before it', { ...stored('equal', ['x'], { bl: 1, cl: 1 }), stop: 1 }],
    ['an italic underlined look', stored('formula', ['=RC>1'], { it: 1, un: 1, fc: '#e7000b' })],
    ['a color scale', scaleOf(STOPS)],
    [
        'a color scale from the lowest to the highest value',
        scaleOf([
            { color: '#ffffff', at: 'min' },
            { color: '#00ff00', at: 'max' },
        ]),
    ],
    [
        'a color scale between two numbers, the middle at a percentile',
        scaleOf([
            { color: '#f00', at: { number: -2.5 } },
            { color: '#ffffff', at: { percentile: 50 } },
            { color: '#00ff00', at: { number: 1e6 } },
        ]),
    ],
    ['a data bar', { type: 'dataBar', ranges: RANGES, order: 'a3', color: '#60a5fa' }],
];

let name: ConditionalFormatConditionName;
for (name in CONDITIONS) ROUND_TRIPS.push([name, stored(name, CONDITIONS[name])]);

const draftOf = (change: Partial<ConditionDraft>): ConditionDraft => ({ ...newConditionDraft('B2:B6'), ...change });
const ruleOf = (change: Partial<ConditionDraft>) => conditionRule(BOOK, draftOf(change), 'a0');
const refused = (message: string, field: 'value1' | 'value2' = 'value1') => ({ field, message });

describe('conditionRule(conditionDraft)', () => {
    test.each(ROUND_TRIPS)('gives back %s', (_name, rule) => {
        expect(conditionRule(BOOK, conditionDraft(BOOK, rule), rule.order, rule)).toEqual(rule);
    });

    test('a formula rule reads as typed at its first cell, and makes the same key with no rule held', () => {
        const rule = stored('formula', CONDITIONS.formula);
        const draft = conditionDraft(BOOK, rule);
        expect(draft).toMatchObject({ kind: 'formula', ranges: 'B2:B6, D:D', value1: '=B2>Data!$A$1' });
        expect(conditionRule(BOOK, draft, rule.order)).toEqual(rule);
    });

    test('a rule opens under the kind its condition belongs to', () => {
        const kinds = ROUND_TRIPS.map(([name, rule]) => [name, conditionDraft(BOOK, rule).kind]);
        expect(kinds.filter(([, kind]) => kind === 'ranking').map(([name]) => name)).toEqual([
            'top10',
            'top10_percent',
            'last10',
            'last10_percent',
            'aboveAverage',
            'belowAverage',
        ]);
        expect(kinds.filter(([, kind]) => kind === 'scale' || kind === 'bar')).toEqual([
            ['a color scale', 'scale'],
            ['a color scale from the lowest to the highest value', 'scale'],
            ['a color scale between two numbers, the middle at a percentile', 'scale'],
            ['a data bar', 'bar'],
        ]);
    });
});

describe('an edit of a held rule', () => {
    const edited = (held: DefaultRuleRecord, change: Partial<ConditionDraft>) => {
        return conditionRule(BOOK, { ...conditionDraft(BOOK, held), ...change }, held.order, held);
    };

    test('of a color alone keeps a number a number, and a Top 5000 its count', () => {
        for (const held of [stored('greaterThanOrEqual', [5]), stored('top10', ['5000'])]) {
            expect(edited(held, { look: { bg: '#ffe2e2' } })).toEqual({
                ...held,
                look: { bg: '#ffe2e2' },
            });
        }
    });

    test('of a value alone keeps a look that has no fill', () => {
        const held = stored('greaterThanOrEqual', [5], { fc: '#e7000b' });
        expect(edited(held, { value1: '6' })).toEqual({ ...held, conditionValue: ['6'] });
    });

    test('reads its look and its stop as they are stored', () => {
        const held = { ...stored('equal', ['x'], { bl: 1, un: 1, fc: '#e7000b', bg: '#d0fae5' }), stop: 1 as const };
        expect(conditionDraft(BOOK, held)).toMatchObject({ look: held.look, stop: true });
    });

    test('of the stop alone drops it', () => {
        const held = { ...stored('equal', ['x'], { bl: 1, un: 1 }), stop: 1 as const };
        const { stop: _, ...going } = held;
        expect(edited(held, { stop: false })).toEqual(going);
    });

    test("of a scale's colors keeps where its stops stand", () => {
        const draft = conditionDraft(BOOK, scaleOf(STOPS));
        const points = draft.points.map((point, at) => ({ ...point, color: ['#000', '#111', '#222'][at] }));
        expect(conditionRule(BOOK, { ...draft, points }, 'a3', scaleOf(STOPS))).toMatchObject({
            stops: [
                { color: '#000', at: { number: 10 } },
                { color: '#111', at: { percent: 40 } },
                { color: '#222', at: { percentile: 90 } },
            ],
        });
    });

    test('of the ranges alone keeps a value, and a formula its key, which reads as at the new first cell', () => {
        const top = stored('top10', ['5000']);
        expect(edited(top, { ranges: 'C3' })).toEqual({ ...top, ranges: [[2, 2, 2, 2]] });
        const formula = stored('formula', ['=RC>5']);
        const draft = conditionDraft(BOOK, formula, [[2, 1, 5, 1]]);
        expect(draft).toMatchObject({ ranges: 'B3:B6', value1: '=B3>5' });
        expect(conditionRule(BOOK, draft, formula.order, formula)).toEqual({ ...formula, ranges: [[2, 1, 5, 1]] });
    });

    test('of the ranges and the formula reads what was typed at the new first cell', () => {
        const formula = stored('formula', ['=RC>5']);
        expect(edited(formula, { ranges: 'B3:B6', value1: '=B2>5' })).toMatchObject({ conditionValue: ['=R[-1]C>5'] });
    });

    test('of the condition checks the value again', () => {
        expect(edited(stored('top10', ['5000']), { condition: 'last10' })).toEqual(
            refused('Enter a whole number from 1 to 1000'),
        );
    });
});

describe("a scale's points", () => {
    const scaleDraft = (...points: ScalePoint[]) => draftOf({ kind: 'scale', points });
    const point = (type: ScalePoint['type'], value = '', color = '#ffffff'): ScalePoint => ({ type, value, color });

    test('stand where their types say, lowest first, and a midpoint of none is left out', () => {
        const made = conditionRule(
            BOOK,
            scaleDraft(point('number', '-3', '#f00'), point('none', '', '#ff0'), point('percent', '90', '#0f0')),
            'a0',
        );
        expect(made).toMatchObject({
            stops: [
                { color: '#f00', at: { number: -3 } },
                { color: '#0f0', at: { percent: 90 } },
            ],
        });
        const middle = conditionRule(
            BOOK,
            scaleDraft(point('min'), point('percentile', '25', '#ff0'), point('max')),
            'a0',
        );
        expect(middle).toMatchObject({
            stops: [
                { color: '#ffffff', at: 'min' },
                { color: '#ff0', at: { percentile: 25 } },
                { color: '#ffffff', at: 'max' },
            ],
        });
    });

    test("of a two-color scale read in hold the midpoint's color for when it comes back", () => {
        const { points } = conditionDraft(BOOK, scaleOf(STOPS.slice(0, 2)));
        expect(points.map(({ type }) => type)).toEqual(['number', 'none', 'percent']);
        expect(points[1].color).toBe(YELLOW);
    });

    const NUMBER = 'Enter a number, or a cell such as =A1';
    const PERCENT = 'Enter a number from 0 to 100, or a cell such as =A1';
    const refusals: [string, ScalePoint[], RuleProblem][] = [
        ['an empty number', [point('number'), point('none'), point('max')], { field: 'minpoint', message: NUMBER }],
        [
            'text for a number',
            [point('min'), point('number', 'abc'), point('max')],
            { field: 'midpoint', message: NUMBER },
        ],
        [
            'a percent past 100',
            [point('min'), point('none'), point('percent', '101')],
            { field: 'maxpoint', message: PERCENT },
        ],
        [
            'a percentile below 0',
            [point('percentile', '-1'), point('none'), point('max')],
            { field: 'minpoint', message: PERCENT },
        ],
        [
            'text for a percent',
            [point('min'), point('none'), point('percent', 'abc')],
            { field: 'maxpoint', message: PERCENT },
        ],
        [
            'a formula that does not parse',
            [point('number', '=SUM('), point('none'), point('percentile', '=')],
            { field: 'minpoint', message: NUMBER },
        ],
        [
            'a formula past its bound',
            [point('min'), point('none'), point('number', `=LEN("${'x'.repeat(9000)}")`)],
            { field: 'maxpoint', message: 'This formula is too long.' },
        ],
    ];
    test.each(refusals)('refuse %s under the point', (_what, points, problem) => {
        expect(conditionRule(BOOK, scaleDraft(...points), 'a0')).toEqual(problem);
    });

    test('typed as a cell or a formula store its key with every reference absolute, whatever the range', () => {
        const points = [point('number', '=F1'), point('percent', '=Data!B2*10'), point('percentile', '=MAX($A:A)')];
        const made = conditionRule(BOOK, { ...scaleDraft(...points), ranges: 'C5:C9' }, 'a0');
        if ('message' in made || made.type !== 'colorGradation') throw new Error('no scale');
        expect(made.stops.map(({ at }) => at)).toEqual([
            { number: '=R1C6' },
            { percent: '=[s2]!R2C2*10' },
            { percentile: '=MAX(C1:C1)' },
        ]);
        expect(conditionDraft(BOOK, made).points.map(({ value }) => value)).toEqual([
            '=$F$1',
            '=Data!$B$2*10',
            '=MAX($A:$A)',
        ]);
    });

    test('left as they were keep the limit as stored, also one that no longer parses', () => {
        // The first reads its own cell's place and the second never parsed, which no typed limit does.
        const stops: ScaleStop[] = [
            { color: '#f00', at: { number: '=R[2]C6' } },
            { color: '#0f0', at: { percent: '=1+' } },
        ];
        const held = scaleOf(stops);
        const draft = conditionDraft(BOOK, held);
        const [low, none, high] = draft.points;
        const recolored = [{ ...low, color: '#00f' }, none, high];
        expect(conditionRule(BOOK, { ...draft, points: recolored }, 'a0', held)).toMatchObject({
            stops: [{ color: '#00f', at: { number: '=R[2]C6' } }, stops[1]],
        });
        expect(
            conditionRule(BOOK, { ...draft, points: [{ ...low, type: 'percent' }, none, high] }, 'a0', held),
        ).toMatchObject({ stops: [{ at: { percent: '=R3C6' } }, stops[1]] });
    });

    test('take a value of the midpoint of none as nothing', () => {
        expect(conditionRule(BOOK, scaleDraft(point('min'), point('none', 'abc'), point('max')), 'a0')).toMatchObject({
            type: 'colorGradation',
        });
    });
});

describe('a value that starts with =', () => {
    // Over B2:B6, each rule reads B2 against A1.
    const keys: [ConditionalFormatConditionName, string, string, string][] = [
        ['greaterThan', '=A1', '', '=RC>R[-1]C[-1]'],
        ['greaterThanOrEqual', '=$A$1', '', '=RC>=R1C1'],
        ['lessThan', '=A1', '', '=RC<R[-1]C[-1]'],
        ['lessThanOrEqual', '=A1', '', '=RC<=R[-1]C[-1]'],
        ['equal', '=Data!A1', '', '=RC=[s2]!R[-1]C[-1]'],
        ['notEqual', '=A1', '', '=RC<>R[-1]C[-1]'],
        ['textContains', '=A1', '', '=NOT(ISERROR(SEARCH(R[-1]C[-1],RC)))'],
        ['between', '=A1', '9', '=AND(RC>=R[-1]C[-1],RC<=9)'],
        ['notBetween', '=A1', '9', '=OR(RC<R[-1]C[-1],RC>9)'],
    ];
    test.each(keys)('makes a formula rule of %s', (condition, value1, value2, key) => {
        expect(ruleOf({ condition, value1, value2 })).toMatchObject({
            conditionName: 'formula',
            conditionValue: [key],
        });
    });

    test('is read on the rule’s own sheet, past the rows the grid shows too', () => {
        expect(ruleOf({ value1: '=A50000' })).toMatchObject({ conditionValue: ['=RC>R[49998]C[-1]'] });
    });
});

describe('a value typed as it is', () => {
    // FY2024 reads as a cell, and without a = it is text.
    const typed: [ConditionalFormatConditionName, string[], string[]][] = [
        ['equal', ['FY2024'], ['FY2024']],
        ['between', ['1', '3'], ['1', '3']],
        ['occurrenceDate', ['2026-11-02'], ['2026-11-02']],
        ['last10_percent', ['1000'], ['1000']],
        ['duplicateValue', ['1'], ['1']],
        ['aboveAverage', [], []],
    ];
    test.each(typed)('is what %s compares with', (condition, [value1 = '', value2 = ''], conditionValue) => {
        expect(ruleOf({ condition, value1, value2 })).toMatchObject({ conditionName: condition, conditionValue });
    });
});

describe('a refusal', () => {
    const CELL = 'Enter a single cell, such as =A1';
    const NUMBER = 'Enter a number, or a cell such as =A1';
    const VALUE = 'Enter a value, or a cell such as =A1';
    const COUNT = 'Enter a whole number from 1 to 1000';
    const FORMULA = 'Enter a formula, such as =$A1>10';

    test('of the ranges comes first', () => {
        expect(ruleOf({ ranges: 'foo' })).toEqual({
            field: 'ranges',
            message: 'Enter a cell range, such as A1:B10',
        });
    });

    const refusals: [string, ConditionalFormatConditionName, string[], string][] = [
        ['no cell after =', 'greaterThan', ['=', '=abc', '=Nowhere!A1'], CELL],
        ['several cells after =', 'equal', ['=A1:B1', '=A1,B1', '=A:A'], CELL],
        ['text for a number', 'greaterThan', ['', ' ', 'abc'], NUMBER],
        ['text for a number, or equal', 'lessThanOrEqual', ['abc'], NUMBER],
        ['an empty value', 'notEqual', [''], VALUE],
        ['an empty text', 'textContains', [''], VALUE],
        ['no date', 'occurrenceDate', [''], 'Select a date'],
        ['a count outside 1 to 1000', 'top10', ['0', '1001', '2.5', ''], COUNT],
        ['a percentage outside 1 to 1000', 'last10_percent', ['0'], COUNT],
        ['a formula that is none', 'formula', ['', 'A1>1', '=', '=SUM(', '=A1>>1'], FORMULA],
        ['a formula past its bound', 'formula', [`="${'x'.repeat(9000)}"=A1`], 'This formula is too long.'],
    ];
    test.each(refusals)('of %s', (_what, condition, values, message) => {
        for (const value1 of values) expect(ruleOf({ condition, value1 })).toEqual(refused(message));
    });

    test('of Between and Not between names the value that is wrong, the first when both are', () => {
        for (const condition of ['between', 'notBetween'] as const) {
            expect(ruleOf({ condition, value1: '1', value2: '' })).toEqual(refused(NUMBER, 'value2'));
            expect(ruleOf({ condition, value1: '1', value2: '=A1:A2' })).toEqual(refused(CELL, 'value2'));
            expect(ruleOf({ condition, value1: '', value2: '=A1:A2' })).toEqual(refused(NUMBER));
        }
    });
});

describe('a new draft', () => {
    test('is a highlight in the first style, which waits for a value', () => {
        expect(newConditionDraft('B2')).toEqual({
            ranges: 'B2',
            kind: 'highlight',
            condition: 'greaterThan',
            value1: '',
            value2: '',
            look: STYLE_PRESETS[0].look,
            stop: false,
            points: [
                { type: 'min', value: '', color: '#ffffff' },
                { type: 'none', value: '', color: YELLOW },
                { type: 'max', value: '', color: GREEN },
            ],
            barColor: BAR_PRESETS[0].color,
        });
    });

    test('takes the defaults of the kind picked, and keeps its ranges and style', () => {
        const typed = draftOf({ value1: '5', value2: '6', look: { bl: 1 } });
        const kept = { ranges: 'B2:B6', look: { bl: 1 }, value2: '' };
        expect(withKind(typed, 'ranking')).toMatchObject({ ...kept, condition: 'top10', value1: '10' });
        expect(withKind(typed, 'formula')).toMatchObject({ ...kept, condition: 'formula', value1: '' });
        expect(withKind(withKind(typed, 'ranking'), 'highlight')).toMatchObject({
            ...kept,
            condition: 'greaterThan',
            value1: '',
        });
    });

    test('stores its text style and its stop', () => {
        const look = { fc: eigenColor('emerald', 800), bl: 1, it: 1, un: 1, cl: 1 } as const;
        expect(ruleOf({ value1: '5', look, stop: true })).toEqual({
            type: 'default',
            ranges: [[1, 1, 5, 1]],
            order: 'a0',
            look,
            stop: 1,
            conditionName: 'greaterThan',
            conditionValue: ['5'],
        });
    });

    test('as a scale runs from white at the lowest to green, and as a bar is blue', () => {
        const scale = conditionRule(BOOK, withKind(draftOf({}), 'scale'), 'a0');
        expect(scale).toMatchObject({
            type: 'colorGradation',
            stops: [
                { color: '#ffffff', at: 'min' },
                { color: GREEN, at: 'max' },
            ],
        });
        const bar = conditionRule(BOOK, withKind(draftOf({}), 'bar'), 'a0');
        expect(bar).toMatchObject({ type: 'dataBar', color: BAR_PRESETS[0].color });
    });

    test('names a ready scale by its colors, the lowest first', () => {
        const names: Record<string, string> = {
            [RED]: 'red',
            [YELLOW]: 'yellow',
            [GREEN]: 'green',
            [BLUE]: 'blue',
            '#ffffff': 'white',
        };
        for (const { label, colors } of SCALE_PRESETS) {
            expect(label.toLowerCase().split(' to ')).toEqual(colors.map((color) => names[color]));
        }
    });

    test('has each preset under a name and in colors of its own', () => {
        for (const [presets, colors, count] of [
            [STYLE_PRESETS, STYLE_PRESETS.map(({ look }) => `${look.fc} ${look.bg}`), 6],
            [SCALE_PRESETS, SCALE_PRESETS.map(({ colors }) => colors.join()), 12],
            [BAR_PRESETS, BAR_PRESETS.map(({ color }) => color), 6],
        ] as const) {
            expect(new Set(presets.map(({ label }) => label)).size).toBe(count);
            expect(new Set(colors).size).toBe(count);
        }
    });
});
