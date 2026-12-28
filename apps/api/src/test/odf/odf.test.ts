import { describe, expect, test } from 'bun:test';
import { countCalls } from '@workspace/lib/test/count-calls';
import type { XmlElement } from '../../lib/core/xml';
import { parseXml } from '../../lib/core/xml';
import {
    displayNameOf,
    odfAttr,
    odfChild,
    odfChildren,
    odfContent,
    odfElements,
    odfName,
    odfText,
    pt,
    readBorder,
    readCount,
    readLength,
    styleNameOf,
} from '../../lib/odf/odf';
import { countOdfWork, withOdfWork } from '../fixtures/odf-work';

describe('lengths', () => {
    test.each([
        ['2.54cm', 72],
        ['25.4mm', 72],
        ['1in', 72],
        ['12pt', 12],
        ['1pc', 12],
        ['4px', 3],
        ['-1in', -72],
        ['.5in', 36],
        [' 1in ', 72],
    ])('%s is %d points', (value, points) => {
        expect(readLength(value)).toBeCloseTo(points, 6);
    });

    test.each([
        undefined,
        '',
        '50%',
        '12',
        'auto',
        'NaNcm',
        'INFcm',
        '1e999cm',
        '1 cm cm',
        '1em',
        `${'9'.repeat(400)}cm`,
    ])('%p is no length', (value) => {
        expect(readLength(value)).toBeUndefined();
    });

    test('points are written without a rest of a division', () => {
        expect([pt(12), pt(1 / 3), pt(0.1 + 0.2)]).toEqual(['12pt', '0.333pt', '0.3pt']);
    });
});

describe('a side of a border', () => {
    test.each<[string, ReturnType<typeof readBorder>]>([
        ['0.74pt solid #C00000', { width: 0.74, style: 'solid', color: '#c00000' }],
        ['thin solid #000000', { width: 1, style: 'solid', color: '#000000' }],
        ['thick double-thin #0000ff', { width: 3, style: 'double-thin', color: '#0000ff' }],
        ['#00ff00  dash-dot 2pt', { width: 2, style: 'dash-dot', color: '#00ff00' }],
        ['medium dashed', { width: 2, style: 'dashed', color: '#000000' }],
        ['solid', { width: 1, style: 'solid', color: '#000000' }],
    ])('%s', (value, side) => {
        expect(readBorder(value)).toEqual(side);
    });

    test.each([undefined, '', 'none', 'hidden', '0pt solid #000000', '1pt', `${'1'.repeat(100)}pt solid`])(
        '%p draws nothing',
        (value) => {
            expect(readBorder(value)).toBeUndefined();
        },
    );
});

test.each([
    [undefined, 1],
    ['0', 1],
    ['-4', 1],
    ['3.5', 1],
    ['x', 1],
    ['7', 7],
    ['8', 7],
    ['9'.repeat(400), 7],
])('a count of %p, of 7 at most, is %d', (value, count) => {
    expect(readCount(value, 7)).toBe(count);
});

test('a style name keeps what an XML name cannot hold', () => {
    expect(styleNameOf('Heading 1')).toBe('Heading_20_1');
    expect(['1st', '-x', '.5'].map(styleNameOf)).toEqual(['_31_st', '_2d_x', '_2e_5']);
    for (const name of ['1st', 'Heading 1', 'Kop_met_streep', 'Überschrift 2', 'a/b']) {
        expect(displayNameOf(styleNameOf(name))).toBe(name);
    }
});

test('names are the standard ones whatever prefixes the file declares', () => {
    const root = parseXml(
        '<a:p xmlns:a="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:b="urn:example" a:style-name="P1"><b:p/><a:span/></a:p>',
    );
    if (!root) throw new Error('no root');
    expect(odfName(root)).toBe('text:p');
    expect(odfAttr(root, 'text:style-name')).toBe('P1');
    expect(odfChild(root, 'text:p')).toBeUndefined();
    expect(odfChild(root, 'text:span')?.name).toBe('a:span');
});

describe('a look into an element is charged', () => {
    const TEXT = 'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
    const parsed = (xml: string): XmlElement => {
        const root = parseXml(xml);
        if (!root) throw new Error('no root');
        return root;
    };
    const many = parsed(`<text:p ${TEXT}>${'<text:s/>'.repeat(1000)}</text:p>`);
    const long = parsed(`<text:p ${TEXT} text:style-name="${'x'.repeat(1000)}">${'y'.repeat(1000)}</text:p>`);
    const crowded = parsed(
        `<text:p ${TEXT} ${Array.from({ length: 1000 }, (_, index) => `text:a${index}=""`).join(' ')}/>`,
    );

    test.each<[string, () => unknown]>([
        ['a child that is there', () => odfChild(many, 'text:s')],
        ['a child that is not', () => odfChild(many, 'text:p')],
        ['the children of a name', () => odfChildren(many, 'text:s')],
        ['the elements', () => odfElements(many)],
        ['the elements and the text between them', () => odfContent(many)],
        ['the text in pieces', () => odfContent(long)],
        ['the text', () => odfText(long)],
        ['a long value', () => odfAttr(long, 'text:style-name')],
        ['a value among many', () => odfAttr(crowded, 'text:style-name')],
    ])('%s', async (_name, look) => {
        const work = await countCalls(1100, countOdfWork, look);
        expect(work).toBeGreaterThanOrEqual(1000);
        expect(() => withOdfWork(999, look)).toThrow('Too much work');
    });

    test('and a name too long for the standard is none, whatever it costs to compare', () => {
        expect(odfName(parsed(`<text:${'x'.repeat(65)} ${TEXT}/>`))).toBeUndefined();
    });
});
