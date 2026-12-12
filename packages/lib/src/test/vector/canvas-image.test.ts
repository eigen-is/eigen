// The pure half of Download image: the elements it draws, what they are drawn on, which faces the file embeds and
// what the file is called. The browser half (layout, fetches) is packages/ui's canvas image writer.
import { describe, expect, test } from 'bun:test';
import { FLAT_CHART_LOOK, newChartSpecParts, readChartSpec, sampleChartSpec } from '../../charts';
import { buildChartClipboardItem } from '../../core/clipboard/clipboard';
import { canvasImageName, canvasImageScene, canvasImageSlices, chartImageName } from '../../vector/canvas-image';
import { solidFill } from '../../vector/fill';
import type { MeasuredRichText, MeasuredText } from '../../vector/rich-text-svg';
import { arrow, chart, shape, textBox } from './element-factories';

function measured(fontFamily: string, fontStyle = 'normal'): MeasuredText {
    return {
        style: {
            fontFamily,
            fontSize: 20,
            fontWeight: '400',
            fontStyle,
            fontVariantNumeric: 'normal',
            color: 'rgb(0, 0, 0)',
            opacity: 1,
            decoration: '',
            letterSpacing: 0,
        },
        ascent: 18,
        chars: [],
    };
}

function box(...texts: MeasuredText[]): MeasuredRichText {
    return { texts, rules: [], discs: [], justify: false };
}

describe('canvasImageScene', () => {
    test("the editor's own elements are what the image draws, read directly", () => {
        const scene = canvasImageScene([shape({ id: 'r', type: 'rectangle' }), chart({ id: 'c' })]);

        expect(scene.elements.map((el) => el.id)).toEqual(['r', 'c']);
        expect(scene.frames).toEqual([]);
    });

    // The paste reader stops at 10,000 records a forged wire claims; the editor's own drawing is no clipboard input.
    test('a drawing past the paste cap draws every element', () => {
        const elements = Array.from({ length: 10_001 }, (_, i) => shape({ id: `r${i}`, type: 'rectangle' }));

        expect(canvasImageScene(elements).elements).toHaveLength(10_001);
    });

    test('a chart another app copies draws as the one chart element a paste makes of it, at the origin', () => {
        const item = buildChartClipboardItem({
            chart: newChartSpecParts(sampleChartSpec({ type: 'column', orientation: 'vertical' })),
            box: { width: 480, height: 300 },
            look: { ...FLAT_CHART_LOOK, fill: solidFill('#ff0000'), strokeColor: '#00ff00', roughness: 2, seed: 7 },
        });
        if (!item) throw new Error('no chart item');

        const [el, ...rest] = canvasImageScene(item).elements;
        expect(rest).toEqual([]);
        expect(el).toMatchObject({
            type: 'chart',
            x: 0,
            y: 0,
            width: 480,
            height: 300,
            angle: 0,
            fill: solidFill('#ff0000'),
            strokeColor: '#00ff00',
            roughness: 2,
            seed: 7,
        });
        expect(readChartSpec(el).spec).toEqual(sampleChartSpec({ type: 'column', orientation: 'vertical' }));
    });

    test('a selection draws on nothing, whatever the drawing is on', () => {
        const scene = canvasImageScene([shape({ id: 'r', type: 'rectangle' }), chart({ id: 'c' })]);

        expect(scene.meta.background).toBe('transparent');
    });

    test('a single chart draws on white, as a chart in a doc or a sheet does', () => {
        expect(canvasImageScene([chart({ id: 'c' })]).meta.background).toBe('#ffffff');
        const item = buildChartClipboardItem({
            chart: newChartSpecParts(sampleChartSpec({ type: 'pie', orientation: 'vertical' })),
            box: { width: 9, height: 9 },
            look: FLAT_CHART_LOOK,
        });
        if (!item) throw new Error('no chart item');
        expect(canvasImageScene(item).meta.background).toBe('#ffffff');
    });

    test('the whole drawing draws on its own background', () => {
        expect(canvasImageScene([chart({ id: 'c' })], '#123456').meta.background).toBe('#123456');
        expect(canvasImageScene([shape({ id: 'r', type: 'rectangle' })], 'transparent').meta.background).toBe(
            'transparent',
        );
    });
});

describe('canvasImageName', () => {
    const titled = (title: string) =>
        chart(
            { id: 'c' },
            { ...sampleChartSpec({ type: 'column', orientation: 'horizontal' }), title: { text: title } },
        );

    test("a chart is named for its title, without the characters a file name can't hold", () => {
        expect(canvasImageName([titled('Q3: sales / costs?')], 'Plan')).toBe('Q3 sales costs');
        expect(
            chartImageName(
                newChartSpecParts({
                    ...sampleChartSpec({ type: 'column', orientation: 'horizontal' }),
                    title: { text: 'Light' },
                }),
            ),
        ).toBe('Light');
    });

    test('a chart without a title, or one that does not parse, is "Chart"', () => {
        expect(canvasImageName([titled('  ')], 'Plan')).toBe('Chart');
        expect(
            chartImageName({
                ...newChartSpecParts(sampleChartSpec({ type: 'column', orientation: 'horizontal' })),
                specData: '{',
            }),
        ).toBe('Chart');
    });

    test('anything else is a selection of the file', () => {
        expect(canvasImageName([titled('Light'), shape({ id: 'r', type: 'rectangle' })], 'Plan')).toBe(
            'Plan – selection',
        );
        expect(canvasImageName([shape({ id: 'r', type: 'rectangle' })], 'Plan')).toBe('Plan – selection');
    });
});

describe('canvasImageSlices', () => {
    const files = async (...args: Parameters<typeof canvasImageSlices>) =>
        (await canvasImageSlices(...args)).map((slice) => slice.file);
    const run = (fontFamily: string, text: string, fontStyle = 'normal'): MeasuredText => ({
        ...measured(fontFamily, fontStyle),
        chars: Array.from(text, (char) => ({ text: char, x: 0, y: 0, width: 10, height: 20 })),
    });

    test("a text box embeds the slices its measured runs touch, in each run's own family and style", async () => {
        const text = textBox({ id: 't', html: '<p><em>x</em></p>', fontFamily: 'Inter' });

        expect(await files([text], new Map([['t', box(run('"Source Serif 4", serif', 'x', 'italic'))]]))).toEqual([
            'source-serif/SourceSerif4-Variable-Italic.latin.woff2',
        ]);
        expect(await files([text], new Map([['t', box(run('Inter, sans-serif', 'é ő'))]]))).toEqual([
            'inter/Inter-Variable.latin-ext.woff2',
            'inter/Inter-Variable.latin.woff2',
        ]);
    });

    test('a family without an italic slants its upright slices, which are embedded', async () => {
        const text = textBox({ id: 't', html: '<p><em>x</em></p>', fontFamily: 'Excalifont' });

        expect(await files([text], new Map([['t', box(run('Excalifont', 'x', 'italic'))]]))).toEqual([
            'excalifont/Excalifont-Regular.all.woff2',
        ]);
    });

    test('an emoji or a Chinese character in a run embeds the fallback slice that draws it', async () => {
        const text = textBox({ id: 't', html: '<p>x</p>', fontFamily: 'Inter' });
        const picked = await canvasImageSlices([text], new Map([['t', box(run('Inter', 'a😀中', 'italic'))]]));

        expect(picked.map((slice) => `${slice.family} ${slice.style}`)).toEqual([
            'Inter italic',
            'Eigen Emoji normal',
            'Noto Sans SC normal',
        ]);
    });

    test("a label draws upright in its family, a chart's labels in its spec's font", async () => {
        expect(
            await files([arrow({ id: 'a', text: 'go', fontFamily: 'JetBrains Mono' }), chart({ id: 'c' })], new Map()),
        ).toEqual(['jetbrains-mono/JetBrainsMono-Variable.latin.woff2', 'excalifont/Excalifont-Regular.all.woff2']);
    });

    test('a drawing without text embeds no slice', async () => {
        expect(await canvasImageSlices([shape({ id: 'r', type: 'rectangle' })], new Map())).toEqual([]);
    });
});
