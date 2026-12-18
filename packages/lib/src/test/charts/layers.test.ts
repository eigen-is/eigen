import { describe, expect, test } from 'bun:test';
import { chartColor, layoutChart } from '../../charts';
import { chartSeriesGroups } from '../../charts/layers';
import type { CellRangeRef, ChartData, ChartLabel, ChartLayout, ChartSeriesStyle, ChartSpec } from '../../types/chart';
import { parsePoints } from '../../vector/points';
import type { SpecPatch } from './layout-fixtures';
import {
    LOOK,
    labelBounds,
    layout,
    lines,
    numbersIn,
    ofPart,
    overlaps,
    plots,
    rects,
    SIZES,
    series,
    style,
    within,
} from './layout-fixtures';
import { chart } from './spec-fixtures';

const data: ChartData = {
    categories: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'],
    series: [
        series('Revenue', [120, 150, 90, 200, 170, 210]),
        series('Cost', [80, 90, 85, 120, -20, 130]),
        series('Margin', [0.33, 0.4, 0.06, 0.4, 0.15, 0.38]),
    ],
};
type Styles = Record<string, Partial<ChartSeriesStyle>>;
const PERCENT = { labels: { format: '0%' } };

// The styles the names give, over an untitled chart whose second axis reads in percents.
function mix(styles: Styles, patch: SpecPatch = {}): SpecPatch {
    const own = Object.entries(styles).map(([name, over]) => [name, style(over)]);
    return { ...patch, series: Object.fromEntries(own), axes: { x: {}, y: {}, y2: PERCENT, ...patch.axes } };
}

const COLUMNS_AND_LINE = mix({ Margin: { type: 'line', yAxis: 'y2' } });

const tickCenter = (out: ChartLayout, text: string, anchor: ChartLabel['anchor']) => {
    const found = out.labels.find((label) => label.text === text && label.anchor === anchor);
    if (!found) throw new Error(`no ${text} label`);
    const { top, bottom } = labelBounds(found);
    return (top + bottom) / 2;
};
const pointsOf = (out: ChartLayout, id: string) =>
    lines(out, 'line')
        .filter((line) => line.id.startsWith(`c1:line:${id}:`))
        .flatMap((line) => parsePoints(line.points).map(({ x, y }) => ({ x: x + line.x, y: y + line.y })));
const bar = (out: ChartLayout, id: string) => {
    const found = rects(out, 'bar').find((shape) => shape.id === `c1:bar:${id}`);
    if (!found) throw new Error(`no bar ${id}`);
    return found;
};

describe('layers', () => {
    test('series group by type and axis in paint order, each group in series order', () => {
        const groups = chartSeriesGroups(
            chart({
                data: { source: 'inline', ...data, series: [...data.series, series('Plan', [1]), series('Goal', [1])] },
                series: {
                    Revenue: style({ yAxis: 'y2' }),
                    Cost: style({ type: 'line', yAxis: 'y2' }),
                    Margin: style({ type: 'line' }),
                    Plan: style({ type: 'area' }),
                    Goal: style({ yAxis: 'y2' }),
                },
            }),
        );
        expect(groups).toEqual([
            { type: 'area', axis: 'y', ids: ['Plan'] },
            { type: 'column', axis: 'y2', ids: ['Revenue', 'Goal'] },
            { type: 'line', axis: 'y', ids: ['Margin'] },
            { type: 'line', axis: 'y2', ids: ['Cost'] },
        ]);
    });

    test('areas draw under columns, columns under lines, and markers over every line, whatever the series order', () => {
        const styles = {
            Revenue: { type: 'line', marker: { visible: true } },
            Margin: { type: 'area', yAxis: 'y2' },
        } as const;
        const out = layout('column', mix(styles), { data });
        const parts = out.shapes.map(({ id }) => id.split(':').slice(1, 3).join(':'));
        expect([...new Set(parts.filter((part) => /^(area|bar|line|marker)/.test(part)))]).toEqual([
            'area:2',
            'line:2',
            'bar:1',
            'line:0',
            'marker:0',
        ]);
        const marker = { visible: true };
        const both = layout('line', mix({ Revenue: { marker }, Cost: { yAxis: 'y2', marker } }), { data });
        const kinds = both.shapes.map(({ id }) => id.split(':')[1]);
        expect(kinds.lastIndexOf('line')).toBeLessThan(kinds.indexOf('marker'));
    });

    test('points sit at the band centers beside a column, even when the axis stores onTicks', () => {
        const patch = mix({ Cost: { type: 'area' } }, { axes: { x: { scale: { placement: 'onTicks' } } } });
        const out = layout('column', patch, { data });
        const last = bar(out, '2:0');
        expect(pointsOf(out, '1')[0].x).toBeCloseTo((bar(out, '0:0').x + last.x + last.width) / 2, 6);
    });

    test('a line draws at its own width, an area its edge, and 0 draws no line but keeps the markers', () => {
        const line = { smooth: false, widthPx: 5 };
        const hidden = { line: { ...line, widthPx: 0 }, marker: { visible: true } };
        const out = layout('line', mix({ Revenue: { line }, Cost: { type: 'area', line }, Margin: hidden }), { data });
        expect(lines(out, 'line').map(({ id, strokeWidth }) => [id, strokeWidth])).toEqual([
            ['c1:line:1:0', 5],
            ['c1:line:0:0', 5],
        ]);
        expect(ofPart(out, 'marker')).toHaveLength(6);
    });
});

describe('two value axes', () => {
    test('the first reads left and the second right, each from its own ticks, with gridlines from the first', () => {
        const out = layout('column', COLUMNS_AND_LINE, { data });
        const plot = lines(out, 'baseline')[0];
        const right = out.labels.filter(({ text }) => text.endsWith('%'));
        expect(right.length).toBeGreaterThan(2);
        for (const label of right) expect(labelBounds(label).left).toBeGreaterThan(plot.x + plot.width);
        const left = out.labels.filter(({ text, anchor }) => anchor === 'end' && /^-?\d+$/.test(text));
        for (const label of left) expect(labelBounds(label).right).toBeLessThan(plot.x);
        // The baseline stands in for zero's gridline.
        expect(ofPart(out, 'gridline')).toHaveLength(left.length - 1);
        expect(plot.y).toBeCloseTo(tickCenter(out, '0', 'end'), 6);
        expect(bar(out, '0:0').y + bar(out, '0:0').height).toBeCloseTo(plot.y, 6);
        expect(pointsOf(out, '2')[1].y).toBeCloseTo(tickCenter(out, '40%', 'start'), 6);
    });

    test('everything on the second: no axis on the left, and its own gridlines, baseline and title', () => {
        const all = { Revenue: { yAxis: 'y2' }, Cost: { yAxis: 'y2' }, Margin: { yAxis: 'y2' } } as const;
        const titles = { y: { title: { text: 'Unused' } }, y2: { title: { text: 'Euro' } } };
        const out = layout('column', mix(all, { axes: titles }), { data });
        const plot = lines(out, 'baseline')[0];
        expect(plot.x).toBeLessThan(20);
        expect(out.labels.some(({ text }) => text === 'Unused')).toBe(false);
        expect(out.labels.some(({ anchor }) => anchor === 'end')).toBe(false);
        expect(ofPart(out, 'gridline').length).toBeGreaterThan(2);
        expect(plot.y).toBeCloseTo(tickCenter(out, '0', 'start'), 6);
        expect(out.labels.find(({ text }) => text === 'Euro')).toMatchObject({ rotate: -90 });
    });

    test('both titles stand upright at the outer sides, off the other labels', () => {
        const axes = { y: { title: { text: 'Euro' } }, y2: { title: { text: 'Share' }, ...PERCENT } };
        const out = layout('column', mix({ Margin: { type: 'line', yAxis: 'y2' } }, { axes }), { data });
        const titles = out.labels.filter(({ text }) => text === 'Euro' || text === 'Share');
        expect(titles.map(({ rotate }) => rotate)).toEqual([-90, -90]);
        const [left, right] = titles.map(labelBounds);
        expect(left.right).toBeLessThan(lines(out, 'baseline')[0].x);
        expect(640 - right.right).toBeCloseTo(left.left, 6);
        for (const title of [left, right]) {
            const others = out.labels.filter((label) => !titles.includes(label)).map(labelBounds);
            expect(others.filter((other) => overlaps(title, other))).toEqual([]);
        }
    });

    test('a hidden second axis gives its room to the plot and keeps its scale', () => {
        const shown = layout('column', COLUMNS_AND_LINE, { data });
        const axes = { y2: { ...PERCENT, visible: false } };
        const hidden = layout('column', mix({ Margin: { type: 'line', yAxis: 'y2' } }, { axes }), { data });
        expect(hidden.labels.some(({ text }) => text.endsWith('%'))).toBe(false);
        expect(lines(hidden, 'baseline')[0].width).toBeGreaterThan(lines(shown, 'baseline')[0].width);
        expect(pointsOf(hidden, '2').map(({ y }) => y)).toEqual(pointsOf(shown, '2').map(({ y }) => y));
    });

    test('each axis keeps its own min and max', () => {
        const axes = { y: { scale: { max: 400 } }, y2: { ...PERCENT, scale: { max: 0.8 } } };
        const out = layout('column', mix({ Margin: { type: 'line', yAxis: 'y2' } }, { axes }), { data });
        expect(tickCenter(out, '400', 'end')).toBeCloseTo(tickCenter(out, '80%', 'start'), 6);
    });

    test('an axis takes in zero for a column or an area on it, and fits its data for lines alone', () => {
        const close = { categories: ['A', 'B'], series: [series('S', [90, 100]), series('T', [90, 100])] };
        const zeros = (type: 'line' | 'area' | 'column') => {
            const out = layout('line', mix({ T: { type, yAxis: 'y2' } }, { axes: { y2: {} } }), { data: close });
            const has = (anchor: ChartLabel['anchor']) =>
                out.labels.some((label) => label.anchor === anchor && label.text === '0');
            return [has('end'), has('start')];
        };
        expect(zeros('line')).toEqual([false, false]);
        expect(zeros('column')).toEqual([false, true]);
        expect(zeros('area')).toEqual([false, true]);
    });

    test('a range series without values draws no axis, and the others keep their colors', () => {
        const ref: CellRangeRef = { sheetId: 's', row: [0, 1], column: [1, 1] };
        const base = chart({
            data: {
                source: 'range',
                categories: null,
                series: [
                    { id: 'a', name: 'A', values: ref },
                    { id: 'b', name: 'B', values: null },
                    { id: 'c', name: 'C', values: ref },
                ],
            },
        });
        const spec: ChartSpec = {
            ...base,
            axes: { ...base.axes, y2: { ...base.axes.y2, title: { text: 'Gone' } } },
            series: { a: style({}), b: style({ yAxis: 'y2' }), c: style({ type: 'line' }) },
        };
        const resolved = { categories: ['1', '2'], series: [series('a', [1, 2]), series('c', [2, 3])] };
        const out = layoutChart({ id: 'c1', spec, data: resolved, width: 640, height: 400, look: LOOK });
        expect(out.labels.some(({ text }) => text === 'Gone')).toBe(false);
        expect(rects(out, 'bar')[0].fill).toContain(chartColor(0));
        expect(lines(out, 'line')[0].strokeColor).toBe(chartColor(2));
    });

    test('a series of blanks on the second axis draws it from 0 to 1 and no mark', () => {
        for (const type of ['line', 'column', 'area'] as const) {
            const blank = { ...data, series: [data.series[0], series('None', [null, null])] };
            const out = layout('column', mix({ None: { type, yAxis: 'y2' } }), { data: blank });
            const right = out.labels.filter(({ text }) => text.endsWith('%')).map(({ text }) => text);
            expect([right[0], right.at(-1)]).toEqual(['0%', '100%']);
            expect(out.shapes.some(({ id }) => /^c1:(bar|line|area):1:/.test(id))).toBe(false);
            expect(numbersIn(out).every(Number.isFinite)).toBe(true);
        }
    });
});

describe('columns on both axes', () => {
    test('stand side by side in series order and fill the group, each from its own zero', () => {
        const out = layout('column', mix({ Cost: { yAxis: 'y2' } }, { axes: { y2: {} } }), { data });
        const slots = [0, 1, 2].map((s) => bar(out, `${s}:0`));
        for (const i of [1, 2]) expect(slots[i].x).toBeCloseTo(slots[i - 1].x + slots[i - 1].width, 6);
        const step = bar(out, '0:1').x - slots[0].x;
        expect(slots[2].x + slots[2].width - slots[0].x).toBeCloseTo(0.618 * step, 6);
        const zero = tickCenter(out, '0', 'start');
        expect(slots[1].y + slots[1].height).toBeCloseTo(zero, 6);
        expect(bar(out, '1:4').y).toBeCloseTo(zero, 6);
        expect(zero).not.toBeCloseTo(lines(out, 'baseline')[0].y, 0);
    });

    test('a stack takes one slot on each axis, and a line takes none', () => {
        const four = { ...data, series: [...data.series, series('Tax', [10, 20, 10, 20, 10, 20])] };
        const styles = { Cost: { yAxis: 'y2' }, Margin: { type: 'line' }, Tax: { yAxis: 'y2' } } as const;
        const out = layout('column', mix(styles, { plots: plots('stacked') }), { data: four });
        const [left, right, top] = ['0:0', '1:0', '3:0'].map((id) => bar(out, id));
        expect(right.x).toBeCloseTo(left.x + left.width, 6);
        expect([top.x, top.width]).toEqual([right.x, right.width]);
        expect(top.y + top.height).toBeCloseTo(right.y, 6);
    });

    test('a reversed category axis turns the slots with it', () => {
        const axes = { x: { scale: { reversed: true } } };
        const out = layout('column', mix({ Cost: { yAxis: 'y2' } }, { axes }), { data });
        expect(bar(out, '0:0').x).toBeGreaterThan(bar(out, '1:0').x);
    });

    test('a bar chart has one value axis, whatever axis its series store', () => {
        const moved = layout('bar', mix({ Cost: { yAxis: 'y2' } }), { data });
        expect(moved).toEqual(layout('bar', mix({}), { data }));
    });
});

describe('a 100% stack beside other layers', () => {
    const mixed: ChartData = {
        categories: ['A', 'B'],
        series: [series('S', [30, 50]), series('T', [10, 50]), series('Raw', [5000, 2500])],
    };
    const percent = (styles: Styles, patch: SpecPatch = {}) => mix(styles, { plots: plots('percent'), ...patch });

    test('on one axis the raw line keeps its value and the columns their shares', () => {
        const out = layout('column', percent({ Raw: { type: 'line' } }), { data: mixed });
        const zero = lines(out, 'baseline')[0].y;
        const perUnit = (zero - pointsOf(out, '2')[0].y) / 5000;
        expect(pointsOf(out, '2')[1].y).toBeCloseTo(zero - 2500 * perUnit, 1);
        expect(bar(out, '0:0').height).toBeCloseTo(0.75 * perUnit, 6);
        expect(bar(out, '1:0').height).toBeCloseTo(0.25 * perUnit, 6);
    });

    test('on an axis apart the shares fill their own axis', () => {
        const spec = percent({ Raw: { type: 'line', yAxis: 'y2' } }, { axes: { y2: {} } });
        const out = layout('column', spec, { data: mixed });
        expect(bar(out, '1:0').y).toBeCloseTo(tickCenter(out, '100%', 'end'), 6);
        expect(pointsOf(out, '2')[0].y).toBeCloseTo(tickCenter(out, '5,000', 'start'), 6);
    });

    test('every label on an axis of shares reads its raw value in the source format, the other axis in its own', () => {
        const labels = { visible: true };
        const axes = { y: { labels: { format: '0.0%' } }, y2: { labels: { format: '0.00' } } };
        const big = { width: 1200, height: 900, data: mixed, sourceFormats: { y: '#,##0', y2: '0' } };
        const texts = (yAxis: 'y' | 'y2') => {
            const styles = { S: { labels }, Raw: { type: 'line', yAxis, labels } } as const;
            const out = layout('column', percent(styles, { axes }), big);
            return out.labels.filter(({ anchor }) => anchor === 'middle').map(({ text }) => text);
        };
        expect(texts('y')).toContain('5,000');
        expect(texts('y2')).toEqual(expect.arrayContaining(['30', '5000.00']));
    });
});

test('a combo stays inside the box with its labels apart at every size', () => {
    const labels = { visible: true };
    const styles = {
        Revenue: { labels },
        Cost: { type: 'area', labels },
        Margin: { type: 'line', yAxis: 'y2', labels },
    } as const;
    const axes = { y: { title: { text: 'Euro' } }, y2: { ...PERCENT, title: { text: 'Share' } } };
    for (const [width, height] of SIZES) {
        const boxes = layout('column', mix(styles, { axes }), { data, width, height }).labels.map(labelBounds);
        for (const box of boxes) expect(within(box, width, height)).toBe(true);
        for (const [i, box] of boxes.entries())
            for (const other of boxes.slice(i + 1)) expect(overlaps(box, other)).toBe(false);
    }
});
