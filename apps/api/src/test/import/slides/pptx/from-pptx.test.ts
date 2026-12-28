import { describe, expect, test } from 'bun:test';
import { MAX_SLIDE_SIDE, MIN_SLIDE_SIDE, slideFontSize, slidePtToPx } from '@workspace/lib/vector';
import { readSlidesUpdate } from '../../../../lib/document/slides';
import { toTransferableBuffer } from '../../../../lib/document/transform/protocol';
import { MAX_MEDIA_PARTS } from '../../../../lib/import/media';
import { MAX_DECK_WEIGHT, MAX_ELEMENTS } from '../../../../lib/import/slides/elements';
import { MAX_PPTX_WORK, readPptx } from '../../../../lib/import/slides/pptx/from-pptx';
import { importToSlidesUpdate } from '../../../../lib/import/slides/transform';
import {
    box,
    buildPptx,
    NS,
    PIXEL_PNG,
    para,
    pic,
    pptxParts,
    rel,
    solid,
    sp,
    xfrm,
    zipParts,
} from '../../../fixtures/pptx';
import { refusal } from '../../../fixtures/refusal';

const MAX_SLIDES = 500;

// The reader's output and the limits a hostile pptx meets before the work they bound.

const OPTIONS = { maxMediaBytes: 35 * 1024 * 1024 };
const TOO_LARGE = 'This presentation is too large to import';

describe('a deck read', () => {
    test("is one slide per slide part, named by its title, with the file's page", () => {
        const deck = readPptx(
            buildPptx({
                sldSz: '<p:sldSz cx="9144000" cy="6858000"/>',
                slides: [
                    { shapes: sp({ ph: '<p:ph type="title"/>', xfrm: box(0, 0, 10, 10), text: para('Intro') }) },
                    {},
                ],
            }),
            OPTIONS,
        );
        expect(deck.slides.map((slide) => slide.name)).toEqual(['Intro', '']);
        expect(deck.page).toEqual({ slideWidth: 720, slideHeight: 540 });
    });

    // Google's 10 in and PowerPoint's 13.33 in widescreen: the deck keeps the file's width, so the title shows 44 pt,
    // and its stored px is 44 pt's to the bit, not 44 × 12,700 EMU at the frame's px per EMU.
    test.each([
        ['9144000', '5143500', 720, 405],
        ['12192000', '6858000', 960, 540],
        ['7560000', '10692000', 7_560_000 / 12_700, 10_692_000 / 12_700],
    ])('a %s by %s EMU deck keeps its page, and a 44 pt title imports as 44 pt', (cx, cy, slideWidth, slideHeight) => {
        const deck = readPptx(
            buildPptx({
                sldSz: `<p:sldSz cx="${cx}" cy="${cy}"/>`,
                slides: [{ shapes: sp({ xfrm: box(0, 0, 900, 100), text: para('Title', ' sz="4400"') }) }],
            }),
            OPTIONS,
        );
        expect(deck.page).toEqual({ slideWidth, slideHeight });
        const fontSize = Number(deck.slides[0].elements[0].fontSize);
        expect(fontSize).toBe(slidePtToPx(44, slideWidth));
        expect(slideFontSize(fontSize, slideWidth)).toBe(44);
    });

    test("a size between half points snaps to the deck's grid, an Import's at the open deck's width", () => {
        const pptx = buildPptx({
            sldSz: '<p:sldSz cx="9144000" cy="5143500"/>',
            slides: [{ shapes: sp({ xfrm: box(0, 0, 900, 100), text: para('Title', ' sz="1033"') }) }],
        });
        expect(readPptx(pptx, OPTIONS).slides[0].elements[0].fontSize).toBe(slidePtToPx(10.5, 720));
        // Into a 13.33 in deck the 10 in slide scales up by a third: 10.33 pt reads 13.77, snapped to 14.
        const imported = readPptx(pptx, { ...OPTIONS, deck: { slideWidth: 960, slideHeight: 540 } });
        expect(imported.slides[0].elements[0].fontSize).toBe(slidePtToPx(14, 960));
    });

    // 11 pt scales to 14.67 pt in the 13.33 in deck: 14.5 on its grid, where the file's 10 in grid keeps 11 pt's px.
    test("an inserting Import… snaps on the open deck's grid, not the file's", () => {
        const pptx = buildPptx({
            sldSz: '<p:sldSz cx="9144000" cy="5143500"/>',
            slides: [{ shapes: sp({ xfrm: box(0, 0, 900, 100), text: para('Title', ' sz="1100"') }) }],
        });
        const imported = readPptx(pptx, { ...OPTIONS, deck: { slideWidth: 960, slideHeight: 540 } });
        expect(imported.slides[0].elements[0].fontSize).toBe(slidePtToPx(14.5, 960));
    });

    test.each([
        ['a file with no page is 4:3', '', 720, 540],
        ['a side that is none is that of 4:3', '<p:sldSz cx="12192000" cy="0"/>', 960, 540],
        ['a page as large as one can be is kept', '<p:sldSz cx="36576000" cy="51206400"/>', 2880, MAX_SLIDE_SIDE],
        ['a larger one is made smaller as a whole', '<p:sldSz cx="51206400" cy="102412800"/>', 2016, MAX_SLIDE_SIDE],
        ['a smaller one larger', '<p:sldSz cx="914400" cy="457200"/>', 144, MIN_SLIDE_SIDE],
    ])('%s', (_name, sldSz, slideWidth, slideHeight) => {
        const { page } = readPptx(buildPptx({ sldSz, slides: [{}] }), OPTIONS);
        expect(page).toEqual({ slideWidth, slideHeight });
    });

    test("a page too large for a deck keeps a shape at its foot, and text on the smaller page's grid", () => {
        const shapes = sp({ xfrm: xfrm(0, 81_930_240, 51_206_400, 20_482_560), text: para('Foot', ' sz="10100"') });
        const pptx = buildPptx({ sldSz: '<p:sldSz cx="51206400" cy="102412800"/>', slides: [{ shapes }] });
        const [foot] = readPptx(pptx, OPTIONS).slides[0].elements;
        expect([foot.x, foot.y, foot.width, foot.height]).toEqual([0, 3072, 1920, 768]);
        expect(foot.fontSize).toBe(slidePtToPx(50.5, 2016));
        // Into an open deck the slide is fitted whole, at its own size.
        const deck = { slideWidth: 2016, slideHeight: 2016 };
        const [inserted] = readPptx(pptx, { ...OPTIONS, deck }).slides[0].elements;
        expect([inserted.x, inserted.y, inserted.width, inserted.height]).toEqual([480, 1536, 960, 384]);
    });

    test.each([
        ['endless', '1e999', '6858000'],
        ['nearly endless', '1e308', '1'],
        ['nearly nothing', '1e-320', '1e308'],
    ])('a side that is %s still makes a deck with its slides', (_name, cx, cy) => {
        const pptx = buildPptx({
            sldSz: `<p:sldSz cx="${cx}" cy="${cy}"/>`,
            slides: [{ shapes: sp({ xfrm: box(0, 0, 10, 10), text: para('Hi', ' sz="4400"') }) }],
        });
        const { update } = importToSlidesUpdate(toTransferableBuffer(pptx), { sourceFormat: 'pptx', ...OPTIONS });
        const { meta, frames, elements } = readSlidesUpdate(new Uint8Array(update));
        for (const side of [meta.slideWidth, meta.slideHeight]) {
            expect(side).toBeGreaterThanOrEqual(MIN_SLIDE_SIDE);
            expect(side).toBeLessThanOrEqual(MAX_SLIDE_SIDE);
        }
        expect(frames).toHaveLength(1);
        for (const { x, y, width, height } of elements) expect([x, y, width, height].every(Number.isFinite)).toBe(true);
    });

    test('names its pictures under a prefix of its own, so a second import into the deck overwrites none', () => {
        const pptx = buildPptx({
            slides: [
                {
                    shapes: pic({ xfrm: box(0, 0, 10, 10), embed: 'rId2' }),
                    rels: rel('rId2', 'image', '../media/image1.png'),
                },
            ],
            files: { 'ppt/media/image1.png': PIXEL_PNG },
        });
        const [first, second] = [readPptx(pptx, OPTIONS), readPptx(pptx, OPTIONS)];
        expect(first.media[0].name).toMatch(/^pptx-[0-9a-f-]{36}-image-1\.png$/);
        expect(first.media[0].name).not.toBe(second.media[0].name);
    });
});

describe('limits', () => {
    const refusalOf = (bytes: Uint8Array, options = OPTIONS) => refusal(() => readPptx(bytes, options));
    const filled = sp({ xfrm: box(0, 0, 1, 1), spPr: solid('FF0000') });

    test(`more than ${MAX_SLIDES} slides is refused before a slide is read`, () => {
        const ids = (count: number) =>
            Array.from({ length: count }, (_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 10}"/>`).join('');
        const presentation = (count: number) =>
            `<p:presentation ${NS}><p:sldIdLst>${ids(count)}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`;
        expect(refusalOf(buildPptx({ slides: [{}], presentation: presentation(MAX_SLIDES + 1) }))).toEqual([
            413,
            TOO_LARGE,
        ]);
        expect(refusalOf(buildPptx({ slides: [{}], presentation: presentation(MAX_SLIDES) }))).toBeUndefined();
    });

    test(`more than ${MAX_ELEMENTS} elements after the master's are copied is too large`, () => {
        // The master's 20 ellipses, each with its turned text on top, on each of 500 slides: 20,000.
        const master = sp({ xfrm: box(0, 0, 1, 1), geom: 'ellipse', spPr: solid('FF0000'), text: para('x') })
            .replace('<a:bodyPr/>', '<a:bodyPr vert="vert"/>')
            .repeat(20);
        const slides = Array.from({ length: 500 }, () => ({}));
        expect(refusalOf(buildPptx({ masters: [{ shapes: master }], slides }))).toBeUndefined();
        const more = Array.from({ length: 500 }, () => ({ shapes: filled }));
        expect(refusalOf(buildPptx({ masters: [{ shapes: master }], slides: more }))).toEqual([413, TOO_LARGE]);
    });

    test(`every child the walk visits, hidden and unknown ones too, is charged to ${MAX_PPTX_WORK} units of work`, () => {
        // A master of a twentieth of the budget is walked again for each slide whose clrMapOvr maps a color anew.
        const slots = ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'];
        const slides = (count: number) =>
            Array.from({ length: count }, (_, i) => ({
                after: `<p:clrMapOvr><a:overrideClrMapping bg1="${slots[i % 10]}" tx1="${slots[Math.floor(i / 10)]}" bg2="lt2"/></p:clrMapOvr>`,
            }));
        const hidden = '<p:sp><p:nvSpPr><p:cNvPr id="1" name="" hidden="1"/></p:nvSpPr></p:sp>';
        for (const child of [hidden, '<p:x/>']) {
            const master = child.repeat(MAX_PPTX_WORK / 20);
            expect(refusalOf(buildPptx({ masters: [{ shapes: master }], slides: slides(19) }))).toBeUndefined();
            expect(refusalOf(buildPptx({ masters: [{ shapes: master }], slides: slides(20) }))).toEqual([
                413,
                TOO_LARGE,
            ]);
        }
    });

    test(`past ${MAX_MEDIA_PARTS} pictures, or past the upload cap in bytes, a picture is a "Picture not imported" box, counted`, () => {
        const pictures = (count: number, options = OPTIONS) => {
            const parts = pptxParts({
                slides: [
                    {
                        shapes: Array.from({ length: count }, (_, i) =>
                            pic({ xfrm: box(0, 0, 1, 1), embed: `rId${i + 2}` }),
                        ).join(''),
                        rels: Array.from({ length: count }, (_, i) =>
                            rel(`rId${i + 2}`, 'image', `../media/image${i}.png`),
                        ).join(''),
                    },
                ],
            });
            for (let i = 0; i < count; i++) parts[`ppt/media/image${i}.png`] = PIXEL_PNG;
            const deck = readPptx(zipParts(parts), options);
            const types = deck.slides[0].elements.map((element) =>
                element.type === 'rectangle' && element.autoFit ? 'text' : element.type,
            );
            return {
                media: deck.media.length,
                images: types.filter((type) => type === 'image').length,
                boxes: types.filter((type) => type === 'text').length,
                warnings: deck.warnings,
            };
        };
        expect(pictures(MAX_MEDIA_PARTS + 1)).toEqual({
            media: MAX_MEDIA_PARTS,
            images: MAX_MEDIA_PARTS,
            boxes: 1,
            warnings: [{ code: 'images-dropped', count: 1 }],
        });
        expect(pictures(3, { ...OPTIONS, maxMediaBytes: PIXEL_PNG.length * 2 })).toEqual({
            media: 2,
            images: 2,
            boxes: 1,
            warnings: [{ code: 'images-dropped', count: 1 }],
        });
    });

    test(`the elements and their text are weighed against ${MAX_DECK_WEIGHT} as they are written`, () => {
        // A master's text, copied onto every slide: four 60,000-character boxes weigh 472 a slide, and its frame 1.
        const big = sp({ xfrm: box(0, 0, 1, 1), txBox: true, text: para('x'.repeat(60_000)) }).repeat(4);
        const slides = (count: number) => Array.from({ length: count }, () => ({}));
        expect(refusalOf(buildPptx({ masters: [{ shapes: big }], slides: slides(105) }))).toBeUndefined();
        expect(refusalOf(buildPptx({ masters: [{ shapes: big }], slides: slides(106) }))).toEqual([413, TOO_LARGE]);
        // Refused at the slide that passes the weight, before a later slide is read.
        const broken = buildPptx({
            masters: [{ shapes: big }],
            slides: slides(107),
            files: { 'ppt/slides/slide107.xml': '<p:sld' },
        });
        expect(refusalOf(broken)).toEqual([413, TOO_LARGE]);
    });

    test("a master's shapes and their text are read once and copied onto every slide, each slide's its own", () => {
        // 20,000 runs on each of 500 slides took seconds when every slide read them again, and are now past the budget.
        const master = sp({
            xfrm: box(0, 0, 1, 1),
            txBox: true,
            text: `<a:p>${'<a:r><a:t>x</a:t></a:r>'.repeat(20_000)}</a:p>`,
        });
        const pptx = buildPptx({ masters: [{ shapes: master }], slides: Array.from({ length: 500 }, () => ({})) });
        const deck = readPptx(pptx, OPTIONS);
        expect(deck.slides[499].elements).toEqual(deck.slides[0].elements);
        expect(deck.slides[499].elements[0]).not.toBe(deck.slides[0].elements[0]);
    });

    test(`more than ${MAX_PPTX_WORK} units of work is too large, a master's text charged by its characters for each color map`, () => {
        // A master's run of a tenth of the budget is read again on every slide whose clrMapOvr maps a color anew.
        const master = sp({
            xfrm: box(0, 0, 1, 1),
            txBox: true,
            text: `<a:p><a:r><a:t>${'x'.repeat(MAX_PPTX_WORK / 10)}</a:t></a:r></a:p>`,
        });
        const slots = ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'];
        const slides = (count: number) =>
            Array.from({ length: count }, (_, i) => ({
                after: `<p:clrMapOvr><a:overrideClrMapping bg1="${slots[i]}" tx1="dk1" bg2="lt2"/></p:clrMapOvr>`,
            }));
        const read = (count: number) => refusalOf(buildPptx({ masters: [{ shapes: master }], slides: slides(count) }));
        expect(read(9)).toBeUndefined();
        expect(read(10)).toEqual([413, TOO_LARGE]);
    });
});
