import { describe, expect, test } from 'bun:test';
import { FLAT_CHART_LOOK, readChartLook } from '../../charts';
import type { ChartLook } from '../../types/chart';
import { CHART_LOOK_FIELDS } from '../../types/chart';
import { isTransparentColor, isTransparentFill, parseFill, serializeFill } from '../../vector/fill';

const SKETCH: ChartLook = {
    fill: serializeFill({ type: 'gradient', from: '#ffeeaa', to: 'transparent', angle: 90, style: 'cross-hatch' }),
    strokeColor: '#112233',
    strokeWidth: 3,
    strokeStyle: 'dotted',
    corners: 'round',
    roughness: 2,
    seed: 1234,
    color: '#ffffff',
    axisColor: '#336699',
    axisWidth: 4,
    axisStyle: 'dashed',
    seriesFillStyle: 'none',
    seriesStrokeWidth: 1.5,
};

describe('FLAT_CHART_LOOK', () => {
    test("is Google's flat look: no background, no border, straight corners, solid marks, no sketch", () => {
        expect(isTransparentFill(parseFill(FLAT_CHART_LOOK.fill))).toBe(true);
        expect(isTransparentColor(FLAT_CHART_LOOK.strokeColor)).toBe(true);
        expect(FLAT_CHART_LOOK).toMatchObject({
            corners: 'straight',
            color: '#202124',
            axisColor: '#757575',
            axisWidth: 2,
            axisStyle: 'solid',
            seriesFillStyle: 'solid',
            seriesStrokeWidth: 2,
            roughness: 0,
            seed: 1,
        });
    });

    test('names exactly the look fields a canvas chart stores', () => {
        expect(Object.keys(FLAT_CHART_LOOK)).toEqual([...CHART_LOOK_FIELDS]);
    });
});

describe('readChartLook', () => {
    test('a chart that stores no look reads flat', () => {
        expect(readChartLook({})).toEqual(FLAT_CHART_LOOK);
        expect(readChartLook(Object.fromEntries(CHART_LOOK_FIELDS.map((field) => [field, null])))).toEqual(
            FLAT_CHART_LOOK,
        );
    });

    test('keeps every stored field, a gradient and its hatch included, and nothing else', () => {
        expect(readChartLook({ ...SKETCH, spec: '{}', width: 3 })).toEqual(SKETCH);
    });

    test('reads a stored Y.Map as it reads a record', () => {
        expect(readChartLook(new Map(Object.entries(SKETCH)))).toEqual(SKETCH);
    });

    test.each(CHART_LOOK_FIELDS.filter((field) => field !== 'fill'))('a broken %s reads flat', (field) => {
        expect(readChartLook({ ...SKETCH, [field]: 'url(#x)' })[field]).toEqual(FLAT_CHART_LOOK[field]);
    });

    test('a broken fill reads as no background', () => {
        expect(readChartLook({ ...SKETCH, fill: '{"type":"solid","color":"url(#x)"}' }).fill).toBe(
            FLAT_CHART_LOOK.fill,
        );
    });

    // A peer, a paste or the clipboard writes these; the canvas reader's own validators clamp them.
    test('a width, a sketch or a seed out of range clamps as the canvas reader clamps it', () => {
        const look = readChartLook({ strokeWidth: -5, axisWidth: 500, seriesStrokeWidth: -1, roughness: 99, seed: 0 });
        expect(look).toMatchObject({ strokeWidth: 0, axisWidth: 100, seriesStrokeWidth: 0, roughness: 10, seed: 1 });
    });
});
