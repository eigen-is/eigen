import { describe, expect, test } from 'bun:test';
import { MAX_SLIDE_SIDE, slideExtent } from '@workspace/lib/vector';
import { importToSlidesUpdate } from '../../../../lib/import/slides/transform';
import { buildOdt } from '../../../fixtures/odf';
import { at, buildOdp, graphic, masterPage, p, page, readParts } from '../../../fixtures/odp';
import { PIXEL_PNG } from '../../../fixtures/pptx';
import { refusal } from '../../../fixtures/refusal';

const RED = graphic('Red', 'draw:fill="solid" draw:fill-color="#ff0000" draw:stroke="none"');
const TEXT = graphic('Text', 'draw:fill="none" draw:stroke="none"');
const pageStyle = (name: string, properties: string) =>
    `<style:style style:name="${name}" style:family="drawing-page"><style:drawing-page-properties ${properties}/></style:style>`;
const rect = (attributes = '') => `<draw:rect draw:style-name="Red" ${at(10, 10, 20, 20)} ${attributes}/>`;
const words = (inner: string, attributes = '') =>
    `<draw:frame draw:style-name="Text" ${at(10, 10, 200, 20)} ${attributes}><draw:text-box>${inner}</draw:text-box></draw:frame>`;
const noRepeat = (width: string, height: string) =>
    `style:repeat="no-repeat" draw:fill-image-width="${width}" draw:fill-image-height="${height}"`;
const htmlOf = (elements: { html?: string }[]) => elements.map(({ html }) => html);

describe('the slides', () => {
    test('come in order, by the names somebody gave them', () => {
        const { slides } = readParts({
            pages: ['Start', 'page2', 'Slide3', ''].map((name) => page('', `draw:name="${name}"`)).join(''),
        });
        expect(slides.map(({ name }) => name)).toEqual(['Start', '', '', '']);
    });

    test.each([
        ['16:9', 'fo:page-width="28cm" fo:page-height="15.75cm"', 793.7, 446.46, 1080],
        ['4:3', 'fo:page-width="10in" fo:page-height="7.5in"', 720, 540, 1440],
        ['A4 upright', 'fo:page-width="21cm" fo:page-height="29.7cm"', 595.28, 841.89, 2715.43],
        ['no size, which is 4:3', '', 793.7, 595.28, 1440],
        ['a size that is none', 'fo:page-width="0cm" fo:page-height="NaNcm"', 793.7, 595.28, 1440],
    ])('of %s make a deck of that page', (_name, size, slideWidth, slideHeight, height) => {
        const { page } = readParts({ size });
        expect(page.slideWidth).toBeCloseTo(slideWidth, 1);
        expect(page.slideHeight).toBeCloseTo(slideHeight, 1);
        expect(slideExtent(page).height).toBe(height);
    });

    // 85 by 200 cm, a roll-up banner, and a mile, the first with a side that a deck could take.
    test.each([
        ['a banner', 2409.45, 5669.29],
        ['a mile', 4_561_920, 4_561_920],
    ])('of %s are made smaller as a whole, and keep all that is on them', (_name, width, height) => {
        const { page, slides } = readParts({
            shapes: [0, 0.4, 0.8]
                .map((down) => `<draw:rect draw:style-name="Red" ${at(0, height * down, width, height / 5)}/>`)
                .join(''),
            automatic: RED,
            size: `fo:page-width="${width}pt" fo:page-height="${height}pt"`,
        });
        expect(page.slideHeight).toBeCloseTo(MAX_SLIDE_SIDE, 6);
        expect(page.slideWidth).toBeCloseTo((MAX_SLIDE_SIDE * width) / height, 6);
        const frame = slideExtent(page).height;
        expect(slides[0].elements).toMatchObject(
            [0, 0.4, 0.8].map((down) => ({
                x: 0,
                y: expect.closeTo(frame * down, 1),
                width: 1920,
                height: expect.closeTo(frame / 5, 1),
            })),
        );
    });

    test('in a deck that is open fill its frame', () => {
        const { slides } = readParts(
            {
                shapes: `<draw:rect draw:style-name="Red" ${at(0, 0, 960, 540)}/>`,
                automatic: RED,
            },
            { slideWidth: 720, slideHeight: 540 },
        );
        // Between bands, as 16:9 is wider than the frame.
        expect(slides[0].elements).toMatchObject([{ x: 0, y: 180, width: 1920, height: 1080 }]);
    });
});

describe('the background', () => {
    const automatic = pageStyle('Own', 'draw:fill="solid" draw:fill-color="#112233"');
    const masterAutomatic = pageStyle('Master', 'draw:fill="solid" draw:fill-color="#445566"');
    const masters = masterPage('', 'draw:style-name="Master"');

    test("is the page's own, or else its master's", () => {
        const { slides } = readParts({
            pages: page('', 'draw:style-name="Own"') + page(''),
            automatic,
            masterAutomatic,
            masters,
        });
        expect(slides.map(({ background }) => background)).toEqual([
            { type: 'solid', color: '#112233' },
            { type: 'solid', color: '#445566' },
        ]);
    });

    test('is a style named after the master where an old LibreOffice wrote one', () => {
        const common =
            '<style:style style:name="M-background" style:family="presentation"><style:graphic-properties draw:fill="solid" draw:fill-color="#778899"/></style:style>';
        expect(readParts({ common }).slides[0].background).toEqual({ type: 'solid', color: '#778899' });
    });

    test('of a master a slide hides is none', () => {
        const { slides } = readParts({
            pages: page('', 'draw:style-name="Own"'),
            automatic: pageStyle('Own', 'presentation:background-visible="false"'),
            masterAutomatic,
            masters,
        });
        expect(slides[0].background).toBeNull();
    });

    test('of a gradient is one at the angle the file says, and text without a color is read against its middle', () => {
        const { slides, warnings } = readParts({
            pages: page(words(p('Hi'))),
            automatic: TEXT,
            common: '<draw:gradient draw:name="g" draw:style="linear" draw:angle="30deg" draw:start-color="#112233" draw:end-color="#ffffff"/>',
            masterAutomatic: pageStyle('Master', 'draw:fill="gradient" draw:fill-gradient-name="g"'),
            masters,
        });
        expect(slides[0].background).toEqual({ type: 'gradient', from: '#112233', to: '#ffffff', angle: 150 });
        // White would do on the dark end alone.
        expect(slides[0].elements[0].color).toBe('#000000');
        expect(warnings).toEqual([]);
    });

    test.each([
        ['stretched', 'style:repeat="stretch"', 'cover', 0],
        ['tiled', 'draw:fill-image-width="1cm" draw:fill-image-height="1cm"', 'cover', 1],
        [
            'repeated, but as large as the slide',
            'draw:fill-image-width="1200pt" draw:fill-image-height="960pt"',
            'cover',
            0,
        ],
        ['as wide and high as the slide or more', noRepeat('960pt', '1200pt'), 'cover', 0],
        ['as wide as the slide alone', noRepeat('100%', '80%'), 'contain', 0],
        ['a small one in the middle', noRepeat('10pt', '10pt'), 'contain', 1],
    ] as const)('of a picture %s', (_name, placed, fit, count) => {
        const { slides, media, warnings } = readParts({
            pages: page('').repeat(2),
            common: '<draw:fill-image draw:name="i" xlink:href="Pictures/a.png"/>',
            masterAutomatic: pageStyle('Master', `draw:fill="bitmap" draw:fill-image-name="i" ${placed}`),
            masters,
            files: [{ name: 'Pictures/a.png', data: PIXEL_PNG }],
        });
        const [mediaName] = media.map(({ name }) => name);
        expect(slides.map(({ background }) => background)).toEqual([
            { type: 'image', mediaName, fit },
            { type: 'image', mediaName, fit },
        ]);
        expect(warnings).toEqual(count ? [{ code: 'fills-simplified', count }] : []);
    });

    test('of a picture the file lacks is none, and counted', () => {
        const { slides, warnings } = readParts({
            common: '<draw:fill-image draw:name="i" xlink:href="Pictures/a.png"/>',
            masterAutomatic: pageStyle('Master', 'draw:fill="bitmap" draw:fill-image-name="i"'),
            masters,
        });
        expect(slides[0].background).toBeNull();
        expect(warnings).toEqual([{ code: 'images-dropped', count: 1 }]);
    });

    test('of a hatch is its color, counted once however many slides show it', () => {
        const { slides, warnings } = readParts({
            pages: page('').repeat(3),
            common: '<draw:hatch draw:name="h" draw:color="#112233"/>',
            masterAutomatic: pageStyle('Master', 'draw:fill="hatch" draw:fill-hatch-name="h"'),
            masters,
        });
        expect(slides.map(({ background }) => background)).toEqual(
            Array.from({ length: 3 }, () => ({ type: 'solid', color: '#112233' })),
        );
        expect(warnings).toEqual([{ code: 'fills-simplified', count: 1 }]);
    });
});

describe('what a slide shows of its master', () => {
    const footer = words(p('<presentation:footer/>'), 'presentation:class="footer"');
    const number = words(p('Page <text:page-number/>'), 'presentation:class="page-number"');
    const prompt = words(p('Click to add a title'), 'presentation:class="title"');
    const masters = masterPage(rect() + prompt + footer + number);
    const shown = pageStyle('Shown', 'presentation:display-footer="true" presentation:display-page-number="true"');

    test('is its shapes beneath the slide, and never a prompt', () => {
        const { slides } = readParts({
            pages: page(words(p('Hi'))).repeat(2),
            automatic: TEXT,
            masterAutomatic: RED + TEXT,
            masters,
        });
        for (const { elements } of slides)
            expect(elements).toMatchObject([{ type: 'rectangle', x: 20 }, { html: '<p>Hi</p>' }]);
    });

    test('is a footer and a number where the slide asks for them, filled in for that slide', () => {
        const { slides } = readParts({
            pages: `<presentation:footer-decl presentation:name="f1">Annual  report</presentation:footer-decl>${page('', 'draw:style-name="Shown" presentation:use-footer-name="f1"')}${page('', 'draw:style-name="Shown"')}`,
            automatic: shown,
            masterAutomatic: RED + TEXT,
            masters,
        });
        expect(slides.map(({ elements }) => htmlOf(elements))).toEqual([
            [undefined, '<p>Annual  report</p>', '<p>Page 1</p>'],
            [undefined, '<p>Page 2</p>'],
        ]);
    });

    test('is a footer and no number where the slide says nothing of them', () => {
        const { slides } = readParts({
            pages: page(''),
            masterAutomatic: RED + TEXT,
            masters: masterPage(words(p('Annual report'), 'presentation:class="footer"') + number),
        });
        expect(htmlOf(slides[0].elements)).toEqual(['<p>Annual report</p>']);
    });

    test("is the slide's own words in any shape that has a field for them", () => {
        const decl = (kind: string, name: string) =>
            `<presentation:${kind}-decl presentation:name="${name}">${kind} ${name}</presentation:${kind}-decl>`;
        const { slides } = readParts({
            pages:
                ['a', 'b'].map((name) => decl('footer', name) + decl('date-time', name)).join('') +
                ['a', 'b']
                    .map((name) =>
                        page('', `presentation:use-footer-name="${name}" presentation:use-date-time-name="${name}"`),
                    )
                    .join(''),
            masterAutomatic: TEXT,
            masters: masterPage(words(p('<presentation:footer/>')) + words(p('<presentation:date-time/>'))),
        });
        expect(slides.map(({ elements }) => htmlOf(elements))).toEqual([
            ['<p>footer a</p>', '<p>date-time a</p>'],
            ['<p>footer b</p>', '<p>date-time b</p>'],
        ]);
    });

    test('is its words in the color that shows on that slide, as is the box for what is left out', () => {
        const table = `<draw:frame draw:style-name="Text" ${at(10, 50, 200, 20)}><table:table/></draw:frame>`;
        const ground = (name: string, color: string) => pageStyle(name, `draw:fill="solid" draw:fill-color="${color}"`);
        const { slides } = readParts({
            pages: ['Light', 'Dark', 'Light'].map((name) => page('', `draw:style-name="${name}"`)).join(''),
            automatic: ground('Light', '#eeeeee') + ground('Dark', '#000040'),
            masterAutomatic: TEXT,
            masters: masterPage(words(p('Hi')) + table),
        });
        expect(slides.map(({ elements }) => elements.map(({ color }) => color))).toEqual([
            ['#000000', '#000000'],
            ['#ffffff', '#ffffff'],
            ['#000000', '#000000'],
        ]);
    });

    test('is nothing where the slide hides it', () => {
        const { slides } = readParts({
            pages: page('', 'draw:style-name="Bare"'),
            automatic: pageStyle('Bare', 'presentation:background-objects-visible="false"'),
            masterAutomatic: RED,
            masters,
        });
        expect(slides[0].elements).toEqual([]);
    });
});

describe('what a slide show leaves out is not on the slide', () => {
    const layer = (name: string) => `<draw:layer draw:name="${name}" draw:display="none"/>`;
    const masters = `<draw:layer-set><draw:layer draw:name="layout"/></draw:layer-set><draw:layer-set>${layer('Hidden')}${layer('DrawnInSlideshow')}</draw:layer-set>${masterPage('')}`;

    test.each([
        ['a shape on a hidden layer', rect('draw:layer="Hidden"'), 0],
        ['a hidden shape', rect('drawooo:display="none"'), 0],
        ['a hidden group', `<draw:g draw:display="none">${rect()}</draw:g>`, 0],
        ['a shape on another layer', rect('draw:layer="layout"'), 1],
        ["a shape on LibreOffice's layer for a slide show", rect('draw:layer="DrawnInSlideshow"'), 1],
        ['a shape in a group on a hidden layer', `<draw:g draw:layer="Hidden">${rect()}</draw:g>`, 1],
        ['an empty placeholder that is painted', rect('presentation:placeholder="true"'), 1],
        ['one that is not', words('', 'presentation:placeholder="true"'), 0],
    ])('%s', (_name, shapes, shown) => {
        const { slides } = readParts({ shapes, automatic: RED + TEXT, masters });
        expect(slides[0].elements.length).toBe(shown);
    });
});

describe('a file that is no presentation is refused in words that say why', () => {
    test.each<[string, Uint8Array, string]>([
        ['no zip', Buffer.from('hello'), 'Not a valid odp file'],
        [
            'a text document',
            buildOdt({ body: '' }),
            'This file is an OpenDocument text document, not an OpenDocument presentation',
        ],
        [
            'one behind a password',
            buildOdp({
                manifest:
                    '<manifest:file-entry manifest:full-path="content.xml"><manifest:encryption-data/></manifest:file-entry>',
            }),
            'This presentation is password-protected. Remove the password in LibreOffice and import it again.',
        ],
    ])('%s', (_name, bytes, message) => {
        const read = () =>
            importToSlidesUpdate(new Uint8Array(bytes).buffer, { sourceFormat: 'odp', maxMediaBytes: 1_000_000 });
        expect(refusal(read)).toEqual([400, message]);
    });
});
