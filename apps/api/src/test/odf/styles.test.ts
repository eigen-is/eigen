import { describe, expect, test } from 'bun:test';
import { countCalls } from '@workspace/lib/test/count-calls';
import type { XmlElement } from '../../lib/core/xml';
import { parseXml } from '../../lib/core/xml';
import { odfAttr } from '../../lib/odf/odf';
import { stylePool } from '../../lib/odf/style-pool';
import type { OdfStyles } from '../../lib/odf/styles';
import { odfStyles } from '../../lib/odf/styles';
import { contentPart, stylesPart } from '../fixtures/odf';
import { countOdfWork } from '../fixtures/odf-work';
import { present } from '../wait-test-helpers';

const parsed = (xml: string): XmlElement => present(parseXml(xml), 'a root');

const stylesOf = (automatic: string, common: string): OdfStyles =>
    odfStyles(parsed(contentPart('', automatic)), parsed(stylesPart(common)));

const style = (name: string, parent: string | undefined, properties = '', attributes = '') =>
    `<style:style style:name="${name}" style:family="paragraph"${parent === undefined ? '' : ` style:parent-style-name="${parent}"`}${attributes}>${properties}</style:style>`;
const weight = (value: string) => `<style:text-properties fo:font-weight="${value}"/>`;
const weightOf = (styles: OdfStyles, name: string) =>
    styles.chain('paragraph', name).property('style:text-properties', 'fo:font-weight');

const LONG = 'n'.repeat(1000);

describe('a style and its parents', () => {
    test('the nearest style that states a property decides it', () => {
        const styles = stylesOf(
            style('P1', 'Mid') + style('P2', 'Mid', weight('normal')),
            style('Mid', 'Top') + style('Top', undefined, weight('bold')),
        );
        expect(weightOf(styles, 'P1')).toBe('bold');
        expect(weightOf(styles, 'P2')).toBe('normal');
    });

    test('an automatic style wins over a common one of its name, and may have it as its parent', () => {
        const styles = stylesOf(style('Same', 'Same'), style('Same', undefined, weight('bold')));
        expect(styles.chain('paragraph', 'Same').styles.length).toBe(2);
        expect(weightOf(styles, 'Same')).toBe('bold');
    });

    test('what the place itself states is told from what its named style does', () => {
        const styles = stylesOf(
            style('P1', 'Top') + style('P2', 'Top', weight('normal')),
            style('Top', undefined, weight('bold')),
        );
        const direct = ['P1', 'P2', 'Top'].map((name) =>
            styles.chain('paragraph', name).direct.property('style:text-properties', 'fo:font-weight'),
        );
        expect(direct).toEqual([undefined, 'normal', undefined]);
        expect(
            ['P1', 'P2', 'Top'].map((name) =>
                styles.chain('paragraph', name).named.property('style:text-properties', 'fo:font-weight'),
            ),
        ).toEqual(['bold', 'bold', 'bold']);
    });

    test('a style is known by its display name, or by what its name spells', () => {
        const styles = stylesOf(
            '',
            style('Heading_20_1', undefined) + style('x', undefined, '', ' style:display-name="Kop 1"'),
        );
        const names = ['Heading_20_1', 'x'].map((name) => styles.chain('paragraph', name).styles[0]?.name);
        expect(names).toEqual(['Heading 1', 'Kop 1']);
    });

    test('one without a parent the file has builds on the root of its family, before the defaults', () => {
        const common =
            `<style:default-style style:family="paragraph">${weight('100')}</style:default-style>` +
            style('Base', undefined, weight('bold')) +
            style('Loose', undefined);
        const names = ['P1', 'P2', 'P3', 'Loose', 'Base', 'missing'];
        const automatic = style('P1', 'Loose') + style('P2', undefined) + style('P3', 'missing');
        const parts = [parsed(contentPart('', automatic)), parsed(stylesPart(common))] as const;
        const rooted = odfStyles(...parts, { paragraph: 'Base' });
        expect(names.map((name) => weightOf(rooted, name))).toEqual(names.map(() => 'bold'));
        expect(names.map((name) => weightOf(odfStyles(...parts), name))).toEqual([
            ...['100', '100', '100', '100'],
            'bold',
            '100',
        ]);
        expect(rooted.chain('paragraph', 'Base').styles).toHaveLength(1);
        expect(rooted.chain('text', 'P1').styles).toEqual([]);
    });

    test('styles of another family are not found', () => {
        expect(stylesOf(style('P1', undefined), '').chain('text', 'P1').styles).toEqual([]);
    });

    test('the defaults of the family come last, also for a name no style has', () => {
        const defaults = (family: string) =>
            `<style:default-style style:family="${family}">${weight('bold')}</style:default-style>`;
        const styles = stylesOf(
            style('P1', 'Top') + style('P2', 'Top', weight('normal')),
            defaults('paragraph') + defaults('text') + style('Top', undefined),
        );
        expect(['P1', 'P2', 'gone'].map((name) => weightOf(styles, name))).toEqual(['bold', 'normal', 'bold']);
        expect(styles.chain('paragraph', 'P1').styles.length).toBe(2);
        // A span's look is what the paragraph around it says, which the defaults of text would undo.
        expect(styles.chain('text', 'gone').property('style:text-properties', 'fo:font-weight')).toBeUndefined();
    });

    test('parents that loop end, and what they state still counts', () => {
        const styles = stylesOf('', style('A', 'B') + style('B', 'A', weight('bold')));
        expect(weightOf(styles, 'A')).toBe('bold');
        expect(styles.chain('paragraph', 'A').property('style:text-properties', 'fo:color')).toBeUndefined();
    });

    test('a style in a loop answers the same whichever is asked first', () => {
        const loop = style('A', 'B') + style('B', 'C', weight('bold')) + style('C', 'A', weight('normal'));
        for (const order of ['ABC', 'BCA', 'CAB']) {
            const styles = stylesOf('', loop);
            const weights = new Map([...order].map((name) => [name, weightOf(styles, name)]));
            expect(['A', 'B', 'C'].map((name) => weights.get(name))).toEqual(['bold', 'bold', 'normal']);
        }
    });

    test.each<[string, string, (styles: OdfStyles) => unknown]>([
        ['a long value', style('P', undefined, weight('1'.repeat(1000))), (styles) => weightOf(styles, 'P')],
        [
            'a style of a long name',
            style('P', undefined, '', ` style:display-name="${'x'.repeat(1000)}"`),
            (styles) => styles.chain('paragraph', 'P'),
        ],
        ['a long list of fonts', '', (styles) => styles.bundledFont('x,'.repeat(500))],
        ['a long name of a style', '', (styles) => styles.chain('paragraph', LONG)],
        ['a long name of a list', '', (styles) => styles.listLevel(LONG, 1)],
        ['a long name of a number format', '', (styles) => styles.dataStyle(LONG)],
        ['a long name of a marker', '', (styles) => styles.drawing('draw:marker', LONG)],
    ])('%s is charged each time it is handed out', async (_name, automatic, ask) => {
        const styles = stylesOf(automatic, '');
        ask(styles);
        expect(await countCalls(1100, countOdfWork, () => ask(styles))).toBeGreaterThanOrEqual(1000);
    });

    test('a style of many children is searched again for each that builds on it, at its full price', async () => {
        const names = Array.from({ length: 100 }, (_, index) => `P${index}`);
        const styles = stylesOf(
            names.map((name) => style(name, 'Top')).join(''),
            style('Top', undefined, '<style:x/>'.repeat(1000)),
        );
        const work = await countCalls(200_000, countOdfWork, () => {
            for (const name of names) weightOf(styles, name);
        });
        expect(work).toBeGreaterThan(100 * 1000);
        // Many paragraphs of one style search it once.
        const again = await countCalls(4000, countOdfWork, () => {
            for (let i = 0; i < 100; i++) weightOf(styles, 'P0');
        });
        expect(again).toBeLessThan(2000);
    });

    test('a style is charged for what is kept of it, once', async () => {
        const names = Array.from({ length: 100 }, (_, index) => `P${index}`);
        const styles = stylesOf(names.map((name) => style(name, undefined)).join(''), '');
        const look = () => {
            for (const name of names) styles.chain('paragraph', name);
        };
        expect(await countCalls(100_000, countOdfWork, look)).toBeGreaterThan(100 * 100);
        expect(await countCalls(100_000, countOdfWork, look)).toBeLessThan(100 * 20);
    });

    test('a chain of 20,000 parents is cut', () => {
        const chain = Array.from({ length: 20_000 }, (_, index) => style(`S${index}`, `S${index + 1}`)).join('');
        expect(stylesOf('', chain).chain('paragraph', 'S0').styles.length).toBeLessThan(100);
    });
});

test('a list level is found by its style and number', () => {
    const list = '<text:list-style style:name="L1"><text:list-level-style-bullet text:level="2"/></text:list-style>';
    const styles = stylesOf('', list);
    expect(styles.listLevel('L1', 2)?.local).toBe('list-level-style-bullet');
    expect(styles.listLevel('L1', 1)).toBeUndefined();
    expect(styles.listLevel(undefined, 1)).toBeUndefined();
});

test('a number format is found by its name, the part’s own first and the headers’ last', () => {
    const format = (name: string, kind: string) => `<number:${kind}-style style:name="${name}"/>`;
    const headers = ['N1', 'N2', 'N3'].map((name) => format(name, 'percentage')).join('');
    const styles = odfStyles(
        parsed(contentPart('', format('N1', 'date'))),
        parsed(stylesPart(format('N1', 'number') + format('N2', 'time'), headers)),
    );
    const kinds = ['N1', 'N2', 'N3'].map((name) => styles.dataStyle(name)?.local);
    expect(kinds).toEqual(['date-style', 'time-style', 'percentage-style']);
    expect(styles.dataStyle(undefined)).toBeUndefined();
});

test('equal looks share one automatic style', () => {
    const pool = stylePool();
    const bold = (name: string) => `<bold name="${name}"/>`;
    expect(pool.use('T', bold)).toBe('T1');
    expect(pool.use('T', (name) => `<italic name="${name}"/>`)).toBe('T2');
    expect(pool.use('P', (name) => `<left name="${name}"/>`)).toBe('P1');
    expect(pool.use('T', bold)).toBe('T1');
    expect(pool.xml()).toBe('<bold name="T1"/><italic name="T2"/><left name="P1"/>');
    // One for another part of the file names its styles apart.
    expect(stylePool('M').use('T', bold)).toBe('MT1');
});

describe('what a style names', () => {
    test('a drawing keeps the levels of its list in its own style, or in a parent', () => {
        const list = (bullet: string) =>
            `<style:graphic-properties><text:list-style><text:list-level-style-bullet text:level="2" text:bullet-char="${bullet}"/></text:list-style></style:graphic-properties>`;
        const outline = (name: string, parent: string, properties = '') =>
            style(name, parent, properties).replace('paragraph', 'presentation');
        const styles = stylesOf(
            outline('Own', 'Top', list('-')) + outline('Bare', 'Top'),
            outline('Top', '', list('*')),
        );
        const bulletOf = (name: string, level: number) => {
            const found = styles.chain('presentation', name).listLevel(level);
            return found && odfAttr(found, 'text:bullet-char');
        };
        expect([bulletOf('Own', 2), bulletOf('Bare', 2), bulletOf('Own', 1)]).toEqual(['-', '*', undefined]);
    });

    test('the numbering of the headings is one of the common styles', () => {
        const outline = (prefix: string) =>
            `<text:outline-style><text:outline-level-style text:level="2" style:num-prefix="${prefix}"/></text:outline-style>`;
        const prefixOf = (level: number, automatic: string, common: string) => {
            const found = stylesOf(automatic, common).outlineLevel(level);
            return found && odfAttr(found, 'style:num-prefix');
        };
        expect([prefixOf(2, '', outline('a')), prefixOf(1, '', outline('a')), prefixOf(2, outline('a'), '')]).toEqual([
            'a',
            undefined,
            undefined,
        ]);
    });

    test('a marker is found by its kind and name', () => {
        const styles = stylesOf('', '<draw:marker draw:name="A" svg:d="m0"/><draw:gradient draw:name="B"/>');
        expect(odfAttr(present(styles.drawing('draw:marker', 'A'), 'the marker'), 'svg:d')).toBe('m0');
        expect(styles.drawing('draw:marker', 'B')).toBeUndefined();
    });

    test('a font face is the first of its families Eigen has, and any other name is a family', () => {
        const face = `<office:font-face-decls><style:font-face style:name="Arial1" svg:font-family="Gone, 'JetBrains Mono', Inter"/></office:font-face-decls>`;
        const styles = odfStyles(parsed(contentPart('').replace('<office:body>', `${face}<office:body>`)), undefined);
        expect(['Arial1', 'Inter', 'Gone'].map(styles.bundledFont)).toEqual(['JetBrains Mono', 'Inter', undefined]);
    });

    test.each([
        ['roman', 'variable', 'Source Serif 4'],
        ['swiss', 'variable', 'Inter'],
        ['modern', 'fixed', 'JetBrains Mono'],
        ['system', 'fixed', 'JetBrains Mono'],
        // Word says roman for a font it doesn't know, with no pitch.
        ['roman', 'default', undefined],
        ['script', 'variable', undefined],
    ])('a font Eigen has no name for is taken by its kind, %s and %s', (generic, pitch, font) => {
        const face = `<office:font-face-decls><style:font-face style:name="Odd" svg:font-family="Odd" style:font-family-generic="${generic}" style:font-pitch="${pitch}"/></office:font-face-decls>`;
        const styles = odfStyles(parsed(contentPart('').replace('<office:body>', `${face}<office:body>`)), undefined);
        expect(styles.bundledFont('Odd')).toBe(font);
    });
});
