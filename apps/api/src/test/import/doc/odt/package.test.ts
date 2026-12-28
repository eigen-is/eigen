import { describe, expect, test } from 'bun:test';
import type { BandRoot } from '@workspace/lib/docs/eigendoc';
import { DEFAULT_PAGE_SETUP } from '@workspace/lib/docs/eigendoc';
import type { OdtParts } from '../../../fixtures/odf';
import { readParts, shapeOf } from '../../../fixtures/odf';

// Which page of an odt the doc takes, its paper, its margins and the headers and footers that print on it.

const A4 = 'fo:page-width="21cm" fo:page-height="29.7cm" fo:margin="2cm"';
const layout = (name: string, properties = A4, header = '', footer = '') =>
    `<style:page-layout style:name="${name}"><style:page-layout-properties ${properties}/><style:header-style>${header}</style:header-style><style:footer-style>${footer}</style:footer-style></style:page-layout>`;
const height = (attributes: string) => `<style:header-footer-properties ${attributes}/>`;
const master = (name: string, page: string, inside = '', next = '') =>
    `<style:master-page style:name="${name}" style:page-layout-name="${page}"${next && ` style:next-style-name="${next}"`}>${inside}</style:master-page>`;
const band = (name: string, text = name) => `<style:${name}><text:p>${text}</text:p></style:${name}>`;
// A paragraph, or a heading or table, that starts a page of the named master page.
const start = (master: string, family = 'paragraph') =>
    `<style:style style:name="to ${master}" style:family="${family}" style:master-page-name="${master}"/>`;
const on = (master: string) => `<text:p text:style-name="to ${master}">a</text:p>`;

function pageOf(parts: OdtParts) {
    const { page, bands, warnings } = readParts(parts);
    const texts = Object.entries(bands).map(([root, band]) => [root, shapeOf(band.toJSON())]);
    return { page, bands: Object.fromEntries(texts), warnings };
}

describe('the page', () => {
    // [paper, top, right, bottom, left, header, footer], in mm.
    test.each<[string, string, string, string, number[]]>([
        ['a margin for all sides', A4, '', '', [210, 297, 20, 20, 20, 20, 12.7, 12.7]],
        [
            'landscape with four margins',
            'fo:page-width="11in" fo:page-height="8.5in" fo:margin-top="1in" fo:margin-right="2in" fo:margin-bottom="0.5in" fo:margin-left="1.5in"',
            '',
            '',
            [279.4, 215.9, 25.4, 50.8, 12.7, 38.1, 12.7, 12.7],
        ],
        [
            "a header's height, from its distance to the edge down to the text",
            A4,
            height('fo:min-height="1cm" fo:margin-bottom="0.9cm" style:dynamic-spacing="true"'),
            height('svg:height="0.5cm"'),
            [210, 297, 30, 20, 25, 20, 20, 20],
        ],
        [
            "LibreOffice's own, no height and a space below a line of text",
            A4,
            height('fo:min-height="0cm" fo:margin-bottom="0.5cm"'),
            '',
            [210, 297, 20 + 5 + (14 * 25.4) / 72, 20, 20, 20, 20, 12.7],
        ],
        [
            "a header past the text, as Word writes one, which leaves the text's margin",
            A4,
            height('fo:min-height="-0.5cm" style:dynamic-spacing="true"'),
            '',
            [210, 297, 15, 20, 20, 20, 15, 12.7],
        ],
        [
            'a border and its padding, which are margin to the text',
            `${A4} fo:border-left="5mm solid #532A45" fo:padding="1cm" fo:border-right="none"`,
            '',
            '',
            [210, 297, 30, 30, 30, 35, 12.7, 12.7],
        ],
    ])('%s', (_name, properties, header, footer, expected) => {
        const { page } = readParts({
            layouts: layout('A', properties, header, footer),
            masters: master('Standard', 'A'),
            body: '<text:p>a</text:p>',
        });
        const { margin } = page;
        const lengths = [page.width, page.height, margin.top, margin.right, margin.bottom, margin.left];
        for (const [index, length] of [...lengths, page.headerDistance, page.footerDistance].entries())
            expect(length).toBeCloseTo(expected[index] ?? 0, 2);
    });

    test('is the default of a file that states none', () => {
        const { page, bands } = readParts({ body: '<text:p>a</text:p>' });
        expect([page, bands]).toEqual([DEFAULT_PAGE_SETUP, {}]);
    });

    test.each([
        ['in the web view', 'ooo:view-settings', 'true', true],
        ['in pages', 'ooo:view-settings', 'false', false],
        ['with the setting elsewhere', 'ooo:configuration-settings', 'true', false],
    ])('is none for a file saved %s', (_name, set, value, pageless) => {
        const item = `<config:config-item config:name="InBrowseMode" config:type="boolean">${value}</config:config-item>`;
        const settings = `<config:config-item-set config:name="${set}">${item}</config:config-item-set>`;
        expect(readParts({ settings }).page.pageless).toBe(pageless);
    });

    test('is the last one the text names, and pages of another paper or margin are counted', () => {
        const parts = {
            layouts: `${layout('A')}${layout('Wide', `${A4} fo:margin-left="3cm"`)}${layout('Same', 'fo:page-width="210.02mm" fo:page-height="297mm" fo:margin="2cm"')}`,
            masters: `${master('Standard', 'A', band('header', 'one'))}${master('B', 'Wide', band('header', 'two'))}${master('C', 'Same', band('header', 'three'))}`,
            automatic: `${start('B', 'table')}${start('C')}${start('gone')}`,
        };
        const table =
            '<table:table table:style-name="to B"><table:table-column/><table:table-row><table:table-cell/></table:table-row></table:table>';
        const list = `<text:list><text:list-item>${on('C')}</text:list-item></text:list>`;
        const lost = [{ code: 'section-pages-dropped', count: 1 }];
        expect(pageOf({ ...parts, body: `<text:p>a</text:p>${table}${list}${on('gone')}` })).toMatchObject({
            bands: { header: 'p[three]' },
            warnings: lost,
        });
        const last = pageOf({ ...parts, body: `<text:p>a</text:p>${table}` });
        expect(last).toMatchObject({ bands: { header: 'p[two]' }, warnings: lost });
        expect(last.page.margin.left).toBeCloseTo(30, 2);
        // A deleted text names no page.
        const deleted = `<text:tracked-changes><text:changed-region><text:deletion>${on('B')}</text:deletion></text:changed-region></text:tracked-changes>`;
        expect(pageOf({ ...parts, body: `${deleted}<text:p>a</text:p>` })).toMatchObject({
            bands: { header: 'p[one]' },
            warnings: [{ code: 'deletions-accepted', count: 1 }],
        });
    });
});

describe('the headers and footers', () => {
    type Case = [
        name: string,
        masters: string,
        bands: Partial<Record<BandRoot, string>>,
        first: boolean,
        lost: string[],
    ];
    test.each<Case>([
        [
            'on every page',
            master('Standard', 'A', `${band('header')}${band('footer')}`),
            { header: 'p[header]', footer: 'p[footer]' },
            false,
            [],
        ],
        [
            "page 1's own",
            master('Standard', 'A', `${band('header')}${band('header-first', 'one')}`),
            { header: 'p[header]', headerFirst: 'p[one]' },
            true,
            [],
        ],
        [
            "page 1's own under LibreOffice's older name",
            master('Standard', 'A', `${band('header')}<loext:header-first><text:p>one</text:p></loext:header-first>`),
            { header: 'p[header]', headerFirst: 'p[one]' },
            true,
            [],
        ],
        [
            "page 1's own footer, beside the header it shares",
            master('Standard', 'A', `${band('header')}${band('footer')}${band('footer-first', 'one')}`),
            { header: 'p[header]', footer: 'p[footer]', headerFirst: 'p[header]', footerFirst: 'p[one]' },
            true,
            [],
        ],
        [
            'an empty one on page 1',
            master('Standard', 'A', `${band('header')}<style:header-first><text:p/></style:header-first>`),
            { header: 'p[header]' },
            true,
            [],
        ],
        [
            "page 1's own that the file hides",
            master(
                'Standard',
                'A',
                `${band('header')}<style:header-first style:display="false"><text:p>one</text:p></style:header-first>`,
            ),
            { header: 'p[header]' },
            false,
            [],
        ],
        [
            'a first page style that another follows',
            `${master('Standard', 'A', band('footer', 'one'), 'Rest')}${master('Rest', 'A', `${band('header')}${band('footer')}`)}`,
            { header: 'p[header]', footer: 'p[footer]', footerFirst: 'p[one]' },
            true,
            [],
        ],
        [
            'a first page style where neither has any',
            `${master('Standard', 'A', '', 'Rest')}${master('Rest', 'A')}`,
            {},
            false,
            [],
        ],
        [
            'left pages of their own',
            master('Standard', 'A', `${band('header')}${band('header-left', 'left')}`),
            { header: 'p[header]' },
            false,
            ['even-bands-dropped'],
        ],
        [
            'page styles that follow each other, which are the odd and the even pages',
            `${master('Standard', 'A', band('header', 'odd'), 'Left')}${master('Left', 'A', band('header', 'even'), 'Standard')}`,
            { header: 'p[odd]' },
            false,
            ['even-bands-dropped'],
        ],
        [
            'a page style that follows itself',
            master('Standard', 'A', band('header'), 'Standard'),
            { header: 'p[header]' },
            false,
            [],
        ],
    ])('%s', (_name, masters, bands, first, lost) => {
        const read = pageOf({ layouts: layout('A'), masters, body: '<text:p>a</text:p>' });
        expect(read.bands).toEqual(bands);
        expect(read.page.differentFirstPage).toBe(first);
        expect(read.warnings.map(({ code }) => String(code))).toEqual(lost);
    });
});
