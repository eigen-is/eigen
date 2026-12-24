import { describe, expect, spyOn, test } from 'bun:test';
import { CHART_MESSAGES, chartColor, chartFontSize, layoutChart, sampleChartSpec } from '../../charts';
import * as tickModule from '../../charts/ticks';
import type { ChartData, ChartLabel, ChartLayout, ChartSeriesStyle, ChartSpec, ChartType } from '../../types/chart';
import { CHART_TYPES } from '../../types/chart';
import { isTransparentFill, parseFill } from '../../vector/fill';
import { getLineHeightPx } from '../../vector/font-metrics';
import { isClosedLinear } from '../../vector/geometry';
import { parsePoints } from '../../vector/points';
import type { VectorLinearElement, VectorRectangleElement } from '../../vector/types';
import type { AxisPatch, SpecPatch } from './layout-fixtures';
import {
    LOOK,
    labelBounds,
    labeled,
    layout,
    lines,
    marked,
    numbersIn,
    ofPart,
    overlaps,
    plots,
    rects,
    SIZES,
    sampleData,
    series,
    shapeBounds,
    style,
    UNTITLED,
    within,
} from './layout-fixtures';

describe('column and bar', () => {
    const data: ChartData = {
        categories: ['A', 'B', 'C', 'D'],
        series: [series('S1', [10, 20, 0, 40]), series('S2', [5, -15, 25, null])],
    };

    test('column heights are proportional to the values, a zero column has zero height', () => {
        const bars = rects(layout('column', {}, { data }), 'bar');
        const perUnit = bars[0].height / 10;
        expect(bars.find((bar) => bar.id === 'c1:bar:0:1')?.height).toBeCloseTo(20 * perUnit);
        expect(bars.find((bar) => bar.id === 'c1:bar:0:3')?.height).toBeCloseTo(40 * perUnit);
        expect(bars.find((bar) => bar.id === 'c1:bar:0:2')?.height).toBe(0);
        expect(bars.find((bar) => bar.id === 'c1:bar:1:3')).toBeUndefined();
    });

    test('a negative column hangs below the baseline, a negative bar left of it', () => {
        const column = layout('column', {}, { data });
        const baseline = lines(column, 'baseline')[0];
        const down = rects(column, 'bar').find((bar) => bar.id === 'c1:bar:1:1');
        const up = rects(column, 'bar').find((bar) => bar.id === 'c1:bar:0:1');
        expect(down?.y).toBeCloseTo(baseline.y);
        expect(up && up.y + up.height).toBeCloseTo(baseline.y);

        const bar = layout('bar', {}, { data });
        const axis = lines(bar, 'baseline')[0];
        const left = rects(bar, 'bar').find((shape) => shape.id === 'c1:bar:1:1');
        const right = rects(bar, 'bar').find((shape) => shape.id === 'c1:bar:0:1');
        expect(left && left.x + left.width).toBeCloseTo(axis.x);
        expect(right?.x).toBeCloseTo(axis.x);
        expect(axis.height).toBeGreaterThan(0);
        expect(axis.width).toBe(0);
    });

    test("a category's bars fill 61.8% of its band, Google's group width, centered in bands that tile the plot", () => {
        const three = {
            categories: ['A', 'B', 'C', 'D'],
            series: [series('S1', [3, 5, 2, 4]), series('S2', [1, 2, 3, 4]), series('S3', [4, 3, 2, 1])],
        };
        for (const type of ['column', 'bar'] as const) {
            for (const stacking of ['none', 'stacked'] as const) {
                for (const chartData of [data, three]) {
                    const out = layout(type, { plots: plots(stacking) }, { data: chartData });
                    const across = (bar: VectorRectangleElement) =>
                        type === 'column' ? [bar.x, bar.x + bar.width] : [bar.y, bar.y + bar.height];
                    const group = (c: number) => {
                        const spans = rects(out, 'bar')
                            .filter((bar) => bar.id.endsWith(`:${c}`))
                            .map(across);
                        return [Math.min(...spans.map(([from]) => from)), Math.max(...spans.map(([, to]) => to))];
                    };
                    const [first, second] = [group(0), group(1)];
                    const step = Math.abs(second[0] - first[0]);
                    expect(first[1] - first[0]).toBeCloseTo(0.618 * step, 6);
                    // The plot's edge, where a gridline ends, is half a band from the first group's center.
                    const [gridline] = lines(out, 'gridline');
                    const edge = type === 'column' ? gridline.x : gridline.y;
                    expect(Math.abs((first[0] + first[1]) / 2 - edge)).toBeCloseTo(step / 2, 6);
                }
            }
        }
    });

    test('bars run top to bottom in category order', () => {
        const bars = rects(layout('bar', {}, { data }), 'bar').filter((bar) => bar.id.startsWith('c1:bar:0:'));
        expect(bars.map((bar) => bar.y)).toEqual([...bars.map((bar) => bar.y)].sort((x, y) => x - y));
    });

    test('stacked: positives and negatives stack apart, each top at its sum', () => {
        for (const type of ['column', 'bar'] as const) {
            const out = layout(type, { plots: plots('stacked') }, { data });
            const bars = rects(out, 'bar');
            const along = (bar: VectorRectangleElement) => (type === 'column' ? bar.height : bar.width);
            const perUnit = along(bars[0]) / 10;
            const ofCategory = (c: number) => bars.filter((bar) => bar.id.endsWith(`:${c}`));
            // A: 10 + 5 stack up to 15
            const a = ofCategory(0);
            if (type === 'column') {
                expect(
                    Math.max(...a.map((bar) => bar.y + bar.height)) - Math.min(...a.map((bar) => bar.y)),
                ).toBeCloseTo(15 * perUnit);
            } else {
                expect(Math.max(...a.map((bar) => bar.x + bar.width)) - Math.min(...a.map((bar) => bar.x))).toBeCloseTo(
                    15 * perUnit,
                );
            }
            // B: 20 up, -15 down, meeting at the baseline
            const [b0, b1] = ofCategory(1);
            expect(along(b0)).toBeCloseTo(20 * perUnit);
            expect(along(b1)).toBeCloseTo(15 * perUnit);
            if (type === 'column') expect(b0.y + b0.height).toBeCloseTo(b1.y);
            else expect(b1.x + b1.width).toBeCloseTo(b0.x);
            // stacked bars of one category share one band
            expect(new Set(a.map((bar) => (type === 'column' ? bar.x : bar.y))).size).toBe(1);
        }
    });

    test('100% stacked: every category fills the axis, each bar its share, the ticks percents', () => {
        const shares: ChartData = {
            categories: ['A', 'B'],
            series: [series('S1', [10, 1]), series('S2', [30, 3])],
        };
        for (const type of ['column', 'bar'] as const) {
            const out = layout(type, { plots: plots('percent') }, { data: shares });
            const bars = rects(out, 'bar');
            const along = (bar: VectorRectangleElement) => (type === 'column' ? bar.height : bar.width);
            const span = (c: number) =>
                bars.filter((bar) => bar.id.endsWith(`:${c}`)).reduce((sum, bar) => sum + along(bar), 0);
            expect(span(1)).toBeCloseTo(span(0));
            expect(along(bars[0]) / span(0)).toBeCloseTo(0.25);
            const ticks = out.labels.map((label) => label.text).filter((text) => text.endsWith('%'));
            expect(ticks[0]).toBe('0%');
            expect(ticks.at(-1)).toBe('100%');
            // The stack ends on the 100% tick.
            const top = lines(out, 'gridline').at(-1);
            if (type === 'column') expect(Math.min(...bars.map((bar) => bar.y))).toBeCloseTo(top?.y ?? 0);
            else expect(Math.max(...bars.map((bar) => bar.x + bar.width))).toBeCloseTo(top?.x ?? 0);
        }
    });

    test('100% stacked: min and max are shares, so 0.5 ends the axis at 50%', () => {
        const data: ChartData = { categories: ['A'], series: [series('S1', [1]), series('S2', [3])] };
        const out = layout('column', { plots: plots('percent'), axes: { y: { scale: { max: 0.5 } } } }, { data });
        const ticks = out.labels.filter((label) => label.anchor === 'end').map((label) => label.text);
        expect(ticks[0]).toBe('0%');
        expect(ticks.at(-1)).toBe('50%');
    });

    test('100% stacked with mixed signs: shares of the absolute sum, negatives below zero', () => {
        const mixed: ChartData = {
            categories: ['A', 'B'],
            series: [series('S1', [5, 4]), series('S2', [-3, 4])],
        };
        const out = layout('column', { plots: plots('percent') }, { data: mixed });
        const bar = (id: string) => rects(out, 'bar').find((shape) => shape.id === `c1:${id}`);
        const [up, down, b0, b1] = ['bar:0:0', 'bar:1:0', 'bar:0:1', 'bar:1:1'].map(bar);
        expect((up?.height ?? 0) / (down?.height ?? 1)).toBeCloseTo(5 / 3);
        expect((up?.height ?? 0) + (down?.height ?? 0)).toBeCloseTo((b0?.height ?? 0) + (b1?.height ?? 0));
        expect(down?.y).toBeCloseTo(lines(out, 'baseline')[0].y);
        expect(out.labels.some((label) => /^-\d+%$/.test(label.text))).toBe(true);
    });

    test('100% stacked: a category that totals zero draws no bar and no NaN', () => {
        const zero: ChartData = {
            categories: ['A', 'B', 'C'],
            series: [series('S1', [0, 10, null]), series('S2', [0, 30, null])],
        };
        for (const type of ['column', 'bar'] as const) {
            const out = layout(type, { plots: plots('percent') }, { data: zero });
            const ids = rects(out, 'bar').map((bar) => bar.id);
            expect(ids).toEqual(['c1:bar:0:1', 'c1:bar:1:1']);
            for (const n of numbersIn(out)) expect(Number.isFinite(n)).toBe(true);
        }
    });

    test('the value domain includes zero and follows nice ticks', () => {
        const out = layout('column', {}, { data: { categories: ['A'], series: [series('S', [50, 80])] } });
        const ticks = out.labels.filter((label) => label.anchor === 'end').map((label) => label.text);
        expect(ticks[0]).toBe('0');
        expect(Number(ticks.at(-1)?.replaceAll(',', ''))).toBeGreaterThanOrEqual(80);
    });

    test('min and max override the nice domain, and bars stay in the plot', () => {
        const out = layout('column', { axes: { y: { scale: { min: 10, max: 30 } } } }, { data });
        const ticks = out.labels.filter((label) => label.anchor === 'end').map((label) => Number(label.text));
        expect(ticks[0]).toBe(10);
        expect(ticks.at(-1)).toBe(30);
        const gridlines = lines(out, 'gridline');
        const top = Math.min(...gridlines.map((line) => line.y));
        const bottom = Math.max(...gridlines.map((line) => line.y), ...lines(out, 'baseline').map((line) => line.y));
        for (const bar of rects(out, 'bar')) {
            expect(bar.y).toBeGreaterThanOrEqual(top - 0.01);
            expect(bar.y + bar.height).toBeLessThanOrEqual(bottom + 0.01);
        }
    });

    test('tick count follows the axis length', () => {
        const count = (height: number) => lines(layout('column', {}, { height, width: 640 }), 'gridline').length;
        expect(count(1200)).toBeGreaterThan(count(250));
    });

    // A peer stores the box, so a huge one must not mean huge work. A tick's text is formatted once per tick of every
    // axis the layout tries, so those calls count the tick work; past the budget the spy throws.
    test.each([
        ['column', 600, 1e6],
        ['bar', 1e6, 600],
        ['column', 600, 1e9],
        ['bar', 1e9, 600],
        ['line', 1e9, 1e9],
    ] as const)('a %o at %d × %d lays out in bounded work', (type, width, height) => {
        let calls = 0;
        const format = spyOn(tickModule, 'formatTickValue').mockImplementation((value, step) => {
            calls++;
            if (calls > 60) throw new Error('unbounded tick work');
            return String(value / step);
        });
        try {
            const out = layoutChart({
                id: 'c1',
                spec: sampleChartSpec(type),
                data: sampleData(type),
                width,
                height,
                look: LOOK,
            });
            expect(calls).toBeGreaterThan(0);
            expect(lines(out, 'gridline').length).toBeLessThanOrEqual(30);
            expect(out.labels.length).toBeLessThanOrEqual(40);
        } finally {
            format.mockRestore();
        }
    });

    test("a bar chart's value labels drop ticks until they stop touching", () => {
        const wide: ChartData = { categories: ['A', 'B'], series: [series('S', [123456789, -987654321])] };
        for (const width of [240, 320, 480, 640, 1200]) {
            const out = layout('bar', { title: { text: '' }, legend: { position: 'none' } }, { data: wide, width });
            const ticks = out.labels.filter((label) => label.anchor === 'middle').map(labelBounds);
            expect(ticks.length).toBeGreaterThanOrEqual(2);
            for (let i = 1; i < ticks.length; i++) expect(overlaps(ticks[i - 1], ticks[i])).toBe(false);
        }
    });

    // The fewest ticks d3 gives can still be too many: four on a narrow bar chart, three under turned names
    // on a short column chart. Every other label hides then, and every tick keeps its gridline.
    test('value labels never touch, even at the fewest ticks', () => {
        const isTick = (label: ChartLabel) => label.rotate === 0 && /^-?[\d,]+$/.test(label.text);
        const untitled: SpecPatch = { ...UNTITLED, title: { text: '' } };
        const narrow = layout('bar', untitled, {
            data: { categories: ['North', 'South', 'East'], series: [series('Revenue', [12.5e6, 38e6, -15e6])] },
            width: 200,
            height: 220,
        });
        const short = layout(
            'column',
            { ...untitled, axes: { x: { title: { text: 'Teams' } }, y: {} } },
            {
                data: {
                    categories: ['North', 'Total operating costs', 'Total operating costs', '2019'],
                    series: [series('Revenue', [-75054, -37087, 74996, -127040])],
                },
                width: 318,
                height: 80,
            },
        );
        for (const out of [narrow, short]) {
            const ticks = out.labels.filter(isTick);
            expect(ticks.length).toBeGreaterThanOrEqual(1);
            expect(ticks.length).toBeLessThan(lines(out, 'gridline').length + lines(out, 'baseline').length);
            const bounds = ticks.map(labelBounds);
            for (let i = 1; i < bounds.length; i++) expect(overlaps(bounds[i - 1], bounds[i])).toBe(false);
        }
        expect(narrow.labels.filter(isTick).map((label) => label.text)).toContain('0');
    });

    test("the caller's source format draws the ticks of an axis without a format of its own", () => {
        const out = layout('column', {}, { data, sourceFormats: { y: '0.0" u"' } });
        expect(out.labels.some((label) => /^-?\d+\.0 u$/.test(label.text))).toBe(true);
    });
});

describe('category labels', () => {
    const long = Array.from({ length: 12 }, (_, i) => `A rather long category name ${i + 1}`);
    const data: ChartData = {
        categories: long,
        series: [
            series(
                'S',
                long.map((_, i) => i + 1),
            ),
        ],
    };

    test('fit under their band upright', () => {
        const out = layout('column');
        for (const band of ['300–400', '400–500', '500–600', '600–700', '700–800', '800–900', '900–1000']) {
            expect(out.labels.find((label) => label.text === band)?.rotate).toBe(0);
        }
    });

    test('rotate when they collide, then ellipsize, never overlapping', () => {
        const out = layout('column', {}, { data, width: 640, height: 400 });
        const categories = out.labels.filter((label) => label.rotate === -45);
        expect(categories.length).toBeGreaterThan(0);
        expect(categories.every((label) => label.anchor === 'end')).toBe(true);
        expect(categories.some((label) => label.text.endsWith('…'))).toBe(true);
        const bounds = categories.map(labelBounds);
        for (let i = 1; i < bounds.length; i++) {
            const gap = bounds[i].left - bounds[i - 1].left;
            expect(gap).toBeGreaterThan(0);
        }
    });

    test('a crowded axis labels every nth category, none overlapping', () => {
        const many = Array.from({ length: 200 }, (_, i) => `Category ${i}`);
        const out = layout(
            'column',
            {},
            {
                data: {
                    categories: many,
                    series: [
                        series(
                            'S',
                            many.map((_, i) => i),
                        ),
                    ],
                },
            },
        );
        const labels = out.labels.filter((label) => label.text.startsWith('Category') || label.text.startsWith('Cat'));
        expect(labels.length).toBeGreaterThan(1);
        expect(labels.length).toBeLessThan(200);
        const upright = labels.filter((label) => label.rotate === 0);
        const bounds = upright.map(labelBounds);
        for (let i = 1; i < bounds.length; i++) expect(overlaps(bounds[i - 1], bounds[i])).toBe(false);
    });

    test('bar charts ellipsize long category names in the left column', () => {
        const out = layout('bar', {}, { data });
        const names = out.labels.filter((label) => label.anchor === 'end' && label.text.startsWith('A '));
        expect(names.length).toBeGreaterThan(0);
        expect(names.every((label) => label.rotate === 0)).toBe(true);
        expect(names.some((label) => label.text.endsWith('…'))).toBe(true);
    });

    test('axis titles: the category title below, the value title turned -90', () => {
        const out = layout('column', { axes: { x: { title: { text: 'Teams' } }, y: { title: { text: 'Points' } } } });
        const teams = out.labels.find((label) => label.text === 'Teams');
        const points = out.labels.find((label) => label.text === 'Points');
        expect(teams?.rotate).toBe(0);
        expect(points?.rotate).toBe(-90);
        const uv = out.labels.find((label) => label.text === '300–400');
        expect(teams && uv && teams.y > uv.y).toBe(true);
    });
    // Thin bands put a centered name's half line past the plot's ends.
    test("a bar chart's crowded names stay below the title or legend and above the value labels", () => {
        const many = Array.from({ length: 1000 }, (_, i) => `C${i}`);
        const data = {
            categories: many,
            series: [
                series(
                    'S',
                    many.map((_, i) => i),
                ),
            ],
        };
        for (const legend of ['none', 'top'] as const) {
            const out = layout('bar', { ...UNTITLED, legend: { position: legend } }, { data });
            const above = out.labels.filter((label) => label.bold || label.anchor === 'start').map(labelBounds);
            const ticks = out.labels.filter((label) => label.anchor === 'middle' && !label.bold).map(labelBounds);
            const names = out.labels.filter((label) => label.anchor === 'end').map(labelBounds);
            expect(names.length).toBeGreaterThan(1);
            const ceiling = Math.max(...above.map((bounds) => bounds.bottom));
            const floor = Math.min(...ticks.map((bounds) => bounds.top));
            for (const name of names) {
                expect(name.top).toBeGreaterThanOrEqual(ceiling);
                expect(name.bottom).toBeLessThanOrEqual(floor);
            }
        }
    });
});

describe('axes', () => {
    const data: ChartData = {
        categories: ['A', 'B', 'C', 'D'],
        series: [series('S1', [10, 20, 30, 40]), series('S2', [5, 15, 25, 35])],
    };
    // Both axes laid over the untitled defaults.
    function axes({ x = {}, y = {} }: { x?: AxisPatch; y?: AxisPatch }): SpecPatch {
        return { axes: { x, y } };
    }
    const bar = (out: ChartLayout, s: number, c: number) => {
        const found = rects(out, 'bar').find((shape) => shape.id === `c1:bar:${s}:${c}`);
        if (!found) throw new Error(`no bar ${s}:${c}`);
        return found;
    };
    const texts = (out: ChartLayout) => out.labels.map((label) => label.text);
    const isTick = (text: string) => /^-?[\d,.]+$/.test(text);

    test('a hidden category axis draws no names and no baseline, and the plot takes its room', () => {
        for (const type of ['column', 'bar'] as const) {
            const shown = layout(type, {}, { data });
            const hidden = layout(type, axes({ x: { visible: false } }), { data });
            expect(texts(shown)).toContain('A');
            expect(texts(hidden)).not.toContain('A');
            expect(lines(hidden, 'baseline')).toEqual([]);
            expect(lines(hidden, 'gridline').length).toBeGreaterThan(0);
            if (type === 'column')
                expect(bar(hidden, 0, 0).y + bar(hidden, 0, 0).height).toBeGreaterThan(
                    bar(shown, 0, 0).y + bar(shown, 0, 0).height + 1,
                );
            else expect(bar(hidden, 0, 0).x).toBeLessThan(bar(shown, 0, 0).x - 1);
        }
    });

    test('a hidden category axis keeps the gridline at zero, as Office keeps its 0 line, and gridlines off draw none', () => {
        const signed = { ...data, series: [series('S1', [-10, 20, 30, 40]), series('S2', [5, 15, 25, 35])] };
        for (const type of ['column', 'bar'] as const) {
            const zero = (out: ChartLayout) => {
                const positive = bar(out, 0, 1);
                return type === 'column' ? positive.y + positive.height : positive.x;
            };
            const at = (shape: VectorLinearElement) => (type === 'column' ? shape.y : shape.x);
            const hidden = layout(type, axes({ x: { visible: false } }), { data: signed });
            expect(lines(hidden, 'baseline')).toEqual([]);
            expect(lines(hidden, 'gridline').some((shape) => Math.abs(at(shape) - zero(hidden)) < 0.01)).toBe(true);
            const bare = layout(type, axes({ x: { visible: false }, y: { gridlines: { visible: false } } }), {
                data: signed,
            });
            expect(bare.shapes.filter((shape) => shape.type === 'line')).toEqual([]);
        }
    });

    test('a hidden category axis keeps half a line below the plot for the lowest tick label, off the title and legend', () => {
        for (const type of ['column', 'line'] as const) {
            for (const patch of [
                axes({ x: { visible: false, title: { text: 'Teams' } } }),
                { ...axes({ x: { visible: false } }), legend: { position: 'bottom' } },
            ] satisfies SpecPatch[]) {
                const out = layout(type, patch, { data });
                const ticks = out.labels.filter((label) => isTick(label.text));
                const lowest = ticks.reduce((a, b) => (a.y > b.y ? a : b));
                const below = out.labels.filter((label) => !isTick(label.text) && label.y > lowest.y);
                expect(below.length).toBeGreaterThan(0);
                for (const label of below)
                    expect(labelBounds(lowest).bottom).toBeLessThanOrEqual(labelBounds(label).top + 0.01);
            }
        }
    });

    test('a hidden value axis draws no tick labels, keeps its gridlines, and the plot takes its room', () => {
        for (const type of ['column', 'bar'] as const) {
            const shown = layout(type, {}, { data });
            const hidden = layout(type, axes({ y: { visible: false } }), { data });
            expect(texts(shown).some(isTick)).toBe(true);
            expect(texts(hidden).some(isTick)).toBe(false);
            expect(lines(hidden, 'gridline').length).toBeGreaterThan(0);
            expect(lines(hidden, 'baseline')).toHaveLength(1);
            if (type === 'column') expect(bar(hidden, 0, 0).x).toBeLessThan(bar(shown, 0, 0).x - 1);
            else
                expect(bar(hidden, 0, 3).y + bar(hidden, 0, 3).height).toBeGreaterThan(
                    bar(shown, 0, 3).y + bar(shown, 0, 3).height + 1,
                );
        }
    });

    test('a hidden axis keeps its title', () => {
        const out = layout(
            'column',
            axes({
                x: { visible: false, title: { text: 'Teams' } },
                y: { visible: false, title: { text: 'Points' } },
            }),
            { data },
        );
        expect(texts(out)).toContain('Teams');
        expect(texts(out)).toContain('Points');
    });

    test("a bar chart runs Google's way by default: the first category on top, its first series topmost", () => {
        const out = layout('bar', {}, { data });
        expect(bar(out, 0, 0).y).toBeLessThan(bar(out, 0, 3).y);
        expect(bar(out, 0, 0).y).toBeLessThan(bar(out, 1, 0).y);
    });

    test("a bar chart stored minMax runs up from the bottom, each first series lowest in its band, as Excel's", () => {
        const out = layout('bar', axes({ x: { scale: { reversed: false } } }), { data });
        expect(bar(out, 0, 0).y).toBeGreaterThan(bar(out, 0, 3).y);
        expect(bar(out, 0, 0).y).toBeGreaterThan(bar(out, 1, 0).y);
        const name = (text: string) => out.labels.find((label) => label.text === text)?.y ?? Number.NaN;
        expect(name('A')).toBeGreaterThan(name('D'));
        const maxMin = layout('bar', axes({ x: { scale: { reversed: true } } }), { data });
        expect(maxMin).toEqual(layout('bar', axes({}), { data }));
    });

    test('a reversed column or line chart runs right to left', () => {
        const reversed = axes({ x: { scale: { reversed: true } } });
        const column = layout('column', reversed, { data });
        expect(bar(column, 0, 0).x).toBeGreaterThan(bar(column, 0, 3).x);
        expect(bar(column, 0, 0).x).toBeGreaterThan(bar(column, 1, 0).x);
        const line = layout('line', { ...reversed, series: marked(data) }, { data });
        const marker = (c: number) =>
            ofPart(line, 'marker').find((shape) => shape.id === `c1:marker:0:${c}`)?.x ?? Number.NaN;
        expect(marker(0)).toBeGreaterThan(marker(3));
    });

    test('hidden and reversed axes stay inside the box at every size', () => {
        for (const type of [...CHART_TYPES, 'bar'] as const) {
            for (const [width, height] of SIZES) {
                const reversed = type !== 'bar';
                const spec = axes({ x: { visible: false, scale: { reversed } }, y: { visible: false } });
                const out = layout(type, spec, { width, height });
                for (const n of numbersIn(out)) expect(Number.isFinite(n)).toBe(true);
                for (const shape of out.shapes) expect(within(shapeBounds(shape), width, height)).toBe(true);
                for (const label of out.labels) expect(within(labelBounds(label), width, height)).toBe(true);
            }
        }
    });
});

describe('line', () => {
    const categories = ['A', 'B', 'C', 'D', 'E'];
    const values = [1, 2, null, 4, 5];

    test('a line series draws at the series width, the axes and gridlines at the axis width', () => {
        const out = layout('line', {}, { look: { axisWidth: 1, strokeWidth: 5, seriesStrokeWidth: 3 } });
        expect(new Set(lines(out, 'line').map((line) => line.strokeWidth))).toEqual(new Set([3]));
        const rules = [...lines(out, 'gridline'), ...lines(out, 'baseline')];
        expect(rules.length).toBeGreaterThan(0);
        expect(new Set(rules.map((line) => line.strokeWidth))).toEqual(new Set([1]));
    });

    test('a wide series keeps its markers at their size, the outline held to their radius', () => {
        const at = (seriesStrokeWidth: number) =>
            ofPart(layout('line', { series: marked(sampleData('line')) }, { look: { seriesStrokeWidth } }), 'marker');
        const thin = at(1);
        const wide = at(20);
        expect(wide.map((marker) => [marker.width, marker.height])).toEqual(
            thin.map((marker) => [marker.width, marker.height]),
        );
        for (const marker of wide) expect(marker.strokeWidth).toBe(marker.width / 2);
    });

    function lineOf(
        blanks: ChartSpec['chart']['blanks'],
        patch: Partial<ChartSeriesStyle> = { marker: { visible: true } },
        s = series('S', values),
    ) {
        return layout(
            'line',
            { chart: { blanks }, series: { S: style(patch) } },
            { data: { categories, series: [s] } },
        );
    }

    test('points sit at band centers with the min corner at 0,0', () => {
        const out = lineOf('zero');
        const [line] = lines(out, 'line');
        const points = parsePoints(line.points);
        expect(points).toHaveLength(5);
        expect(Math.min(...points.map((p) => p.x))).toBe(0);
        expect(Math.min(...points.map((p) => p.y))).toBe(0);
        const xs = points.map((p) => p.x);
        const step = xs[1] - xs[0];
        for (let i = 2; i < xs.length; i++) expect(xs[i] - xs[i - 1]).toBeCloseTo(step, 1);
    });

    test("blanks: 'gap' splits, 'zero' plots 0, 'span' joins neighbors", () => {
        expect(lines(lineOf('gap'), 'line').map((line) => parsePoints(line.points).length)).toEqual([2, 2]);
        expect(lines(lineOf('zero'), 'line').map((line) => parsePoints(line.points).length)).toEqual([5]);
        expect(lines(lineOf('span'), 'line').map((line) => parsePoints(line.points).length)).toEqual([4]);
        expect(ofPart(lineOf('gap'), 'marker')).toHaveLength(4);
        expect(ofPart(lineOf('zero'), 'marker')).toHaveLength(5);
    });

    test('a lone point between gaps draws no line', () => {
        const out = lineOf('gap', {}, series('S', [1, null, 3, null, 5]));
        expect(lines(out, 'line')).toEqual([]);
    });

    test('smooth draws round, markers are ellipses in the series color', () => {
        const out = lineOf('span', {
            color: '#1baf7a',
            marker: { visible: true },
            line: { smooth: true, widthPx: null },
        });
        expect(lines(out, 'line')[0].roundness).toBe('round');
        expect(lines(out, 'line')[0].strokeColor).toBe('#1baf7a');
        expect(
            ofPart(out, 'marker').every((marker) => marker.type === 'ellipse' && marker.strokeColor === '#1baf7a'),
        ).toBe(true);
        expect(lines(lineOf('span'), 'line')[0].roundness).toBe('sharp');
        expect(ofPart(layout('line'), 'marker')).toEqual([]);
    });
});

describe('edge cases', () => {
    const one = (values: (number | null)[]): ChartData => ({
        categories: values.map((_, i) => `C${i}`),
        series: [series('S', values)],
    });
    const valueTicks = (out: ChartLayout) =>
        out.labels.filter((label) => label.anchor === 'end' && label.rotate === 0).map((label) => label.text);
    const small = { width: 400, height: 300 };

    test('a span too small for a tick step lays out as a zero span, every number finite', () => {
        for (const type of ['column', 'bar', 'line'] as const) {
            const out = layout(type, {}, { ...small, data: one([1e-310, 2e-310]) });
            for (const n of numbersIn(out)) expect(Number.isFinite(n)).toBe(true);
            expect(ofPart(out, 'baseline')).toHaveLength(1);
        }
    });

    test('the value axis draws at most 20 ticks, however many d3 hands back', () => {
        const column = layout(
            'column',
            { title: { text: '' }, legend: { position: 'none' } },
            { data: one([61]), width: 400, height: 2000 },
        );
        expect(valueTicks(column).length).toBeGreaterThan(10);
        expect(valueTicks(column).length).toBeLessThanOrEqual(20);
        const pinned = { axes: { y: { scale: { min: 10, max: 30 } } } };
        const fixed = layout('column', pinned, { data: one([20]), width: 400, height: 2000 });
        expect(valueTicks(fixed).length).toBeLessThanOrEqual(20);
    });

    test('tiny values get distinct tick labels', () => {
        const texts = valueTicks(layout('column', {}, { ...small, data: one([1e-20, 3e-20]) }));
        expect(texts.length).toBeGreaterThan(2);
        expect(new Set(texts).size).toBe(texts.length);
    });

    test('a huge value still draws a plot', () => {
        for (const type of ['column', 'bar'] as const) {
            const out = layout(type, {}, { ...small, data: one([1e100]) });
            expect(out.labels.map((label) => label.text)).not.toContain('Chart too small');
            expect(rects(out, 'bar')).toHaveLength(1);
        }
    });

    test('a line axis fits the data; bars still start at zero', () => {
        const out = layout('line', {}, { data: one([1000, 1002, 1004]) });
        const lowest = Number(valueTicks(out)[0].replaceAll(',', ''));
        expect(lowest).toBeGreaterThan(0);
        expect(lowest).toBeLessThanOrEqual(1000);
        const gridlines = lines(out, 'gridline').map((line) => line.y);
        const plotHeight = Math.max(...gridlines, lines(out, 'baseline')[0].y) - Math.min(...gridlines);
        expect(lines(out, 'line')[0].height).toBeGreaterThan(plotHeight / 2);
        expect(valueTicks(layout('column', {}, { data: one([1000, 1002, 1004]) }))[0]).toBe('0');
        // A flat line has no span of its own, so its axis starts at zero.
        expect(valueTicks(layout('line', {}, { data: one([7]) }))[0]).toBe('0');
        expect(valueTicks(layout('line', {}, { data: one([-5, -5]) })).at(-1)).toBe('0');
    });

    test('a line that differs only by float noise is flat, while a small real spread at a large size still fits', () => {
        const noisy = [0.3, 0.1 + 0.2, 0.3];
        const above = layout('line', {}, { data: one(noisy) });
        const below = layout('line', {}, { data: one(noisy.map((v) => -v)) });
        expect(Number(valueTicks(above)[0])).toBe(0);
        expect(Number(valueTicks(below).at(-1))).toBe(0);
        for (const out of [above, below]) expect(lines(out, 'line')[0].height).toBeLessThan(1);
        // Timestamps a millisecond apart.
        const close = layout('line', {}, { data: one([1.7e12, 1.7e12 + 1]) });
        expect(Number(valueTicks(close)[0].replaceAll(',', ''))).toBeGreaterThan(0);
        expect(lines(close, 'line')[0].height).toBeGreaterThan(100);
    });

    test("a line axis takes in zero once the data spreads over a sixth of its largest magnitude, as Excel's does", () => {
        // The line's lowest point sits as far above the baseline at zero as it sits below its highest point.
        const wide = layout('line', {}, { data: one([50, 70, 100]) });
        expect(valueTicks(wide)[0]).toBe('0');
        const [line] = lines(wide, 'line');
        expect(lines(wide, 'baseline')[0].y - (line.y + line.height)).toBeCloseTo(line.height, 6);
        expect(valueTicks(layout('line', {}, { data: one([-50, -70, -100]) })).at(-1)).toBe('0');
        // 49 is under 5/6 of 60; 50 is exactly 5/6 and still fits.
        expect(valueTicks(layout('line', {}, { data: one([49, 60]) }))[0]).toBe('0');
        for (const values of [
            [90, 95, 100],
            [50, 60],
        ]) {
            expect(Number(valueTicks(layout('line', {}, { data: one(values) }))[0])).toBeGreaterThan(0);
            expect(Number(valueTicks(layout('line', {}, { data: one(values.map((v) => -v)) })).at(-1))).toBeLessThan(0);
        }
        // A pinned min still wins.
        const pinned = layout('line', { axes: { y: { scale: { min: 40, max: null } } } }, { data: one([50, 70, 100]) });
        expect(valueTicks(pinned)[0]).toBe('40');
    });

    test('no plottable value says No data for every type', () => {
        for (const type of CHART_TYPES) {
            for (const blanks of ['gap', 'zero', 'span'] as const) {
                const out = layout(type, { chart: { blanks } }, { data: one([null, null]) });
                expect(out.shapes.map((shape) => shape.id)).toEqual(['c1:background']);
                expect(out.labels.map((label) => label.text)).toEqual(['No data']);
            }
        }
    });

    test('all zeros draw axes from 0 to 1 with flat marks', () => {
        for (const type of ['column', 'bar', 'line'] as const) {
            const out = layout(type, {}, { data: one([0, 0, 0]) });
            for (const n of numbersIn(out)) expect(Number.isFinite(n)).toBe(true);
            const ticks = out.labels
                .filter((label) => /^\d/.test(label.text) && !label.text.startsWith('C'))
                .map((label) => label.text);
            expect([ticks[0], ticks.at(-1)]).toEqual(['0.0', '1.0']);
            if (type === 'line') expect(lines(out, 'line')[0].height).toBe(0);
            else for (const bar of rects(out, 'bar')) expect(type === 'column' ? bar.height : bar.width).toBe(0);
        }
    });

    test('a stack of mixed signs covers both sums, negatives below zero', () => {
        const data = { categories: ['A', 'B'], series: [series('S', [5, -3]), series('T', [2, -1])] };
        const out = layout('column', { plots: plots('stacked') }, { data });
        const ticks = valueTicks(out).map(Number);
        expect(ticks[0]).toBeLessThanOrEqual(-4);
        expect(ticks.at(-1)).toBeGreaterThanOrEqual(7);
        const baseline = lines(out, 'baseline')[0].y;
        for (const bar of rects(out, 'bar').filter((bar) => bar.id.endsWith(':1'))) {
            expect(bar.y).toBeGreaterThanOrEqual(baseline - 0.01);
        }
    });

    test('pinned bounds: exact decimal labels, and a min past the data draws a finite empty plot', () => {
        const pinned = { axes: { x: {}, y: { scale: { min: 0.1, max: 0.7 } } } };
        expect(valueTicks(layout('column', pinned, { data: one([0.3, 0.5]) }))).toEqual([
            '0.1',
            '0.2',
            '0.3',
            '0.4',
            '0.5',
            '0.6',
            '0.7',
        ]);
        const past = layout('column', { axes: { y: { scale: { min: 200, max: null } } } }, { data: one([1, 2]) });
        for (const n of numbersIn(past)) expect(Number.isFinite(n)).toBe(true);
        expect(Number(valueTicks(past)[0])).toBe(200);
        for (const bar of rects(past, 'bar')) expect(bar.height).toBe(0);
        for (const [min, max] of [
            [1e20, null],
            [0, 1e-310],
        ]) {
            const out = layout('column', { axes: { y: { scale: { min, max } } } }, { data: one([1, 2]) });
            for (const n of numbersIn(out)) expect(Number.isFinite(n)).toBe(true);
        }
    });

    test.each([
        ['plain ticks', 'none', undefined],
        ['ticks in a source format', 'none', 'General'],
        ['a 100% stack', 'percent', undefined],
    ] as const)('a huge pinned bound draws a finite axis on either side: %s', (_, stacking, format) => {
        for (const [type, yAxis, anchor] of [
            ['column', 'y', 'end'],
            ['bar', 'y', 'middle'],
            ['line', 'y', 'end'],
            ['area', 'y', 'end'],
            ['column', 'y2', 'start'],
            ['line', 'y2', 'start'],
            ['area', 'y2', 'start'],
        ] as const) {
            for (const [min, max] of [
                [-9e307, 9e307],
                [null, 9e307],
                [-9e307, null],
                [1e200, 9e307],
            ]) {
                const patch: SpecPatch = {
                    title: { text: '' },
                    legend: { position: 'none' },
                    axes: { x: { visible: false }, [yAxis]: { scale: { min, max } } },
                    plots: plots(stacking),
                    series: { S: style({ yAxis }) },
                };
                const out = layout(type, patch, { data: one([1, 2]), sourceFormats: { [yAxis]: format } });
                expect(numbersIn(out).filter((n) => !Number.isFinite(n))).toEqual([]);
                const texts = out.labels.filter((label) => label.anchor === anchor).map(({ text }) => text);
                expect(texts.length).toBeGreaterThan(1);
                expect(texts.filter((text) => !/^-?\d[\d,.]*(E[+-]?\d+)?%?$/.test(text))).toEqual([]);
            }
        }
    });

    test('a 100% stack holds at the edges: denormals, no data and the tick cap', () => {
        for (const type of ['column', 'bar'] as const) {
            const tiny = layout(type, { plots: plots('percent') }, { ...small, data: one([1e-310, 2e-310]) });
            for (const n of numbersIn(tiny)) expect(Number.isFinite(n)).toBe(true);
            const ticks = tiny.labels.map((label) => label.text).filter((text) => text.endsWith('%'));
            expect([ticks[0], ticks.at(-1)]).toEqual(['0%', '100%']);
            const blank = layout(type, { plots: plots('percent') }, { data: one([null, null]) });
            expect(blank.labels.map((label) => label.text)).toEqual(['No data']);
        }
        const tall = layout(
            'column',
            { plots: plots('percent'), title: { text: '' }, legend: { position: 'none' } },
            { data: one([1]), width: 400, height: 2000 },
        );
        expect(valueTicks(tall).length).toBeLessThanOrEqual(20);
    });

    test("grouped bars and their outlines never overlap a neighbor's", () => {
        const data = {
            categories: ['A', 'B', 'C', 'D', 'E'],
            series: Array.from({ length: 4 }, (_, s) =>
                series(
                    `S${s}`,
                    [3, 5, 2, 4, 1].map((v) => v + s),
                ),
            ),
        };
        for (const type of ['column', 'bar'] as const) {
            for (const look of [
                { seriesFillStyle: 'cross-hatch', seriesStrokeWidth: 2, roughness: 0 },
                { seriesFillStyle: 'none', seriesStrokeWidth: 4, roughness: 1 },
                {},
            ] as const) {
                for (const [width, height] of [
                    [180, 120],
                    [400, 300],
                    [1200, 675],
                ]) {
                    const out = layout(type, { plots: plots('none') }, { data, width, height, look });
                    const bars = rects(out, 'bar');
                    expect(bars).toHaveLength(20);
                    // Each bar's extent across the band, its outline included.
                    const extent = (bar: VectorRectangleElement) => {
                        const [from, size] = type === 'column' ? [bar.x, bar.width] : [bar.y, bar.height];
                        return [from - bar.strokeWidth / 2, from + size + bar.strokeWidth / 2];
                    };
                    const spans = bars.map(extent).sort((a, b) => a[0] - b[0]);
                    for (let i = 1; i < spans.length; i++)
                        expect(spans[i - 1][1]).toBeLessThanOrEqual(spans[i][0] + 1e-9);
                }
            }
        }
    });
});

describe('data labels', () => {
    const data: ChartData = {
        categories: ['A', 'B', 'C'],
        series: [series('S1', [12.3, 45.6, null]), series('S2', [-7.5, 23.4, 31.2])],
    };
    const bare: SpecPatch = { ...UNTITLED, title: { text: '' }, legend: { position: 'none' } };
    const on: SpecPatch = { ...bare, series: labeled(data) };
    const big = { data, width: 800, height: 500 };
    const fontSize = chartFontSize(800, 500);
    const gap = fontSize / 2;
    const textOf = (out: ChartLayout, text: string): ChartLabel => {
        const found = out.labels.find((label) => label.text === text);
        if (!found) throw new Error(`no label ${text}`);
        return found;
    };
    const has = (out: ChartLayout, text: string) => out.labels.some((label) => label.text === text);
    const bar = (out: ChartLayout, id: string) => {
        const found = rects(out, 'bar').find((shape) => shape.id === `c1:bar:${id}`);
        if (!found) throw new Error(`no bar ${id}`);
        return found;
    };
    const plotTop = (out: ChartLayout) => Math.min(...lines(out, 'gridline').map((shape) => shape.y));

    test('a labeled series shows each value in the values format, and a blank none, even one plotted as zero', () => {
        const out = layout('column', on, big);
        for (const text of ['12.3', '45.6', '-7.5', '23.4', '31.2']) expect(has(out, text)).toBe(true);
        expect(layout('column', { ...on, chart: { blanks: 'zero' } }, big).labels).toEqual(out.labels);
        const formatted = layout('column', { ...on, axes: { x: {}, y: { labels: { format: '#,##0.00' } } } }, big);
        expect(has(formatted, '45.60')).toBe(true);
    });

    test('only the labeled series show labels', () => {
        const out = layout('column', { ...bare, series: labeled(data, ['S2']) }, big);
        expect(has(out, '23.4')).toBe(true);
        expect(has(out, '45.6')).toBe(false);
    });

    test('a clustered column labels above its end and a negative one below it', () => {
        const out = layout('column', on, big);
        const up = bar(out, '0:1');
        const above = labelBounds(textOf(out, '45.6'));
        expect(textOf(out, '45.6').anchor).toBe('middle');
        expect(textOf(out, '45.6').x).toBeCloseTo(up.x + up.width / 2);
        expect(up.y - above.bottom).toBeCloseTo(gap);
        const down = bar(out, '1:0');
        expect(labelBounds(textOf(out, '-7.5')).top - (down.y + down.height)).toBeCloseTo(gap);
        const names = out.labels.filter((label) => ['A', 'B', 'C'].includes(label.text)).map(labelBounds);
        for (const name of names) expect(overlaps(name, labelBounds(textOf(out, '-7.5')))).toBe(false);
    });

    test('a clustered bar labels right of its end and a negative one left of it, inside the box', () => {
        const out = layout('bar', on, big);
        const right = bar(out, '0:1');
        const label = textOf(out, '45.6');
        expect(label.anchor).toBe('start');
        expect(label.x - (right.x + right.width)).toBeCloseTo(gap);
        expect(labelBounds(label).top + labelBounds(label).bottom).toBeCloseTo(2 * right.y + right.height);
        const left = bar(out, '1:0');
        expect(textOf(out, '-7.5').anchor).toBe('end');
        expect(left.x - textOf(out, '-7.5').x).toBeCloseTo(gap);
        for (const placed of out.labels) expect(within(labelBounds(placed), 800, 500)).toBe(true);
    });

    test('a line labels above each point, whatever its sign', () => {
        const styles = Object.fromEntries(
            data.series.map(({ id }) => [id, style({ labels: { visible: true }, marker: { visible: true } })]),
        );
        const out = layout('line', { ...bare, series: styles }, big);
        for (const [id, text] of [
            ['0:1', '45.6'],
            ['1:0', '-7.5'],
        ]) {
            const marker = ofPart(out, 'marker').find((shape) => shape.id === `c1:marker:${id}`);
            if (!marker) throw new Error(`no marker ${id}`);
            const bounds = labelBounds(textOf(out, text));
            expect((bounds.left + bounds.right) / 2).toBeCloseTo(marker.x + marker.width / 2);
            expect(marker.y + marker.height / 2 - bounds.bottom).toBeCloseTo(gap);
        }
    });

    test('a stacked or 100% segment labels its raw value in its middle, and a segment too small for it none', () => {
        const stack: ChartData = {
            categories: ['A', 'B'],
            series: [series('S1', [30.5, 100.5]), series('S2', [60.5, 1.5]), series('S3', [9.5, 100.5])],
        };
        for (const stacking of ['stacked', 'percent'] as const) {
            for (const type of ['column', 'bar'] as const) {
                const out = layout(
                    type,
                    { ...bare, plots: plots(stacking), series: labeled(stack) },
                    { ...big, data: stack },
                );
                const segment = bar(out, '0:0');
                const bounds = labelBounds(textOf(out, '30.5'));
                expect([(bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2]).toEqual([
                    expect.closeTo(segment.x + segment.width / 2),
                    expect.closeTo(segment.y + segment.height / 2),
                ]);
                expect(has(out, '100.5')).toBe(true);
                expect(has(out, '1.5')).toBe(false);
            }
        }
    });

    test("of two colliding labels the bigger bar's keeps its place, whichever series comes first", () => {
        for (const values of [
            [7900.5, 8000.5],
            [8000.5, 7900.5],
        ]) {
            const crowd: ChartData = { categories: ['A'], series: values.map((v, i) => series(`S${i}`, [v])) };
            const out = layout('column', { ...bare, series: labeled(crowd) }, { data: crowd, width: 140, height: 300 });
            expect([has(out, '8000.5'), has(out, '7900.5')]).toEqual([true, false]);
        }
    });

    test("of two colliding line labels the first series' keeps its place", () => {
        for (const [first, second] of [
            ['50.5', '50.6'],
            ['50.6', '50.5'],
        ]) {
            const crowd: ChartData = {
                categories: ['A', 'B'],
                series: [series('S0', [Number(first), 10]), series('S1', [Number(second), 10])],
            };
            const out = layout(
                'line',
                { ...bare, series: labeled(crowd) },
                { data: crowd, ...{ width: 400, height: 300 } },
            );
            expect([has(out, first), has(out, second)]).toEqual([true, false]);
        }
    });

    test("a label that would run past the plot's side, into the tick labels, hides", () => {
        const wide: ChartData = {
            categories: Array.from({ length: 16 }, (_, i) => `C${i}`),
            series: [series('S', [1234.5, ...Array.from({ length: 15 }, () => 10)])],
        };
        const patch = { ...bare, series: labeled(wide) };
        expect(has(layout('column', patch, { data: wide, width: 400, height: 300 }), '1234.5')).toBe(false);
        expect(has(layout('column', patch, { data: wide, width: 1200, height: 300 }), '1234.5')).toBe(true);
    });

    test("labels above the plot take a line and a gap there, in place of the end tick's half line", () => {
        const lh = getLineHeightPx('Inter', fontSize);
        const off = layout('column', bare, big);
        expect(plotTop(layout('column', on, big)) - plotTop(off)).toBeCloseTo(lh / 2 + gap);
        expect(plotTop(layout('line', on, big)) - plotTop(off)).toBeCloseTo(lh / 2 + gap);
    });

    test('a chart lays out as without labels when none show: no values, a pie, or past the sketch cap', () => {
        const blank: ChartData = { ...data, series: [...data.series, series('S3', [null, null, null])] };
        expect(layout('column', { ...bare, series: labeled(blank, ['S3']) }, { ...big, data: blank })).toEqual(
            layout('column', bare, { ...big, data: blank }),
        );
        const pie = sampleData('pie');
        expect(layout('pie', { series: labeled(pie) }, { data: pie })).toEqual(layout('pie', {}, { data: pie }));
    });

    test('a chart too small for its labels draws without them rather than give way to the message', () => {
        const wide: ChartData = { categories: ['Revenue', 'Costs'], series: [series('S', [1234567, -987654])] };
        for (const [format, width, height] of [
            ['#,##0', 160, 120],
            ['#,##0.00 "EUR"', 200, 180],
        ] as const) {
            const patch: SpecPatch = { axes: { x: {}, y: { labels: { format } } } };
            const options = { data: wide, width, height };
            const off = layout('bar', patch, options);
            expect(has(off, CHART_MESSAGES.tooSmall)).toBe(false);
            expect(layout('bar', { ...patch, series: labeled(wide) }, options)).toEqual(off);
        }
    });

    test("a 100% stack labels each value in the values' own format, never the axis format, which formats shares", () => {
        const stack: ChartData = { categories: ['A'], series: [series('S1', [1234]), series('S2', [766])] };
        const patch: SpecPatch = {
            ...bare,
            plots: plots('percent'),
            series: labeled(stack),
            axes: { x: {}, y: { labels: { format: '0.0%' } } },
        };
        for (const type of ['column', 'bar'] as const) {
            const general = layout(type, patch, { ...big, data: stack });
            expect([has(general, '1234'), has(general, '123400.0%')]).toEqual([true, false]);
            expect(has(layout(type, patch, { ...big, data: stack, sourceFormats: { y: '#,##0' } }), '1,234')).toBe(
                true,
            );
        }
    });

    test('200 labeled points draw labels and 201 draw none', () => {
        const count = (points: number) => {
            const many: ChartData = {
                categories: Array.from({ length: points }, (_, i) => `${i}`),
                series: [
                    series(
                        'S',
                        Array.from({ length: points }, (_, i) => i + 0.5),
                    ),
                ],
            };
            const out = layout('column', { ...bare, series: labeled(many) }, { data: many, width: 2112, height: 300 });
            return out.labels.filter((label) => label.text.endsWith('.5')).length;
        };
        expect(count(200)).toBeGreaterThan(0);
        expect(count(201)).toBe(0);
    });
});

describe('the look on a plot', () => {
    test('the gridlines and the baseline draw in the axis color, width and style, never the border', () => {
        for (const type of ['column', 'bar', 'line'] as const) {
            const look = { axisColor: '#336699', axisWidth: 3, axisStyle: 'dotted', strokeColor: '#ff0000' } as const;
            const out = layout(type, {}, { look: { ...look, strokeWidth: 7, strokeStyle: 'dashed' } });
            const rules = [...lines(out, 'gridline'), ...lines(out, 'baseline')];
            expect(rules.length).toBeGreaterThan(2);
            for (const rule of rules)
                expect([type, rule.strokeColor, rule.strokeWidth, rule.strokeStyle]).toEqual([
                    type,
                    '#336699',
                    3,
                    'dotted',
                ]);
        }
    });

    test.each(['none', 'hachure'] as const)('%s bars are outlined in their color at the series width', (style) => {
        for (const type of ['column', 'bar'] as const) {
            const bars = rects(layout(type, {}, { look: { seriesFillStyle: style, seriesStrokeWidth: 2.5 } }), 'bar');
            expect(bars.length).toBeGreaterThan(3);
            for (const bar of bars) {
                expect([bar.id, bar.strokeWidth, bar.strokeColor === 'transparent']).toEqual([bar.id, 2.5, false]);
                const fill = parseFill(bar.fill);
                expect([bar.id, fill.style, fill.type === 'solid' && fill.color]).toEqual([
                    bar.id,
                    style === 'none' ? 'solid' : 'hachure',
                    style === 'none' ? 'transparent' : bar.strokeColor,
                ]);
            }
        }
    });
});

describe('area', () => {
    const data: ChartData = {
        categories: ['A', 'B', 'C', 'D'],
        series: [series('S1', [10, 20, 30, 40]), series('S2', [5, -15, 25, 10])],
    };
    // Points are stored to two decimals.
    const near = (value: number) => expect.closeTo(value, 1);
    const bare: SpecPatch = { ...UNTITLED, title: { text: '' }, legend: { position: 'none' } };
    // The x axis hidden, so its names take no room and the plot's ends are where the gridlines end.
    const nameless: SpecPatch = { ...bare, axes: { x: { visible: false }, y: {} } };
    const scene = (shape: VectorLinearElement) =>
        parsePoints(shape.points).map((p) => ({ x: shape.x + p.x, y: shape.y + p.y }));
    const one = (out: ChartLayout, part: string, id: string) => {
        const found = lines(out, part).find((shape) => shape.id === `c1:${part}:${id}`);
        if (!found) throw new Error(`no ${part} ${id}`);
        return found;
    };
    const zeroLine = (out: ChartLayout) => lines(out, 'baseline')[0].y;
    const ends = (out: ChartLayout) => {
        const [rule] = lines(out, 'gridline');
        return [rule.x, rule.x + rule.width];
    };
    const plotTop = (out: ChartLayout) => Math.min(...lines(out, 'gridline').map((shape) => shape.y));
    const ys = (shape: VectorLinearElement) => scene(shape).map((p) => p.y);

    test('a plain area fills each series down to the baseline at 30% under an open top edge in the full color', () => {
        const out = layout('area', bare, { data, look: { seriesStrokeWidth: 2 } });
        const fills = lines(out, 'area');
        const edges = lines(out, 'line');
        expect(fills.map((shape) => shape.id)).toEqual(['c1:area:0:0', 'c1:area:1:0']);
        expect(edges.map((shape) => shape.id)).toEqual(['c1:line:0:0', 'c1:line:1:0']);
        const order = out.shapes.map((shape) => shape.id);
        expect(Math.max(...fills.map((fill) => order.indexOf(fill.id)))).toBeLessThan(
            Math.min(...edges.map((edge) => order.indexOf(edge.id))),
        );
        const zero = zeroLine(out);
        for (const [i, fill] of fills.entries()) {
            const edge = edges[i];
            const color = chartColor(i);
            expect(isClosedLinear(fill)).toBe(true);
            expect([fill.opacity, fill.strokeColor, fill.strokeWidth]).toEqual([30, 'transparent', 2]);
            expect(parseFill(fill.fill)).toEqual({ type: 'solid', color, style: 'solid' });
            expect(isClosedLinear(edge)).toBe(false);
            expect([edge.opacity, edge.strokeColor, edge.strokeWidth]).toEqual([100, color, 2]);
            expect(isTransparentFill(parseFill(edge.fill))).toBe(true);
            const top = scene(edge);
            const around = scene(fill);
            expect(around.slice(0, 4)).toEqual(top.map((p) => ({ x: near(p.x), y: near(p.y) })));
            expect(around.slice(4, 8).map((p) => [p.x, p.y])).toEqual(
                [...top].reverse().map((p) => [near(p.x), near(zero)]),
            );
            expect(around[8]).toEqual(around[0]);
        }
        const perUnit = (zero - ys(edges[0])[0]) / 10;
        expect(ys(edges[1])).toEqual([5, -15, 25, 10].map((v) => near(zero - v * perUnit)));
        expect(lines(layout('area', { ...bare, plots: plots('none', 55) }, { data }), 'area')[0].opacity).toBe(55);
    });

    test("an area's points sit on the ticks, reaching the plot's ends, and between them at band centers, as a line's", () => {
        const [left, right] = ends(layout('area', nameless, { data }));
        const edge = scene(one(layout('area', nameless, { data }), 'line', '0:0'));
        expect(edge.map((p) => p.x)).toEqual([0, 1, 2, 3].map((i) => expect.closeTo(left + (i * (right - left)) / 3)));
        const placed = (type: ChartType, placement: 'between' | 'onTicks') =>
            layout(type, { ...nameless, axes: { x: { visible: false, scale: { placement } }, y: {} } }, { data });
        const centers = scene(one(layout('line', nameless, { data }), 'line', '0:0')).map((p) => p.x);
        expect(centers[0]).toBeCloseTo(left + (right - left) / 8, 1);
        expect(scene(one(placed('area', 'between'), 'line', '0:0')).map((p) => p.x)).toEqual(centers);
        expect(scene(one(placed('line', 'onTicks'), 'line', '0:0'))).toEqual(edge);
        expect(scene(one(placed('area', 'onTicks'), 'line', '0:0'))).toEqual(edge);
        // A bar needs its band, so a column chart keeps its bars at the centers.
        expect(rects(placed('column', 'onTicks'), 'bar')).toEqual(rects(layout('column', nameless, { data }), 'bar'));
    });

    test('upright end names keep inside the plot, the end points moving in only as far as the names need', () => {
        const short = layout('area', bare, { data });
        const [left, right] = ends(short);
        const xs = scene(one(short, 'line', '0:0')).map((p) => p.x);
        const names = ['A', 'D'].map((name) => {
            const found = short.labels.find((placed) => placed.text === name);
            if (!found) throw new Error(`no name ${name}`);
            return labelBounds(found);
        });
        expect(xs[0]).toBeGreaterThan(left);
        expect(xs[0] - left).toBeLessThan((right - left) / 8);
        expect(names[0].left).toBeGreaterThanOrEqual(left - 0.01);
        expect(names[1].right).toBeLessThanOrEqual(right + 0.01);
    });

    test('turned names take no room at the ends, so the area still reaches the plot ends', () => {
        const categories = Array.from({ length: 12 }, (_, i) => `A long category name ${i + 1}`);
        const many = {
            categories,
            series: [
                series(
                    'S1',
                    categories.map((_, i) => i + 1),
                ),
            ],
        };
        const out = layout('area', bare, { data: many });
        expect(out.labels.some((placed) => placed.rotate !== 0)).toBe(true);
        const [left, right] = ends(out);
        const xs = scene(one(out, 'line', '0:0')).map((p) => p.x);
        expect([xs[0], xs[11]]).toEqual([near(left), near(right)]);
    });

    test('stacked: one signed running sum, each layer filling from the one below to its own top, layers may cross', () => {
        const out = layout('area', { ...nameless, plots: plots('stacked') }, { data });
        const [first, second] = [one(out, 'line', '0:0'), one(out, 'line', '1:0')];
        const base = Math.max(...lines(out, 'gridline').map((shape) => shape.y));
        const perUnit = (base - ys(first)[0]) / 10;
        expect(ys(first)).toEqual([10, 20, 30, 40].map((v) => near(base - v * perUnit)));
        // B sums 20 - 15 = 5, so the second layer's top dips inside the first.
        expect(ys(second)).toEqual([15, 5, 55, 50].map((v) => near(base - v * perUnit)));
        const below = scene(one(out, 'area', '1:0'))
            .slice(4, 8)
            .reverse();
        expect(below).toEqual(scene(first).map((p) => ({ x: near(p.x), y: near(p.y) })));
        expect(
            scene(one(out, 'area', '0:0'))
                .slice(4, 8)
                .map((p) => p.y),
        ).toEqual(Array(4).fill(near(base)));
        // A stacked column still sums its signs apart: B's -15 hangs from zero.
        const column = layout('column', { ...bare, plots: plots('stacked') }, { data });
        const hanging = rects(column, 'bar').find((shape) => shape.id === 'c1:bar:1:1');
        expect(hanging?.y).toBeCloseTo(zeroLine(column), 1);
    });

    test('100%: shares of the absolute sum, so a category with a negative stops short of the top, and a zero total lies flat', () => {
        const mixed: ChartData = {
            categories: ['A', 'B', 'C'],
            series: [series('S1', [1, 3, 0]), series('S2', [3, -1, 0])],
        };
        const out = layout('area', { ...nameless, plots: plots('percent') }, { data: mixed });
        const base = Math.max(...lines(out, 'gridline').map((shape) => shape.y));
        const top = plotTop(out);
        const at = (share: number) => near(base - share * (base - top));
        expect(ys(one(out, 'line', '0:0'))).toEqual([0.25, 0.75, 0].map(at));
        expect(ys(one(out, 'line', '1:0'))).toEqual([1, 0.5, 0].map(at));
        expect(numbersIn(out).every(Number.isFinite)).toBe(true);
        expect(out.labels.some((placed) => placed.text === '100%')).toBe(true);
    });

    describe('blanks', () => {
        const blank = { categories: ['A', 'B', 'C', 'D', 'E'], series: [series('S', [1, 2, null, 4, 5])] };
        const of = (blanks: ChartSpec['chart']['blanks'], chartData: ChartData = blank, stacking = 'none' as const) =>
            layout('area', { ...nameless, chart: { blanks }, plots: plots(stacking) }, { data: chartData });

        test("a plain area breaks at a blank under 'gap', each run closed to the baseline with upright ends", () => {
            const out = of('gap');
            expect(lines(out, 'area').map((shape) => shape.id)).toEqual(['c1:area:0:0', 'c1:area:0:3']);
            expect(lines(out, 'line').map((shape) => parsePoints(shape.points).length)).toEqual([2, 2]);
            for (const fill of lines(out, 'area')) {
                const around = scene(fill);
                expect(around[3].x).toBeCloseTo(around[0].x, 1);
                expect(around[2].x).toBeCloseTo(around[1].x, 1);
            }
        });

        test("'zero' slopes the area to the baseline and 'span' bridges the blank", () => {
            const zero = of('zero');
            const base = Math.max(...lines(zero, 'gridline').map((shape) => shape.y));
            expect(lines(zero, 'area')).toHaveLength(1);
            expect(ys(one(zero, 'line', '0:0'))[2]).toBeCloseTo(base, 1);
            const span = of('span');
            expect(lines(span, 'area')).toHaveLength(1);
            expect(parsePoints(one(span, 'line', '0:0').points)).toHaveLength(4);
        });

        test('a lone point between gaps draws no area and no edge, but keeps its label', () => {
            const lone = { ...blank, series: [series('S', [1, null, 3, null, 5])] };
            const out = layout('area', { ...nameless, series: labeled(lone) }, { data: lone });
            expect([...lines(out, 'area'), ...lines(out, 'line')]).toEqual([]);
            expect(['1', '3', '5'].every((text) => out.labels.some((placed) => placed.text === text))).toBe(true);
        });

        test('a stacked blank is 0 whatever the blanks setting, so every layer runs unbroken', () => {
            const two = { ...blank, series: [series('S1', [1, 2, null, 4, 5]), series('S2', [1, 1, 1, 1, 1])] };
            for (const blanks of ['gap', 'zero', 'span'] as const) {
                for (const stacking of ['stacked', 'percent'] as const) {
                    const out = layout(
                        'area',
                        { ...nameless, chart: { blanks }, plots: plots(stacking) },
                        { data: two },
                    );
                    const base = Math.max(...lines(out, 'gridline').map((shape) => shape.y));
                    expect(lines(out, 'area').map((shape) => shape.id)).toEqual(['c1:area:0:0', 'c1:area:1:0']);
                    expect(ys(one(out, 'line', '0:0'))).toHaveLength(5);
                    expect(ys(one(out, 'line', '0:0'))[2]).toBeCloseTo(base, 1);
                    expect(ys(one(out, 'line', '1:0'))[2]).toBeLessThan(base);
                }
            }
        });
    });

    test('an area draws no markers and no smooth line, whatever its series say', () => {
        const styles = Object.fromEntries(
            data.series.map(({ id }) => [
                id,
                style({ marker: { visible: true }, line: { smooth: true, widthPx: null } }),
            ]),
        );
        const out = layout('area', { ...bare, series: styles }, { data });
        expect(ofPart(out, 'marker')).toEqual([]);
        for (const shape of [...lines(out, 'line'), ...lines(out, 'area')]) expect(shape.roundness).toBe('sharp');
    });

    test('a hatched area hatches its fill at the series width with no outline; an unfilled one draws only its edge', () => {
        const hatched = layout('area', bare, { data, look: { seriesFillStyle: 'hachure', seriesStrokeWidth: 3 } });
        for (const fill of lines(hatched, 'area')) {
            expect([fill.strokeColor, fill.strokeWidth, fill.opacity]).toEqual(['transparent', 3, 30]);
            expect(parseFill(fill.fill).style).toBe('hachure');
        }
        const none = layout('area', bare, { data, look: { seriesFillStyle: 'none' } });
        expect(lines(none, 'area')).toEqual([]);
        expect(lines(none, 'line')).toHaveLength(2);
    });

    test('a plain area labels above each point; a stacked one in the middle of its layer, and a thin layer none', () => {
        const big = { width: 800, height: 500 };
        const gap = chartFontSize(800, 500) / 2;
        const textOf = (out: ChartLayout, text: string) => {
            const found = out.labels.find((placed) => placed.text === text);
            if (!found) throw new Error(`no label ${text}`);
            return labelBounds(found);
        };
        const plain = layout('area', { ...bare, series: labeled(data) }, { ...big, data });
        const [, point] = scene(one(plain, 'line', '1:0'));
        const above = textOf(plain, '-15');
        expect((above.left + above.right) / 2).toBeCloseTo(point.x, 1);
        expect(point.y - above.bottom).toBeCloseTo(gap, 1);

        const stack: ChartData = {
            categories: ['A', 'B'],
            series: [series('S1', [30.5, 100.5]), series('S2', [60.5, 1.5]), series('S3', [9.5, 100.5])],
        };
        const out = layout(
            'area',
            { ...bare, plots: plots('stacked'), series: labeled(stack) },
            { ...big, data: stack },
        );
        const [low] = scene(one(out, 'line', '0:0'));
        const [high] = scene(one(out, 'line', '1:0'));
        const middle = textOf(out, '60.5');
        expect((middle.left + middle.right) / 2).toBeCloseTo(low.x, 1);
        expect((middle.top + middle.bottom) / 2).toBeCloseTo((low.y + high.y) / 2, 1);
        expect(out.labels.some((placed) => placed.text === '1.5')).toBe(false);
        expect(out.labels.some((placed) => placed.text === '100.5')).toBe(true);
    });
});
