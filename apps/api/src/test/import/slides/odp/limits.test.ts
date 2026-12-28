import { describe, expect, spyOn, test } from 'bun:test';
import { countCalls } from '@workspace/lib/test/count-calls';
import * as xml from '../../../../lib/core/xml';
import type { OdpParts } from '../../../fixtures/odp';
import { at, graphic, masterPage, p, page, readParts } from '../../../fixtures/odp';
import { countXmlScans } from '../../../fixtures/xml-scans';

// Small files that ask for much: what repeats or spreads is charged before it is done, and what many shapes share is
// worked out once.

const TOO_LARGE = 'This presentation is too large to import';
const BOX = at(10, 10, 20, 20);
const RED = graphic('Red', 'draw:fill="solid" draw:fill-color="#ff0000" draw:stroke="none"');
const words = (inner: string, attributes = '') =>
    `<draw:frame ${BOX} ${attributes}><draw:text-box>${inner}</draw:text-box></draw:frame>`;
const custom = (path: string, formulas: string[] = []) =>
    `<draw:custom-shape draw:style-name="Red" ${BOX}><draw:enhanced-geometry svg:viewBox="0 0 100 100" draw:enhanced-path="${path}">${formulas.map((formula, i) => `<draw:equation draw:name="f${i}" draw:formula="${formula}"/>`).join('')}</draw:enhanced-geometry></draw:custom-shape>`;
const pathOf = (path: string, formulas?: string[]) => {
    const [shape] = readParts({ shapes: custom(path, formulas), automatic: RED }).slides[0].elements;
    return 'path' in shape ? shape.path : undefined;
};

describe('a file that asks for more than a deck holds is refused', () => {
    const footers =
        '<style:style style:name="S" style:family="drawing-page"><style:drawing-page-properties presentation:display-footer="true"/></style:style>';

    test.each<[string, OdpParts]>([
        ['more than 500 slides', { pages: page('').repeat(501) }],
        [
            'a master of many shapes on many slides',
            { masters: masterPage(`<draw:rect ${BOX}/>`.repeat(101)), pages: page('').repeat(200) },
        ],
        [
            'a master of many empty groups on many slides',
            { masters: masterPage('<draw:g/>'.repeat(21_000)), pages: page('').repeat(500) },
        ],
        [
            'a long footer on many slides',
            {
                masters: masterPage(words(p('<presentation:footer/>'), 'presentation:class="footer"')),
                automatic: footers,
                pages: `<presentation:footer-decl presentation:name="f">${'a '.repeat(50_000)}</presentation:footer-decl>${page('', 'draw:style-name="S" presentation:use-footer-name="f"').repeat(101)}`,
            },
        ],
        ['spaces', { shapes: words(p('<text:s text:c="2000000000"/>a')) }],
        ['spaces, a few at a time', { shapes: words(p('<text:s text:c="1000000"/>a')).repeat(11) }],
        [
            'a long link every word spells out',
            {
                shapes: words(
                    p(
                        `<text:a xlink:href="https://eigen.test/${'a'.repeat(100_000)}">${'a<text:line-break/>'.repeat(101)}</text:a>`,
                    ),
                ),
            },
        ],
    ])('%s', (_name, parts) => {
        expect(() => readParts(parts)).toThrow(TOO_LARGE);
    });
});

describe('formulas', () => {
    test('that name each other in a circle, or themselves, are nothing', () => {
        expect(pathOf('M ?f0 ?f1 L 100 ?f2 0 100 Z N', ['?f1+50', '?f0*2', '?f2'])).toBe('M 0.5 0 L 1 0 L 0 1 Z');
    });

    test('that each name the next one twice are worked out once each', () => {
        // Worked out for each place that names it, the first would take 2 to the 60th.
        const formulas = Array.from({ length: 60 }, (_, i) => `(?f${i + 1}+?f${i + 1})/2`);
        expect(pathOf('M ?f0 0 L 100 100 0 100 Z N', [...formulas, '25'])).toBe('M 0.25 0 L 1 1 L 0 1 Z');
    });

    test('nested past any real one read as nothing, and end', () => {
        const deep = `${'('.repeat(2000)}50${')'.repeat(2000)}`;
        const chain = Array.from({ length: 5000 }, (_, i) => `?f${i + 1}`);
        expect(pathOf('M ?f0 0 L 100 100 0 100 Z N', [deep])).toBe('M 0 0 L 1 1 L 0 1 Z');
        expect(pathOf('M ?f0 0 L 100 100 0 100 Z N', [...chain, '50'])).toBe('M 0 0 L 1 1 L 0 1 Z');
    });

    test.each(['1/0', 'sqrt(-1)', '?gone', 'constructor(1)', '9e999'])('%s is a place in the box', (formula) => {
        const path = pathOf('M ?f0 0 L 100 100 0 100 Z N', [formula]);
        expect(path).toMatch(/^M [01] 0 L 1 1 L 0 1 Z$/);
    });
});

describe('a path', () => {
    const zigzag = (points: number) =>
        `M 0 0 L ${Array.from({ length: points }, (_, i) => `${(i * 37) % 101}.000000 ${(i * 11) % 97}.000000`).join(' ')} Z N`;

    test('longer than an attribute any other reader takes is read', () => {
        expect(pathOf(zigzag(300))?.split('L').length).toBe(301);
    });

    test('past what a canvas stores is left out, and counted', () => {
        const { slides, warnings } = readParts({ shapes: custom(zigzag(200_000)), automatic: RED });
        expect(slides[0].elements).toEqual([]);
        expect(warnings).toEqual([{ code: 'shapes-simplified', count: 1 }]);
    });
});

describe('what many shapes share is looked up once', () => {
    const chain = Array.from(
        { length: 1000 },
        (_, i) => `<style:style style:name="s${i}" style:family="graphic" style:parent-style-name="s${i + 1}"/>`,
    ).join('');

    test('a long chain of styles, by the shapes and the paragraphs that build on it', async () => {
        const styled = (count: number) =>
            Array.from({ length: count }, (_, i) => `<draw:rect draw:style-name="s${i}" ${BOX}>${p('a')}</draw:rect>`);
        const scans = await countCalls(400_000, countXmlScans, () => {
            readParts({ common: chain, shapes: styled(1000).join('') });
        });
        // Walked for each shape, the chain alone would be half a million styles for every one of a look's questions.
        expect(scans).toBeGreaterThan(1000);
    });

    test('a master, by the slides that show it', async () => {
        const shapes = `<draw:rect ${BOX}>${p('a')}</draw:rect>`.repeat(20);
        const scansOf = (slides: number) =>
            countCalls(1_000_000, countXmlScans, () => {
                readParts({ masters: masterPage(shapes), pages: page('').repeat(slides) });
            });
        const [one, many] = [await scansOf(1), await scansOf(200)];
        // Each slide reads a few things of its own, and none of its master's shapes again.
        expect((many - one) / 199).toBeLessThan(one / 20);
    });
});

test('an object inside the file is never opened', async () => {
    const parsed = await countCalls(
        10,
        (count) => {
            count(spyOn(xml, 'parseXml'));
        },
        () => {
            const { warnings } = readParts({
                shapes: `<draw:frame ${BOX}><draw:object xlink:href="./Object 1"/></draw:frame>`.repeat(50),
                files: [{ name: 'Object 1/content.xml', data: '<a/>' }],
            });
            expect(warnings).toEqual([{ code: 'objects-dropped', count: 50 }]);
        },
    );
    // The content, the styles and the manifest.
    expect(parsed).toBeLessThanOrEqual(3);
});
