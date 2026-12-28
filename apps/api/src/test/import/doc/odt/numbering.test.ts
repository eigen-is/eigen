import { describe, expect, test } from 'bun:test';
import { shapeOfParts } from '../../../fixtures/odf';

const position = (margin: string) =>
    `<style:list-level-properties text:list-level-position-and-space-mode="label-alignment"><style:list-level-label-alignment fo:margin-left="${margin}"/></style:list-level-properties>`;
const numbers = (level: number, format: string, attributes = '') =>
    `<text:list-level-style-number text:level="${level}" style:num-format="${format}" ${attributes}>${position(`${level}cm`)}</text:list-level-style-number>`;
const bullets = (level: number) =>
    `<text:list-level-style-bullet text:level="${level}" text:bullet-char="•">${position(`${level}cm`)}</text:list-level-style-bullet>`;
const listStyle = (name: string, levels: string) => `<text:list-style style:name="${name}">${levels}</text:list-style>`;
const AUTOMATIC = [
    listStyle('Dots', bullets(1) + bullets(2) + bullets(3)),
    listStyle('Digits', numbers(1, '1') + numbers(2, 'a') + numbers(3, 'i')),
    listStyle('Roman', numbers(1, 'I', 'text:start-value="4"') + numbers(2, '1')),
    listStyle('None', numbers(1, '')),
    listStyle('Zero', numbers(1, '1', 'text:start-value="0"')),
    listStyle('Hostile', numbers(1, '1', 'text:start-value="100000000000000000000"')),
    listStyle('Odd', numbers(1, '一, 二, 三, ...')),
    // The label's place as LibreOffice wrote it before version 3.
    listStyle(
        'Old',
        [1, 2]
            .map(
                (level) =>
                    `<text:list-level-style-bullet text:level="${level}"><style:list-level-properties text:space-before="${level - 1}cm" text:min-label-width="1cm"/></text:list-level-style-bullet>`,
            )
            .join(''),
    ),
    listStyle('Shared', bullets(1)),
    '<style:style style:name="Quoted" style:family="paragraph" style:parent-style-name="Quotations"/>',
    '<style:style style:name="At1" style:family="table"><style:table-properties fo:margin-left="1cm"/></style:style>',
    '<style:style style:name="Near1" style:family="table"><style:table-properties fo:margin-left="0.98cm"/></style:style>',
    '<style:style style:name="At2" style:family="table"><style:table-properties fo:margin-left="2cm"/></style:style>',
].join('');
const COMMON = `<style:style style:name="Quotations" style:family="paragraph"/>${listStyle('Shared', numbers(1, '1'))}`;

const p = (text: string) => `<text:p>${text}</text:p>`;
const list = (style: string, items: string, attributes = '') =>
    `<text:list${style && ` text:style-name="${style}"`} ${attributes}>${items}</text:list>`;
const item = (content: string, attributes = '') => `<text:list-item ${attributes}>${content}</text:list-item>`;
const header = (content: string) => `<text:list-header>${content}</text:list-header>`;
const CONTINUES = 'text:continue-numbering="true"';
const shape = (body: string) => shapeOfParts({ body, automatic: AUTOMATIC, common: COMMON });

describe('lists', () => {
    test.each([
        ['bullets', list('Dots', item(p('a')) + item(p('b'))), 'ul[li[p[a]] li[p[b]]]'],
        ['numbers', list('Digits', item(p('a'))), 'ol[li[p[a]]]'],
        [
            "nested ones in their parent's style",
            list('Digits', item(p('a') + list('', item(p('b') + list('', item(p('c'))))))),
            'ol[li[p[a] ol[li[p[b] ol[li[p[c]]]]]]]',
        ],
        [
            'a format apart from what its depth draws',
            list('Roman', item(p('a') + list('', item(p('b'))))),
            'ol4I[li[p[a] ol1[li[p[b]]]]]',
        ],
        ['a style the file does not define', list('Gone', item(p('a'))), 'ul[li[p[a]]]'],
        [
            "a style that shares its name with a common one is the text's own",
            list('Shared', item(p('a'))),
            'ul[li[p[a]]]',
        ],
        ['a format Eigen has no name for', list('Odd', item(p('a'))), 'ol[li[p[a]]]'],
        ['a level that draws no label', list('None', item(p('a')) + item(p('b'))), 'p[a] p[b]'],
        ['an empty item', list('Dots', item('')), 'ul[li[p[]]]'],
        ['an item of several blocks', list('Dots', item(p('a') + p('b'))), 'ul[li[p[a] p[b]]]'],
        [
            'a heading in an item',
            list('Digits', item(p('a')) + item('<text:h>b</text:h>') + item(p('c'))),
            'ol[li[p[a]]] h1[2 b] ol3[li[p[c]]]',
        ],
        ['a list past the tenth level', nested(12), `${'ul[li[p[a] '.repeat(10)}p[a] p[a] p[x]${']]'.repeat(10)}`],
    ])('%s', (_name, body, expected) => {
        expect(shape(body)).toBe(expected);
    });
});

function nested(depth: number): string {
    return depth === 0 ? p('x') : list('Dots', item(p('a') + nested(depth - 1)));
}

describe('numbers', () => {
    test.each([
        [
            'an item that states a number opens a list',
            list('Digits', item(p('a')) + item(p('b'), 'text:start-value="7"') + item(p('c'))),
            'ol[li[p[a]]] ol7[li[p[b]] li[p[c]]]',
        ],
        [
            'one that states the next number does not',
            list('Digits', item(p('a')) + item(p('b'), 'text:start-value="2"')),
            'ol[li[p[a]] li[p[b]]]',
        ],
        [
            'a second list starts again',
            list('Digits', item(p('a'))) + list('Digits', item(p('b'))),
            'ol[li[p[a]]] ol[li[p[b]]]',
        ],
        [
            'one that continues right after goes on in it',
            list('Digits', item(p('a'))) + list('Digits', item(p('b')), CONTINUES),
            'ol[li[p[a]] li[p[b]]]',
        ],
        [
            'one that continues after a paragraph counts on',
            list('Digits', item(p('a'))) + p('x') + list('Digits', item(p('b')), CONTINUES),
            'ol[li[p[a]]] p[x] ol2[li[p[b]]]',
        ],
        [
            'one that names the list it continues too',
            list('Digits', item(p('a'))) +
                list('Dots', item(p('x'))) +
                list('Digits', item(p('b')), 'text:continue-list="list1"'),
            'ol[li[p[a]]] ul[li[p[x]]] ol2[li[p[b]]]',
        ],
        [
            'a deeper level starts again under a new item',
            list('Digits', item(p('a') + list('', item(p('b')))) + item(p('c') + list('', item(p('d')), CONTINUES))),
            'ol[li[p[a] ol[li[p[b]]]] li[p[c] ol[li[p[d]]]]]',
        ],
        [
            'a hostile start is none',
            list('Digits', item(p('a'), 'text:start-value="99999999999"') + item(p('b'), 'text:start-value="-4"')),
            'ol[li[p[a]] li[p[b]]]',
        ],
        ['a style may start at zero', list('Zero', item(p('a'))), 'ol0[li[p[a]]]'],
        ['a hostile start of a style is none', list('Hostile', item(p('a'))), 'ol[li[p[a]]]'],
    ])('%s', (_name, body, expected) => {
        expect(shape(body)).toBe(expected);
    });
});

// Word closes a list after each item, and opens a deeper level in a list of its own.
describe('lists in the parts Word writes them in', () => {
    test('a list that only holds a deeper one nests in the item before it', () => {
        const body = [
            list('Dots', item(p('a'))),
            list('Digits', item(list('', item(p('b')))), CONTINUES),
            list('Digits', item(list('', item(p('c')))), CONTINUES),
            list('Dots', item(p('d')), CONTINUES),
        ].join('');
        expect(shape(body)).toBe('ul[li[p[a] ola[li[p[b]] li[p[c]]]] li[p[d]]]');
    });

    test('the lists in one that goes on are new, but for the first', () => {
        const inner = (text: string, attributes = '') => list('Dots', item(p(text)), attributes);
        const open = list('Dots', item(p('a') + inner('b')));
        const goesOn = (content: string) => open + list('Dots', header(content), CONTINUES);
        expect(shape(goesOn(inner('c') + inner('d')))).toBe('ul[li[p[a] ul[li[p[b]] li[p[c]]] ul[li[p[d]]]]]');
        expect(shape(goesOn(inner('c', 'text:continue-numbering="false"')))).toBe(
            'ul[li[p[a] ul[li[p[b]]] ul[li[p[c]]]]]',
        );
    });

    test('one with no item before it is no list of its own', () => {
        expect(shape(list('Dots', item(list('', item(p('a'))))))).toBe('ul[li[p[a]]]');
    });
});

test('an item in a style of its own stands in the list of that style', () => {
    const digits = list('Digits', item(p('a')) + item(p('b')));
    const mixed = item(p('c'), 'text:style-override="Digits"') + item(p('d'));
    expect(shape(digits + list('Dots', mixed, 'text:continue-list="x"'))).toBe(
        'ol[li[p[a]] li[p[b]] li[p[c]]] ul[li[p[d]]]',
    );
});

describe('what no OpenDocument list holds', () => {
    const table = (style: string) =>
        `<table:table table:style-name="${style}"><table:table-column/><table:table-row><table:table-cell>${p('t')}</table:table-cell></table:table-row></table:table>`;
    const T = 'table[tr[td[p[t]]]]';
    const quoted = (text: string) => `<text:p text:style-name="Quoted">${text}</text:p>`;

    test.each([
        [
            'a table between two parts of a list, at the text of its item',
            list('Dots', item(p('a'))) + table('At1') + list('Dots', header(p('b')) + item(p('c')), CONTINUES),
            `ul[li[p[a] ${T} p[b]] li[p[c]]]`,
        ],
        [
            'one at the text of a nested item',
            list('Dots', item(p('a') + list('', item(p('b'))))) +
                table('At2') +
                list('Dots', header(list('', item(p('c')), CONTINUES)), CONTINUES),
            `ul[li[p[a] ul[li[p[b] ${T}] li[p[c]]]]]`,
        ],
        [
            "one at the text of the item around a nested list, in an old file's own measures",
            list('Old', item(p('a') + list('', item(p('b'))))) + table('At1'),
            `ul[li[p[a] ul[li[p[b]]] ${T}]]`,
        ],
        ['one a rounding left of that text', list('Dots', item(p('a'))) + table('Near1'), `ul[li[p[a] ${T}]]`],
        ['one at the margin ends the list', list('Dots', item(p('a'))) + table('At0'), `ul[li[p[a]]] ${T}`],
        ['a quote in an item', list('Dots', item(p('a') + quoted('b'))), 'ul[li[p[a] q[p[b]]]]'],
        ['a list in a quote', quoted('a') + list('Dots', item(quoted('b'))), 'q[p[a] ul[li[p[b]]]]'],
        ['a table in a quote', quoted('a') + table('At1') + quoted('b'), `q[p[a] ${T} p[b]]`],
    ])('%s', (_name, body, expected) => {
        expect(shape(body)).toBe(expected);
    });
});
