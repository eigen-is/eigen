import { describe, expect, test } from 'bun:test';
import { MathError } from '../error';
import { writeStarMath } from '../starmath';
import type { MathNode, MathRow } from '../tree';
import { MATH_LIMITS } from '../tree';
import { generateTree } from './generate';
import { letter } from './parse';

const X = letter('x');
const number = (text: string): MathRow => [{ kind: 'number', text }];
const operator = (text: string): MathRow => [{ kind: 'operator', text }];
const text = (value: string): MathRow => [{ kind: 'text', text: value }];
const sum = (a: string, b: string): MathRow => [...letter(a), ...operator('+'), ...letter(b)];
const HALF: MathNode = { kind: 'fraction', numerator: number('1'), denominator: number('2'), line: 'bar' };
const fenced = (open: string, close: string, separator = '', parts = [X]): MathRow => [
    { kind: 'fenced', open, close, separator, parts },
];
const over = (accent: string, body: MathRow): MathRow => [{ kind: 'accent', accent, body }];

describe('writeStarMath', () => {
    test.each<[string, MathRow, string]>([
        ['a letter is a variable, a word is text', [...X, ...letter('кг'), ...letter('over')], 'x "кг" "over"'],
        ['a variable that is no letter', [...letter('#'), ...letter('{')], '"#" "{"'],
        ['a function name', letter('sin'), 'func sin'],
        ['an upright capital Greek letter', [...letter('Δ'), ...letter('Α')], '%DELTA "Α"'],
        ['numbers', [...number('3.14'), ...number('2\u0338')], '3.14 "2\u0338"'],
        [
            'the variants with a word or none',
            [
                { kind: 'identifier', text: 'd', variant: 'normal' },
                { kind: 'identifier', text: 'Δ', variant: 'italic' },
                { kind: 'identifier', text: 'max', variant: 'italic' },
            ],
            '"d" ital Δ ital "max"',
        ],
        [
            'any other variant in the letters Unicode has for it',
            [
                { kind: 'identifier', text: 'v', variant: 'bold' },
                { kind: 'identifier', text: 'x', variant: 'bold-italic' },
                { kind: 'number', text: '5', variant: 'bold' },
                { kind: 'identifier', text: 'R', variant: 'double-struck' },
                { kind: 'identifier', text: 'ж', variant: 'fraktur' },
            ],
            '"𝐯" "𝒙" "𝟓" "ℝ" "ж"',
        ],
        [
            'a color',
            [
                { kind: 'identifier', text: 'x', color: '#FF800A' },
                { kind: 'text', text: 'if', color: '#000000' },
                { kind: 'identifier', text: 'v', variant: 'bold', color: '#FF0000' },
            ],
            'color rgb 255 128 10 x color rgb 0 0 0 "if" color rgb 255 0 0 "𝐯"',
        ],
        ['an operator between its operands', [...X, ...operator('≤'), ...letter('y')], 'x <= y'],
        ['a sign before its operand', [...operator('−'), ...X, ...operator('='), ...operator('−'), ...X], '- x = - x'],
        ['an operator without one', [...operator('='), ...X, ...operator('+')], '{} = x + {}'],
        ['two operators in a row', [...X, ...operator('='), ...operator('='), ...X], 'x = {} {} = x'],
        ['an operator alone in a script', [{ kind: 'scripts', base: X, sup: operator('*') }], 'x ^ {{} * {}}'],
        [
            'a colored operator is a term',
            [...X, { kind: 'operator', text: '=', color: '#FF0000' }, ...operator('+'), ...X],
            'x color rgb 255 0 0 "=" + x',
        ],
        ['an operator that is a term', [...operator('∂'), ...operator('('), ...operator(',')], 'partial \\( ,'],
        ['an operator StarMath has no word for', [...operator('#'), ...operator('⟹'), ...operator('|')], '"#" "⟹" "|"'],
        [
            'spaces',
            (['thin', 'medium', 'thick', 'normal', 'quad', 'qquad'] as const).map((width) => ({
                kind: 'space',
                width,
            })),
            '` ` ~ ~ ~~ ~~~~',
        ],
        ['a fraction', [{ ...HALF, numerator: sum('a', 'b') }], '{{a + b} over 2}'],
        ['a binomial', [{ ...HALF, line: 'none' }], '{binom 1 2}'],
        ['a slanted fraction', [{ ...HALF, line: 'skewed' }], '{1 wideslash 2}'],
        ['a fraction in a fraction', [{ ...HALF, numerator: [HALF] }], '{{1 over 2} over 2}'],
        ['scripts', [{ kind: 'scripts', base: X, sub: letter('i'), sup: sum('n', 'm') }], 'x _ i ^ {n + m}'],
        ['scripts on nothing', [{ kind: 'scripts', base: [], sup: number('2') }], '{} ^ 2'],
        [
            'scripts on scripts',
            [{ kind: 'scripts', base: [{ kind: 'scripts', base: X, sup: number('2') }], sup: number('3') }],
            '{x ^ 2} ^ 3',
        ],
        [
            'prescripts',
            [{ kind: 'scripts', base: letter('C'), sub: number('6'), sup: number('14'), pre: true }],
            'C lsub 6 lsup 14',
        ],
        // ONLYOFFICE ends a { at a ) that has no ( in it.
        [
            'a script on a parenthesis',
            [...operator('('), ...X, { kind: 'scripts', base: operator(')'), sup: number('2') }],
            '\\( x \\) ^ 2',
        ],
        // ONLYOFFICE crashes on \( csup {x y}.
        [
            'a limit on an opening bracket',
            [{ kind: 'limit', position: 'over', base: operator('('), limit: sum('a', 'b') }],
            '"(" csup {a + b}',
        ],
        [
            'a binomial of spaces',
            [
                {
                    ...HALF,
                    line: 'none',
                    numerator: [{ kind: 'space', width: 'thin' }],
                    denominator: [{ kind: 'space', width: 'quad' }],
                },
            ],
            '{binom {`} {~~}}',
        ],
        [
            'roots',
            [
                { kind: 'radical', body: X },
                { kind: 'radical', body: sum('x', 'y'), degree: number('3') },
            ],
            'sqrt x nroot 3 {x + y}',
        ],
        [
            'a sum',
            [{ kind: 'nary', operator: '∑', limits: 'under', sub: sum('i', 'j'), sup: letter('n'), body: letter('i') }],
            '{sum from {i + j} to n i}',
        ],
        [
            'an integral with its limits beside it and no body',
            [{ kind: 'nary', operator: '∮', limits: 'side', sub: number('0'), body: [] }],
            '{lint _ 0 {}}',
        ],
        [
            'a large operator without a word',
            [
                { kind: 'nary', operator: '⋃', limits: 'under', body: X },
                { kind: 'nary', operator: '#', limits: 'under', body: X },
            ],
            '{oper ⋃ x} {oper "#" x}',
        ],
        ['a fence', fenced('(', ']', ',', [X, sum('x', 'y')]), 'left ( x , {x + y} right ]'],
        ['a fence on one side', fenced('⟨', ''), 'left langle x right none'],
        [
            'lines as fences',
            [...fenced('|', '|'), ...fenced('‖', '‖')],
            'left lline x right rline left ldline x right rdline',
        ],
        [
            'separators',
            [...fenced('{', '}', '|', [X, X]), ...fenced('[', ']', '│', [X, X])],
            'left lbrace x mline x right rbrace left [ x "│" x right ]',
        ],
        ['a fence StarMath has no word for', fenced('⟮', ''), '"⟮" x'],
        ['a function', [{ kind: 'function', name: letter('sin'), body: sum('x', 'y') }], '{{func sin} {x + y}}'],
        [
            'a function with a limit',
            [
                {
                    kind: 'function',
                    name: [{ kind: 'limit', position: 'under', base: letter('lim'), limit: X }],
                    body: X,
                },
            ],
            '{{{func lim} csub x} x}',
        ],
        [
            'an accent over one letter or more',
            [...over('\u20D7', X), ...over('\u20D7', letter('AB'))],
            'vec x widevec "AB"',
        ],
        ['an accent StarMath lacks', over('\u20E1', X), 'x csup "↔"'],
        [
            'lines',
            [
                { kind: 'line', position: 'over', body: sum('a', 'b') },
                { kind: 'line', position: 'under', body: X },
            ],
            'overline {a + b} underline x',
        ],
        [
            'a brace, and its label',
            [
                { kind: 'brace', char: '⏞', position: 'over', body: X },
                {
                    kind: 'limit',
                    position: 'under',
                    base: [{ kind: 'brace', char: '⏟', position: 'under', body: X }],
                    limit: letter('n'),
                },
            ],
            '{x overbrace {}} {x underbrace n}',
        ],
        [
            'a brace StarMath lacks',
            [
                {
                    kind: 'limit',
                    position: 'over',
                    base: [{ kind: 'brace', char: '⏜', position: 'over', body: X }],
                    limit: letter('n'),
                },
            ],
            '{{x csup "⏜"} csup n}',
        ],
        [
            'a limit',
            [{ kind: 'limit', position: 'over', base: operator('='), limit: letter('def') }],
            '{{} = {}} csup "def"',
        ],
        [
            'a box and a stroke',
            [
                { kind: 'enclose', notation: ['top', 'bottom', 'left', 'right'], body: X },
                { kind: 'enclose', notation: ['updiagonalstrike'], body: sum('a', 'b') },
                { kind: 'enclose', notation: ['right'], body: X },
            ],
            'overline underline left lline x right rline overstrike {a + b} left none x right rline',
        ],
        [
            'a matrix, its rows filled up',
            [{ kind: 'table', layout: 'matrix', rows: [[X, sum('a', 'b')], [X]] }],
            'matrix {x # {a + b} ## x # {}}',
        ],
        [
            'equations',
            [{ kind: 'table', layout: 'equations', rows: [[X, [...operator('='), ...number('1')]]] }],
            'matrix {alignr x # alignl {{} = 1}}',
        ],
        [
            'cases',
            fenced('{', '', '', [[{ kind: 'table', layout: 'matrix', rows: [[X, X]] }]]),
            'left lbrace matrix {alignl x # alignl x} right none',
        ],
    ])('%s', (_name, row, starmath) => {
        expect(writeStarMath(row)).toBe(starmath);
    });

    test.each([
        ['x" over "y', '"x” over ”y"'],
        ['50\\', '"50\\ "'],
        ['\\"', '"\\”"'],
        ['}} newline %alpha', '"}} newline %alpha"'],
    ])('no text leaves its quotes: %s', (value, starmath) => {
        expect(writeStarMath(text(value))).toBe(starmath);
    });

    test.each([
        [
            '×⋅÷∘∖⊕⊖⊗⊙≡≈∼≃≺≻⊂⊃⊆⊇∈∉∥±∓∗∩∪∨∧<>≤≥≠≪≫∝∋⊥∣→⇒⇐⇔',
            'times cdot div circ setminus oplus ominus otimes odot equiv approx sim simeq prec succ subset supset subseteq supseteq in notin parallel +- -+ * intersection union or and < > <= >= <> << >> prop owns ortho divides toward drarrow dlarrow dlrarrow',
        ],
        [
            '∇∀∃∅←↑↓∞…⋯⋮⋱',
            'nabla forall exists emptyset leftarrow uparrow downarrow infinity dotslow dotsaxis dotsvert dotsdown',
        ],
    ])('the words of %s', (chars, words) => {
        const written = [...chars].map((char) => writeStarMath([...X, ...operator(char), ...X]).slice(2, -2));
        expect(written.join(' ')).toBe(words);
    });

    test('the words of the large operators and the accents', () => {
        const operators = [...'∑∏∐∫∬∭∮∯∰'].map(
            (char): MathNode => ({ kind: 'nary', operator: char, limits: 'under', body: X }),
        );
        expect(operators.map((node) => writeStarMath([node])).join(' ')).toBe(
            '{sum x} {prod x} {coprod x} {int x} {iint x} {iiint x} {lint x} {llint x} {lllint x}',
        );
        const accents = [...'\u0300\u0301\u0302\u0303\u0304\u0305\u0306\u0307\u0308\u20DB\u030A\u030C\u20D1\u20D7'];
        expect(accents.map((accent) => writeStarMath(over(accent, X))).join(' ')).toBe(
            'grave x acute x hat x tilde x bar x bar x breve x dot x ddot x dddot x circle x check x harpoon x vec x',
        );
    });

    test('a table that passes the size bound once its rows are filled is refused', () => {
        const ragged = (columns: number): MathNode => ({
            kind: 'table',
            layout: 'matrix',
            rows: [Array.from({ length: columns }, () => X), ...Array.from({ length: 99 }, () => [X])],
        });
        const widest = MATH_LIMITS.size / 100;
        expect(writeStarMath([ragged(widest)]).split(' # ').length).toBe(100 * (widest - 1) + 1);
        expect(() => writeStarMath([ragged(widest + 1)])).toThrow(MathError);
    });

    test('a character XML cannot hold is refused', () => {
        expect(() => writeStarMath(text('\u0001'))).toThrow(MathError);
    });

    test('the braces and quotes of any tree close', () => {
        for (let seed = 1; seed <= 2000; seed++) {
            const words = writeStarMath(generateTree(seed)).replace(/"[^"]*"/g, '');
            expect({ seed, quote: words.includes('"') }).toEqual({ seed, quote: false });
            expect({ seed, depth: words.split('{').length - words.split('}').length }).toEqual({ seed, depth: 0 });
        }
    });
});
