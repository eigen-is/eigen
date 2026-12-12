import { describe, expect, test } from 'bun:test';
import {
    chartColor,
    FLAT_CHART_LOOK,
    layoutChart,
    MAX_CHART_SPEC_BYTES,
    newChartSpecParts,
    readChartSpec,
    sampleChartSpec,
} from '../../../charts';
import { getFontFamily } from '../../../constants/fonts';
import { escapeXml } from '../../../core/xml';
import type { ChartLayout, ChartSpec, ChartType } from '../../../types/chart';
import { CHART_LOOK_FIELDS, CHART_SPEC_PART_KEYS } from '../../../types/chart';
import { parseFill, serializeFill, TRANSPARENT_FILL } from '../../../vector/fill';
import {
    baseDefaultsFor,
    ELEMENT_FIELDS,
    ELEMENT_KINDS,
    SLIDES_STYLE_DEFAULTS,
    VECTOR_STYLE_DEFAULTS,
} from '../../../vector/kinds';
import { svgTextLine } from '../../../vector/kinds/render-utils';
import { readElementFromFields } from '../../../vector/read-vector';
import type { VectorChartElement, VectorElement } from '../../../vector/types';
import { CORNERS } from '../../../vector/types';
import { chart, elementSvg, shape, textBox } from '../element-factories';

const specOf = (over: Partial<ChartSpec> = {}, type: ChartType = 'column'): ChartSpec => ({
    ...sampleChartSpec({ type, orientation: 'vertical' }),
    ...over,
});
const parts = (spec = specOf()) => newChartSpecParts(spec);

const RANGE_SPEC = specOf({
    data: {
        source: 'range',
        categories: { sheetId: 's1', row: [1, 4], column: [0, 0] },
        series: [
            {
                id: 's-1',
                name: 'Sales',
                values: { sheetId: 's1', row: [1, 4], column: [1, 1] },
            },
        ],
    },
});

function svgOf(el: VectorChartElement): string {
    return ELEMENT_KINDS.chart.render(el, {}).svg;
}

function readChart(record: Record<string, unknown>): VectorChartElement {
    const el = readElementFromFields(
        new Map(Object.entries({ id: 'c1', type: 'chart', width: 640, height: 400, ...record })),
    );
    if (el?.type !== 'chart') throw new Error('expected a chart');
    return el;
}

// The layout the painter should draw: the element's own fields are its look.
function layoutOf(el: VectorChartElement, spec: ChartSpec): ChartLayout {
    if (spec.data.source !== 'inline') throw new Error('expected inline data');
    return layoutChart({ id: el.id, spec, data: spec.data, width: el.width, height: el.height, look: el });
}

const textCount = (svg: string): number => svg.split('<text ').length - 1;

describe('chart read', () => {
    test('every part is a stored field of its own, and the one-string field is gone', () => {
        expect(ELEMENT_FIELDS).toEqual(expect.arrayContaining([...CHART_SPEC_PART_KEYS]));
        expect(ELEMENT_KINDS.chart.fields).toEqual(expect.arrayContaining([...CHART_SPEC_PART_KEYS]));
        expect(ELEMENT_FIELDS).not.toContain('chart');
    });

    test('a part that does not parse stays stored as it is and draws the placeholder', () => {
        const broken = '{"source":"inline","categories":';
        const el = readChart({ ...parts(), specData: broken });
        expect(el.specData).toBe(broken);
        const svg = svgOf(el);
        expect(svg).toContain('stroke-dasharray');
        expect(svg).toContain('This chart can&apos;t be shown');
        expect(textCount(svg)).toBe(1);
    });

    test('each part is kept byte for byte, unknown keys and key order included', () => {
        const title = '{"future":1,"text":"Light"}';
        expect(readChart({ ...parts(), specTitle: title }).specTitle).toBe(title);
    });

    test('the element holds the eight parts only: a ninth prefixed key is not read, whatever it holds', () => {
        const el = readChart({ ...parts(), specFuture: '{"a":1}', specOther: 42, future: '1' });
        expect(Object.keys(el).filter((key) => /^spec|future/.test(key))).toEqual([...CHART_SPEC_PART_KEYS]);
        const padded = readChart({ ...parts(), specFuture: ' '.repeat(MAX_CHART_SPEC_BYTES) });
        expect(CHART_SPEC_PART_KEYS.map((key) => padded[key])).toEqual(Object.values(parts()));
    });

    test('past the byte limit every part reads as empty, and so does a part that is no string', () => {
        const el = readChart({ ...parts(), specTitle: ' '.repeat(MAX_CHART_SPEC_BYTES) });
        expect(CHART_SPEC_PART_KEYS.map((key) => el[key])).toEqual(CHART_SPEC_PART_KEYS.map(() => ''));
        expect(readChart({ ...parts(), specChart: 42 }).specChart).toBe('');
    });

    test("the read never lists the element's keys, so a forged million cost nothing", () => {
        const fields = new Map<string, unknown>(Object.entries({ id: 'c1', type: 'chart', ...parts() }));
        let listed = 0;
        const el = readElementFromFields({
            get: (key: string) => fields.get(key),
            *keys() {
                listed += 1;
                yield* fields.keys();
            },
        });
        expect(listed).toBe(0);
        expect(el?.type === 'chart' && CHART_SPEC_PART_KEYS.map((key) => el[key])).toEqual(Object.values(parts()));
    });

    test('the look goes through the chart look reader; the font is the spec’s, not a field', () => {
        const el = readChart({ ...parts(), fontFamily: 'Inter', color: 'url(#x)', fill: 'nope', axisWidth: -3 });
        expect(el.color).toBe(FLAT_CHART_LOOK.color);
        expect(el.fill).toBe(serializeFill(TRANSPARENT_FILL));
        expect(el.axisWidth).toBe(0);
        expect('fontFamily' in el).toBe(false);
        expect(ELEMENT_KINDS.chart.fields).not.toContain('fontFamily');
    });

    test('a chart that stores no look reads flat', () => {
        const el = readChart(parts());
        expect(Object.fromEntries(CHART_LOOK_FIELDS.map((field) => [field, el[field]]))).toEqual(FLAT_CHART_LOOK);
    });

    test('every look field is a default of the chart kind, so the canvas writes it', () => {
        const style = VECTOR_STYLE_DEFAULTS;
        const defaults = { ...baseDefaultsFor('chart', style), ...ELEMENT_KINDS.chart.defaults(style) };
        expect(Object.keys(defaults)).toEqual(expect.arrayContaining([...CHART_LOOK_FIELDS]));
    });

    test('a new chart is the column sample in the host font', () => {
        const el = chart({ id: 'c1' });
        expect(readChartSpec(el).spec).toEqual(
            sampleChartSpec({ type: 'column', orientation: 'vertical' }, 'Excalifont'),
        );
        const slide = ELEMENT_KINDS.chart.defaults(SLIDES_STYLE_DEFAULTS);
        expect(readChartSpec(slide).spec?.chart.fontFamily).toBe(SLIDES_STYLE_DEFAULTS.fontFamily);
        expect(readChartSpec(ELEMENT_KINDS.chart.defaults(VECTOR_STYLE_DEFAULTS)).spec?.chart.fontFamily).toBe(
            'Excalifont',
        );
    });

    test.each([
        ['Vector', VECTOR_STYLE_DEFAULTS, 'cross-hatch'],
        ['Slides', SLIDES_STYLE_DEFAULTS, 'solid'],
    ] as const)('a new %s chart takes the host look, background and border off', (_, style, hatch) => {
        const look = { ...baseDefaultsFor('chart', style), ...ELEMENT_KINDS.chart.defaults(style) };
        expect(look).toMatchObject({
            fill: serializeFill(TRANSPARENT_FILL),
            strokeColor: 'transparent',
            strokeStyle: 'solid',
            corners: style.corners,
            roughness: style.roughness,
            color: style.color,
            axisColor: style.strokeColor,
            axisWidth: style.strokeWidth,
            axisStyle: 'solid',
            seriesFillStyle: hatch,
            seriesStrokeWidth: style.strokeWidth,
        });
    });

    test('its outline rounds with its corners, as a rectangle does', () => {
        const box = { x: 0, y: 0, width: 640, height: 400 };
        for (const corners of CORNERS) {
            const el = chart({ id: 'c1', ...box, corners });
            const rect = shape({ id: 'r1', type: 'rectangle', ...box, corners });
            expect(ELEMENT_KINDS.chart.outline(el, 0)).toEqual(ELEMENT_KINDS.rectangle.outline(rect, 0));
        }
        expect(ELEMENT_KINDS.chart.outline(chart({ id: 'c1', ...box, corners: 'curved' }), 0)).not.toEqual(
            ELEMENT_KINDS.chart.outline(chart({ id: 'c1', ...box, corners: 'straight' }), 0),
        );
    });
});

describe('chart placeholder', () => {
    test('range data draws the placeholder, since a canvas has no sheet to read', () => {
        const svg = svgOf(chart({ id: 'c1' }, RANGE_SPEC));
        expect(svg).toContain('This chart can&apos;t be shown');
        expect(textCount(svg)).toBe(1);
        expect(svg).not.toContain('Sales');
    });

    test('an element with only the one-string chart field draws the placeholder', () => {
        const el = readChart({ chart: JSON.stringify(specOf()) });
        expect(CHART_SPEC_PART_KEYS.map((key) => el[key])).toEqual(CHART_SPEC_PART_KEYS.map(() => ''));
        expect('chart' in el).toBe(false);
        const svg = svgOf(el);
        expect(svg).toContain('This chart can&apos;t be shown');
        expect(textCount(svg)).toBe(1);
        expect(ELEMENT_KINDS.chart.searchText(el)).toBe('');
    });

    test('the message fits the box or is left out', () => {
        const narrow = svgOf(chart({ id: 'c1', specData: '', width: 90, height: 60 }));
        expect(narrow).toContain('…');
        const tiny = svgOf(chart({ id: 'c1', specData: '', width: 4, height: 4 }));
        expect(textCount(tiny)).toBe(0);
        expect(tiny).toContain('stroke-dasharray');
    });
});

describe('chart painter', () => {
    test('each shape draws exactly as the same element would on the canvas', () => {
        const el = chart({ id: 'c1' });
        const out = layoutOf(el, sampleChartSpec({ type: 'column', orientation: 'vertical' }, 'Excalifont'));
        const svg = svgOf(el);
        expect(out.shapes.filter((shape) => shape.type === 'rectangle').length).toBeGreaterThan(4);
        for (const shape of out.shapes) expect([shape.id, svg.includes(elementSvg(shape))]).toEqual([shape.id, true]);
    });

    test('the labels are SVG text, one per layout label', () => {
        const sample = sampleChartSpec({ type: 'column', orientation: 'vertical' });
        const spec = { ...sample, axes: { ...sample.axes, y: { ...sample.axes.y, title: { text: 'Points' } } } };
        const el = chart({ id: 'c1' }, spec);
        const { labels } = layoutOf(el, spec);
        const svg = svgOf(el);
        expect(textCount(svg)).toBe(labels.length);
        for (const label of labels) expect([label.text, svg.includes(svgTextLine(label))]).toEqual([label.text, true]);
        expect(svg).not.toContain('foreignObject');
    });

    test('a label line sits on its baseline, bold at 600, turned about its top', () => {
        const line = svgTextLine({
            text: 'Title',
            x: 100,
            y: 10,
            anchor: 'end',
            fontFamily: 'Inter',
            fontSize: 20,
            bold: true,
            color: '#123456',
            rotate: -90,
        });
        expect(line).toBe(
            `<text x="100" y="29.38" transform="rotate(-90 100 10)" font-family="${escapeXml(getFontFamily('Inter'))}" font-size="20px" font-weight="600" fill="#123456" text-anchor="end" style="white-space: pre;">Title</text>`,
        );
    });

    test('every label draws in the spec font', () => {
        const svg = svgOf(
            chart({ id: 'c1' }, sampleChartSpec({ type: 'column', orientation: 'vertical' }, 'JetBrains Mono')),
        );
        const fonts = new Set(Array.from(svg.matchAll(/font-family="([^"]*)"/g), (m) => m[1]));
        expect(fonts).toEqual(new Set([escapeXml(getFontFamily('JetBrains Mono'))]));
    });

    test('label text is escaped', () => {
        const svg = svgOf(chart({ id: 'c1' }, specOf({ title: { text: 'A < B & "C"' } })));
        expect(svg).toContain('A &lt; B &amp; &quot;C&quot;');
        expect(svg).not.toContain('A < B');
    });

    test('the same element draws the same SVG', () => {
        const el = chart({ id: 'c1' });
        expect(svgOf({ ...el })).toBe(svgOf(el));
    });

    test('the chart opacity rides its layer; the gridlines keep their own', () => {
        const el = chart({ id: 'c1', opacity: 40 });
        const svg = svgOf(el);
        expect(svg).toContain('opacity="0.2"');
        expect(svg).not.toContain('opacity="0.4"');
        expect(elementSvg(el).split('opacity="0.4"')).toHaveLength(2);
    });

    test('the series fill style hatches the bars and the slices', () => {
        for (const type of ['column', 'pie'] as const) {
            const el = chart({ id: 'c1', seriesFillStyle: 'hachure' }, specOf({}, type));
            const marks = layoutOf(el, sampleChartSpec({ type, orientation: 'vertical' })).shapes.filter(
                (shape) => shape.id.includes(':bar:') || shape.id.includes(':slice:'),
            );
            expect(marks.length).toBeGreaterThan(3);
            const svg = svgOf(el);
            for (const mark of marks) {
                expect('fill' in mark && parseFill(mark.fill).style).toBe('hachure');
                expect(svg).toContain(elementSvg(mark));
            }
            // a hachure fill is drawn as stroked sketch lines in the mark's color, never a filled path
            expect(svg).toContain(`stroke="${chartColor(0)}" stroke-width="1" fill="none"`);
        }
    });

    test('a gradient background keeps an id of its own', () => {
        const fill = serializeFill({ type: 'gradient', from: '#ffffff', to: '#dbe7ff', angle: 90, style: 'solid' });
        expect(svgOf(chart({ id: 'c1', fill }))).toContain('id="fill-c1_3a_background"');
    });
});

describe('chart text', () => {
    test('searchText is the title, axis titles, series names and categories', () => {
        expect(ELEMENT_KINDS.chart.searchText(chart({ id: 'c1' })).split('\n')).toEqual([
            "Where a star's light goes",
            'Wavelength (nm)',
            'Share of light, 300–1000 nm (%)',
            'Sun',
            'Bulb (incandescent)',
            'Hot star',
            '300–400',
            '400–500',
            '500–600',
            '600–700',
            '700–800',
            '800–900',
            '900–1000',
        ]);
        expect(ELEMENT_KINDS.chart.searchText(chart({ id: 'c1', specData: 'nope' }))).toBe('');
        expect(ELEMENT_KINDS.chart.searchText(chart({ id: 'c1' }, RANGE_SPEC))).toBe(
            "Where a star's light goes\nWavelength (nm)\nShare of light, 300–1000 nm (%)\nSales",
        );
    });

    test('a chart draws its labels in the font of its spec, and none for a placeholder', () => {
        const serif = chart(
            { id: 'c1' },
            sampleChartSpec({ type: 'column', orientation: 'vertical' }, 'Source Serif 4'),
        );
        const families = (el: VectorElement) => new Set(ELEMENT_KINDS[el.type].fontRuns(el).map((run) => run.family));
        expect(families(serif)).toEqual(new Set(['Source Serif 4']));
        expect(families(chart({ id: 'c2', specData: 'nope' }))).toEqual(new Set());
        expect(families(chart({ id: 'c3' }, RANGE_SPEC))).toEqual(new Set());
        expect(families(textBox({ id: 't1', html: '<p>Hi</p>', fontFamily: 'JetBrains Mono' }))).toEqual(
            new Set(['JetBrains Mono']),
        );
    });
});
