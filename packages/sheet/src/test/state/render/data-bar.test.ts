import { describe, expect, test } from 'bun:test';
import type { DataBar } from '../../../engine/conditional-format';
import { drawDataBar } from '../../../state/render/data-bar';

// The fills and outlines a bar paints, as a canvas would be asked for them.
function painted(bar: DataBar): string[] {
    const calls: string[] = [];
    const ctx = {
        set fillStyle(v: unknown) {
            calls.push(`fill ${String(v)}`);
        },
        set strokeStyle(v: unknown) {
            calls.push(`stroke ${String(v)}`);
        },
        fillRect: (x: number, y: number, w: number, h: number) => calls.push(`rect ${x} ${y} ${w} ${h}`),
        strokeRect: (x: number, y: number, w: number, h: number) => calls.push(`outline ${x} ${y} ${w} ${h}`),
        beginPath: () => calls.push('begin'),
        moveTo: (x: number, y: number) => calls.push(`move ${x} ${y}`),
        lineTo: (x: number, y: number) => calls.push(`line ${x} ${y}`),
        stroke: () => calls.push('stroke'),
        closePath: () => {},
        lineWidth: 0,
    };
    // A fake canvas holds only what the painter asks of it.
    drawDataBar(ctx as unknown as CanvasRenderingContext2D, bar, 10, 20, 100, 8);
    return calls.filter((c) => c.startsWith('fill') || c.startsWith('rect') || c.startsWith('stroke '));
}

describe('drawDataBar', () => {
    test('a negative bar is red whatever the color, and ends at the axis', () => {
        expect(painted({ valueType: 'minus', valueLen: 0.5, color: '#00f', minusLen: 0.4 })).toEqual([
            'fill #ff0000',
            'rect 30 20 20 8',
            'stroke #ff0000',
        ]);
    });

    test('a positive bar takes the rule color from the axis on', () => {
        expect(painted({ valueType: 'plus', valueLen: 0.5, color: '#00f', plusLen: 1, minusLen: 0 })).toEqual([
            'fill #00f',
            'rect 10 20 50 8',
            'stroke #00f',
        ]);
        expect(painted({ valueType: 'plus', valueLen: 0.5, color: '#00f', plusLen: 0.6, minusLen: 0.4 })).toEqual([
            'fill #00f',
            'rect 50 20 30 8',
            'stroke #00f',
        ]);
    });
});
