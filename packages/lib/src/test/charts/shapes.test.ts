import { describe, expect, test } from 'bun:test';
import { chartColor, chartFontSize } from '../../charts';
import type { ChartLook } from '../../types/chart';
import { isTransparentFill, parseFill, solidFill } from '../../vector/fill';
import type { SpecPatch } from './layout-fixtures';
import { layout, lines, marked, ofPart, rects, sampleData, slices } from './layout-fixtures';

describe('a mark is painted by the series fill style', () => {
    const legend: SpecPatch = { legend: { position: 'right' } };
    const colors = [chartColor(0), chartColor(1), chartColor(2)];
    const marks = (look: Partial<ChartLook>) => {
        const column = layout('column', legend, { look });
        const pie = layout('pie', legend, { look });
        return [...rects(column, 'bar'), ...rects(column, 'legend'), ...slices(pie), ...rects(pie, 'legend')];
    };

    test('solid draws bars, slices and legend swatches with no outline, the bars filling their slots', () => {
        for (const mark of marks({ seriesFillStyle: 'solid', seriesStrokeWidth: 4 })) {
            expect([mark.id, mark.strokeColor, mark.strokeWidth]).toEqual([mark.id, 'transparent', 0]);
            expect(parseFill(mark.fill).style).toBe('solid');
        }
    });

    test.each(['hachure', 'cross-hatch', 'zigzag'] as const)(
        '%s outlines each in its own color at the series width',
        (seriesFillStyle) => {
            const all = marks({ seriesFillStyle, seriesStrokeWidth: 3 });
            for (const mark of all) {
                expect([mark.id, mark.fill]).toEqual([mark.id, solidFill(mark.strokeColor, seriesFillStyle)]);
                expect([mark.id, mark.strokeWidth]).toEqual([mark.id, 3]);
            }
            const column = layout('column', legend, { look: { seriesFillStyle } });
            expect(new Set(rects(column, 'bar').map((bar) => bar.strokeColor))).toEqual(new Set(colors));
            expect(rects(column, 'legend').map((swatch) => swatch.strokeColor)).toEqual(colors);
        },
    );

    test('none leaves each unfilled, outlined in its own color at the series width', () => {
        const all = marks({ seriesFillStyle: 'none', seriesStrokeWidth: 3 });
        expect(all.length).toBeGreaterThan(10);
        for (const mark of all) {
            expect([mark.id, isTransparentFill(parseFill(mark.fill))]).toEqual([mark.id, true]);
            expect([mark.id, mark.strokeColor === 'transparent', mark.strokeWidth]).toEqual([mark.id, false, 3]);
        }
    });

    test("an outline is held to half the mark's short side", () => {
        const column = layout('column', legend, { look: { seriesFillStyle: 'none', seriesStrokeWidth: 100 } });
        const pie = layout('pie', legend, {
            look: { seriesFillStyle: 'none', seriesStrokeWidth: 100 },
            width: 240,
            height: 160,
        });
        expect(slices(pie).length).toBeGreaterThan(3);
        for (const swatch of [...rects(column, 'legend'), ...rects(pie, 'legend')])
            expect(swatch.strokeWidth).toBeCloseTo(swatch.width / 2, 9);
        for (const slice of slices(pie)) expect(slice.strokeWidth).toBeCloseTo(slice.width / 2, 9);
        // A bar narrows by its outline, so its slot is its width plus that outline.
        for (const bar of rects(column, 'bar'))
            expect(bar.strokeWidth).toBeCloseTo((bar.width + bar.strokeWidth) / 2, 9);
    });

    test('a marker stays filled solid, outlined at the series width', () => {
        const data = sampleData('line');
        const out = layout(
            'line',
            { series: marked(data) },
            { look: { seriesFillStyle: 'none', seriesStrokeWidth: 3 } },
        );
        const markers = ofPart(out, 'marker');
        expect(markers.length).toBeGreaterThan(3);
        for (const marker of markers) {
            if (marker.type !== 'ellipse') throw new Error('expected an ellipse');
            expect(marker.fill).toBe(solidFill(marker.strokeColor, 'solid'));
            expect(marker.strokeWidth).toBe(3);
        }
    });

    test('the axes and gridlines draw in the axis color and width whatever the series fill style', () => {
        for (const seriesFillStyle of ['solid', 'cross-hatch', 'none'] as const) {
            const look = { seriesFillStyle, axisColor: '#336699', axisWidth: 4, strokeColor: '#ff0000' };
            const out = layout('column', {}, { look });
            for (const rule of [...lines(out, 'gridline'), ...lines(out, 'baseline')])
                expect([rule.strokeColor, rule.strokeWidth]).toEqual(['#336699', 4]);
        }
    });
});

describe('a shape starts its text in the chart font', () => {
    test('bars, markers and slices hold no text, in the chart font and size and its label color', () => {
        const font = { chart: { fontFamily: 'Inter' } };
        const text = { html: '', fontFamily: 'Inter', fontSize: chartFontSize(640, 400), color: '#336699' };
        const paint = { look: { color: '#336699' } };
        const column = layout('column', font, paint);
        const line = layout('line', { ...font, series: marked(sampleData('line')) }, paint);
        const pie = layout('pie', font, paint);
        const shapes = [...rects(column, 'bar'), ...ofPart(line, 'marker'), ...slices(pie)];
        expect(new Set(shapes.map((shape) => shape.type))).toEqual(new Set(['rectangle', 'ellipse', 'pie']));
        for (const shape of shapes) expect([shape.id, shape]).toEqual([shape.id, expect.objectContaining(text)]);
    });
});
