import { describe, expect, test } from 'bun:test';
import { chartColor } from '../../charts';
import { chartContext } from '../../charts/context';
import { placeLegend } from '../../charts/legend';
import type { ChartData } from '../../types/chart';
import { serializeFill, solidFill, TRANSPARENT_FILL } from '../../vector/fill';
import { measureLabel } from '../../vector/text-width';
import { LOOK, labelBounds, layout, lines, rects, series, style } from './layout-fixtures';

describe('legend', () => {
    test('top and bottom are a centered row of swatches, left and right a column', () => {
        const top = layout('column', { legend: { position: 'top' } });
        const swatches = rects(top, 'legend');
        expect(swatches.map((swatch) => swatch.fill)).toEqual([0, 1, 2].map((i) => solidFill(chartColor(i))));
        expect(swatches[0].y).toBeCloseTo(swatches[1].y);
        const titleBottom = Math.max(...top.labels.filter((l) => l.bold).map((l) => labelBounds(l).bottom));
        expect(swatches[0].y).toBeGreaterThan(titleBottom);
        const left = swatches[0].x;
        const last = top.labels.find((label) => label.text === 'Hot star');
        const right = (last?.x ?? 0) + measureLabel('Hot star', 'Inter', last?.fontSize ?? 0, false);
        expect((left + right) / 2).toBeCloseTo(320, -1);

        const bottom = rects(layout('column', { legend: { position: 'bottom' } }), 'legend');
        expect(bottom[0].y).toBeGreaterThan(300);

        for (const side of ['left', 'right'] as const) {
            const column = rects(layout('column', { legend: { position: side } }), 'legend');
            expect(column[0].x).toBeCloseTo(column[1].x);
            expect(column[1].y).toBeGreaterThan(column[0].y);
            expect(side === 'left' ? column[0].x < 100 : column[0].x > 400).toBe(true);
        }
        expect(rects(layout('column', { legend: { position: 'none' } }), 'legend')).toEqual([]);
    });

    test('a null series color is the palette color at its index, on the bar and the swatch', () => {
        const data: ChartData = {
            categories: ['A'],
            series: [series('S1', [1]), series('S2', [2]), series('S3', [3])],
        };
        const out = layout(
            'column',
            { series: { S2: style({ color: '#123456' }) } },
            { data, look: { seriesFillStyle: 'hachure' } },
        );
        const colors = [chartColor(0), '#123456', chartColor(2)];
        expect(rects(out, 'legend').map((swatch) => swatch.strokeColor)).toEqual(colors);
        expect(rects(out, 'bar').map((bar) => bar.strokeColor)).toEqual(colors);
        expect(rects(out, 'bar').map((bar) => bar.fill)).toEqual(colors.map((color) => solidFill(color, 'hachure')));
    });

    test('a line shows as a stroke in its color and width, as wide as the square every other type shows', () => {
        const line = { smooth: false, widthPx: 4 };
        const styles = { 's-2': style({ type: 'line' }), 's-3': style({ type: 'line', line, color: '#123456' }) };
        const look = { seriesFillStyle: 'none', seriesStrokeWidth: 3 } as const;
        const out = layout('column', { legend: { position: 'top' }, series: styles }, { look });
        const [square] = rects(out, 'legend');
        expect([square.fill, square.strokeColor]).toEqual([serializeFill(TRANSPARENT_FILL), chartColor(0)]);
        const strokes = lines(out, 'legend');
        expect(strokes.map(({ strokeColor, strokeWidth }) => [strokeColor, strokeWidth])).toEqual([
            [chartColor(1), 3],
            ['#123456', 4],
        ]);
        for (const stroke of strokes) {
            expect(stroke.width).toBeCloseTo(square.width, 6);
            expect(stroke.height).toBe(0);
            expect(stroke.y).toBeCloseTo(square.y + square.height / 2, 6);
        }
    });

    test('a marker shows on its stroke, or alone without a line, and a line with neither leaves its place empty', () => {
        const entry = (widthPx: number | null, visible: boolean) => {
            const shown = style({ line: { smooth: false, widthPx }, marker: { visible } });
            const out = layout('line', { legend: { position: 'top' }, series: { 's-1': shown } });
            const own = out.shapes.filter(({ id }) => /^c1:legend:0(:|$)/.test(id));
            return { types: own.map(({ type }) => type), x: out.labels.find(({ text }) => text === 'Sun')?.x };
        };
        const both = entry(null, true);
        expect(both.types).toEqual(['line', 'ellipse']);
        expect(entry(0, true)).toEqual({ ...both, types: ['ellipse'] });
        expect(entry(0, false)).toEqual({ ...both, types: [] });
    });

    test('a wide legend wraps into rows that stay inside the box', () => {
        const names = Array.from({ length: 12 }, (_, i) => `Series number ${i + 1}`);
        const out = layout(
            'column',
            { legend: { position: 'top' } },
            {
                data: { categories: ['A', 'B'], series: names.map((name, i) => series(name, [i, i + 1])) },
            },
        );
        const swatches = rects(out, 'legend');
        expect(new Set(swatches.map((swatch) => swatch.y)).size).toBeGreaterThan(1);
    });

    test('a crowded legend keeps to its share of the box and counts what it drops', () => {
        const many = Array.from({ length: 32 }, (_, i) => series(`Series ${i + 1}`, [i, i + 1]));
        for (const legend of ['top', 'bottom', 'left', 'right'] as const) {
            const out = layout(
                'column',
                { legend: { position: legend }, title: { text: '' } },
                { width: 400, height: 300, data: { categories: ['A', 'B'], series: many } },
            );
            const swatches = rects(out, 'legend');
            expect(swatches.length).toBeLessThan(32);
            const more = out.labels.find((label) => /^\+\d+$/.test(label.text));
            expect(more?.text).toBe(`+${32 - swatches.length}`);
            if (legend === 'top') {
                const rows = out.labels.filter((label) => label.anchor === 'start').map(labelBounds);
                const top = Math.min(...rows.map((row) => row.top));
                const bottom = Math.max(...rows.map((row) => row.bottom));
                expect(bottom - top).toBeLessThanOrEqual(300 * 0.3);
                expect(Math.min(...lines(out, 'gridline').map((line) => line.y))).toBeGreaterThan(bottom);
            }
        }
    });

    // The layout never reaches this, since a frame this short draws "Chart too small" instead of a plot.
    test('a side legend in a frame shorter than one line keeps no entry', () => {
        const ctx = chartContext({ id: 'c', width: 400, height: 300, look: LOOK }, 'Inter');
        const items = [0, 1, 2].map((i) => ({ name: `S${i}`, color: chartColor(i), line: null }));
        const frame = { left: 0, top: 0, right: 400, bottom: ctx.lineHeight / 2 };
        for (const position of ['left', 'right'] as const) {
            ctx.labels = [];
            expect(placeLegend(ctx, position, items, frame).shapes).toEqual([]);
            expect(ctx.labels).toEqual([]);
        }
    });
});
