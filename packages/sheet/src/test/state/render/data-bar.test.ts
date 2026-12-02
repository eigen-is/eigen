import { describe, expect, test } from 'bun:test';
import type { DataBar } from '../../../engine/conditional-format';
import { drawDataBar } from '../../../state/render/data-bar';

// The fills, gradients and outlines a bar paints, as a canvas would be asked for them.
function painted(bar: DataBar): string[] {
    const calls: string[] = [];
    const ctx = {
        set fillStyle(v: unknown) {
            calls.push(`fill ${String(v)}`);
        },
        set strokeStyle(v: unknown) {
            calls.push(`stroke ${String(v)}`);
        },
        createLinearGradient: (x0: number, _y0: number, x1: number) => ({
            addColorStop: (at: number, color: string) => calls.push(`stop ${x0}-${x1} ${at} ${color}`),
            toString: () => `gradient ${x0}-${x1}`,
        }),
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
    return calls.filter(
        (c) => c.startsWith('fill') || c.startsWith('stop') || c.startsWith('rect') || c.startsWith('stroke '),
    );
}

describe('drawDataBar', () => {
    test('a negative bar is red, fading from white with two colors, and ends at the axis', () => {
        expect(painted({ valueType: 'minus', valueLen: 0.5, format: ['#00f', '#0f0'], minusLen: 0.4 })).toEqual([
            'stop 30-50 0 #ffffff',
            'stop 30-50 1 #ff0000',
            'fill gradient 30-50',
            'rect 30 20 20 8',
            'stroke #ff0000',
        ]);
        expect(painted({ valueType: 'minus', valueLen: 1, format: ['#00f'], minusLen: 0.4 })).toEqual([
            'fill #ff0000',
            'rect 10 20 40 8',
            'stroke #ff0000',
        ]);
    });

    test('a positive bar takes the rule colors from the axis on', () => {
        expect(
            painted({ valueType: 'plus', valueLen: 0.5, format: ['#00f', '#0f0'], plusLen: 1, minusLen: 0 }),
        ).toEqual(['stop 10-60 0 #00f', 'stop 10-60 1 #0f0', 'fill gradient 10-60', 'rect 10 20 50 8', 'stroke #00f']);
        expect(painted({ valueType: 'plus', valueLen: 0.5, format: ['#00f'], plusLen: 0.6, minusLen: 0.4 })).toEqual([
            'fill #00f',
            'rect 50 20 30 8',
            'stroke #00f',
        ]);
    });
});
