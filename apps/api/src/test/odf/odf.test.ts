import { describe, expect, test } from 'bun:test';
import { parseXml } from '../../lib/core/xml';
import {
    displayNameOf,
    odfAttr,
    odfChild,
    odfLongAttr,
    odfName,
    pt,
    readCount,
    readLength,
    styleNameOf,
} from '../../lib/odf/odf';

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

test.each([
    [undefined, 1],
    ['0', 1],
    ['-4', 1],
    ['3.5', 1],
    ['x', 1],
    ['7', 7],
])('a count of %p is %d', (value, count) => {
    expect(readCount(value)).toBe(count);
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

test('a value past 4,096 characters is read only by who asks for a long one', () => {
    const element = (length: number) => {
        const root = parseXml(
            `<text:a xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" text:style-name="${'x'.repeat(length)}"/>`,
        );
        if (!root) throw new Error('no root');
        return root;
    };
    expect(odfAttr(element(4096), 'text:style-name')).toHaveLength(4096);
    expect(odfAttr(element(4097), 'text:style-name')).toBeUndefined();
    expect(odfLongAttr(element(4097), 'text:style-name')).toHaveLength(4097);
});
