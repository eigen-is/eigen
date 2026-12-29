import { describe, expect, test } from 'bun:test';
import {
    MAX_PATH_BYTES,
    MAX_PATH_COMMANDS,
    PATH_COORD_MAX,
    PATH_COORD_MIN,
    parsePathCommands,
} from '@workspace/lib/vector';
import type { Budget } from '../../../lib/core/budget';
import { budget } from '../../../lib/core/budget';
import type { DrawnPath, GeometryPath, Subpath } from '../../../lib/import/slides/geometry';
import { closedPath, geometriesOf, MAX_SHAPE_PATHS, unitBox } from '../../../lib/import/slides/geometry';

// A shape's subpaths, spelled as a path in its unit box → what the canvas path elements store.

const subpathsOf = (path: string): Subpath[] => {
    const subpaths: Subpath[] = [];
    for (const { op, points } of parsePathCommands(path) ?? []) {
        const open = subpaths[subpaths.length - 1];
        if (op === 'M') subpaths.push({ start: points[0], segments: [], closed: false });
        else if (op === 'Z') open.closed = true;
        else open.segments.push({ op, points });
    }
    return subpaths;
};
const filled = (path: string): DrawnPath => ({ filled: true, stroked: true, subpaths: subpathsOf(path) });
const line = (path: string): DrawnPath => ({ filled: false, stroked: true, subpaths: subpathsOf(path) });

const ENOUGH = 1_000_000;
const geometry = (...paths: DrawnPath[]) => geometriesOf(paths, budget(ENOUGH, 'Too large'));
const only = (path: DrawnPath): GeometryPath | undefined => {
    const found = geometry(path);
    expect(found?.length).toBe(1);
    return found?.[0];
};
const pathOf = (path: DrawnPath) => only(path)?.path;

// How much of a budget a call leaves unspent.
const leftAfter = (limit: number, read: (work: Budget) => unknown) => {
    const work = budget(limit, 'Too large');
    read(work);
    let [low, high] = [0, limit];
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (work.affords(middle)) low = middle;
        else high = middle - 1;
    }
    return low;
};

const rect = (x0: number, y0: number, x1: number, y1: number) =>
    `M ${x0} ${y0} L ${x1} ${y0} L ${x1} ${y1} L ${x0} ${y1} Z`;
const SQUARE = rect(0, 0, 1, 1);

test.each([
    ['a value is a fraction of its extent, to 4 decimals', 200, 300, 0.6667],
    ['NaN is 0', Number.NaN, 300, 0],
    ['a box of no extent has every value at 0', 200, 0, 0],
    ['far below the box is the least the canvas keeps', -1e9, 300, PATH_COORD_MIN],
    ['far above it is the most', 1e9, 300, PATH_COORD_MAX],
])('a coordinate in its box: %s', (_, value, extent, expected) => {
    const boxed = unitBox({ x: 0, y: 0, width: extent, height: extent });
    expect(boxed({ x: value, y: value })).toEqual({ x: expected, y: expected });
});

describe('the paths of a shape', () => {
    test('painting alike and apart concatenate, and each shade is a geometry of its own', () => {
        const [left, right] = [filled(rect(0, 0, 0.4, 1)), filled(rect(0.5, 0, 1, 1))];
        expect(geometry(left, right)).toEqual([
            { path: `${rect(0, 0, 0.4, 1)} ${rect(0.5, 0, 1, 1)}`, closed: true, filled: true, stroked: true },
        ]);
        expect(geometry(left, { ...right, shade: -0.4 })).toEqual([
            { path: rect(0, 0, 0.4, 1), closed: true, filled: true, stroked: true },
            { path: rect(0.5, 0, 1, 1), closed: true, filled: true, stroked: true, shade: -0.4 },
        ]);
    });

    test("filled, painting alike and overlapping stay apart, as the export's a:path fills even-odd", () => {
        // A wall, two bricks on it sharing an edge, and a third brick over the first: each joins the last alike
        // geometry it overlaps nothing of, so the order they draw in holds.
        const wall = filled(SQUARE);
        const bricks = [rect(0.1, 0.1, 0.3, 0.3), rect(0.3, 0.1, 0.5, 0.3), rect(0.2, 0.2, 0.4, 0.4)].map(filled);
        expect(geometry(wall, ...bricks)?.map((found) => found.path)).toEqual([
            SQUARE,
            `${rect(0.1, 0.1, 0.3, 0.3)} ${rect(0.3, 0.1, 0.5, 0.3)}`,
            rect(0.2, 0.2, 0.4, 0.4),
        ]);
        // Lines fill nothing, so overlapping they concatenate.
        expect(geometry(line('M 0 0 L 1 1'), line('M 1 0 L 0 1'))).toHaveLength(1);
    });

    test('past MAX_SHAPE_PATHS geometries, alike paths concatenate and one painting a new way leaves it undrawn', () => {
        const walls = (count: number) => Array.from({ length: count }, () => filled(SQUARE));
        const crossing = line('M 0 0 L 1 1');
        const stacked = geometry(...walls(MAX_SHAPE_PATHS + 5));
        expect(stacked).toHaveLength(MAX_SHAPE_PATHS);
        expect(stacked?.at(-1)?.path.split('M')).toHaveLength(7);
        expect(geometry(crossing, ...walls(MAX_SHAPE_PATHS + 5))).toHaveLength(MAX_SHAPE_PATHS);
        expect(geometry(...walls(MAX_SHAPE_PATHS), crossing)).toBeUndefined();
    });

    test('come filled first, the lines after: LibreOffice and Apache POI stroke over every fill', () => {
        const square: DrawnPath = { ...filled(SQUARE), stroked: false };
        expect(geometry(line('M 0.5 0 L 0.5 1'), square)?.map((found) => [found.filled, found.stroked])).toEqual([
            [true, false],
            [false, true],
        ]);
    });

    test('draw nothing without a subpath, and leave the shape undrawn where the budget could not cover one', () => {
        expect(geometry()).toBeUndefined();
        expect(geometry(filled(''))).toBeUndefined();
        expect(geometry(filled(''), filled(SQUARE))).toHaveLength(1);
        expect(geometry(filled(SQUARE), { filled: true, stroked: true, subpaths: undefined })).toBeUndefined();
    });

    test('keep the subpaths they were given as they were', () => {
        const first = line('M 0 0 L 1 1');
        geometry(first, line('M 1 0 L 0 1'));
        expect(first.subpaths).toEqual(subpathsOf('M 0 0 L 1 1'));
    });
});

describe('the winding of a filled path', () => {
    test('wound the other way is reversed, so each outermost contour winds clockwise', () => {
        const backwards = 'M 0.25 0.25 C 0.25 0.5 0.25 0.6 0.25 0.75 L 0.75 0.75 L 0.75 0.25 Z';
        expect(pathOf(filled(backwards))).toBe('M 0.75 0.25 L 0.75 0.75 L 0.25 0.75 C 0.25 0.6 0.25 0.5 0.25 0.25 Z');
        expect(pathOf(line(backwards))).toBe(backwards);
    });

    test("of a contour inside another is the other way, a hole, and of one inside that the first's way", () => {
        const square = (from: number, to: number) => rect(from, from, to, to);
        const backwards = (from: number, to: number) =>
            `M ${from} ${from} L ${from} ${to} L ${to} ${to} L ${to} ${from} Z`;
        expect(pathOf(filled(`${square(0, 1)} ${square(0.2, 0.8)} ${square(0.4, 0.6)}`))).toBe(
            'M 0 0 L 1 0 L 1 1 L 0 1 Z M 0.2 0.8 L 0.8 0.8 L 0.8 0.2 L 0.2 0.2 Z M 0.4 0.4 L 0.6 0.4 L 0.6 0.6 L 0.4 0.6 Z',
        );
        // Wound the other way round, each comes out the same way: only how deep it lies counts.
        expect(pathOf(filled(`${backwards(0, 1)} ${backwards(0.2, 0.8)} ${backwards(0.4, 0.6)}`))).toBe(
            'M 1 0 L 1 1 L 0 1 L 0 0 Z M 0.2 0.2 L 0.2 0.8 L 0.8 0.8 L 0.8 0.2 Z M 0.6 0.4 L 0.6 0.6 L 0.4 0.6 L 0.4 0.4 Z',
        );
        const lines = `${square(0, 1)} ${square(0.2, 0.8)}`;
        expect(pathOf(line(lines))).toBe(lines);
        expect(geometry(filled(square(0, 1)), filled(square(0.2, 0.8)))?.map((found) => found.path)).toEqual([
            square(0, 1),
            square(0.2, 0.8),
        ]);
    });

    test('of contours side by side is clockwise for each', () => {
        const backwards = 'M 0 0 L 0 0.4 L 0.4 0.4 L 0.4 0 Z';
        expect(pathOf(filled(`${backwards} ${rect(0.6, 0.6, 1, 1)}`))).toBe(
            'M 0.4 0 L 0.4 0.4 L 0 0.4 L 0 0 Z M 0.6 0.6 L 1 0.6 L 1 1 L 0.6 1 Z',
        );
    });

    test('of a contour sharing its first corner with the one around it is still a hole', () => {
        const outer = 'M 1 0 L 1 1 L 0 1 L 0 0 Z';
        expect(pathOf(filled(`${outer} M 1 0 L 0.5 0.5 L 0.5 0 Z`))).toBe(`${outer} M 0.5 0 L 0.5 0.5 L 1 0 Z`);
    });

    test('is not worked out for more subpaths than can fit', () => {
        const triangles = (count: number) => filled('M 0 0 L 0.01 0 L 0 0.01 Z '.repeat(count));
        expect(geometry(triangles(MAX_PATH_COMMANDS / 4))).toHaveLength(1);
        const left = leftAfter(ENOUGH, (work) =>
            expect(geometriesOf([triangles(MAX_PATH_COMMANDS / 2 + 1)], work)).toBeUndefined(),
        );
        expect(left).toBe(ENOUGH);
    });
});

test('a geometry is closed only when every subpath is; closedPath closes each', () => {
    const open = only(filled(`${SQUARE} M 0 0 L 0.5 0.5`));
    expect(open).toMatchObject({ closed: false, filled: true });
    expect(only(filled(`${SQUARE} M 0 0 L 0.5 0.5 Z`))).toMatchObject({ closed: true });
    expect(closedPath(open?.path ?? '')).toBe('M 0 0 L 1 0 L 1 1 L 0 1 Z M 0 0 L 0.5 0.5 Z');
    expect(closedPath('M 0 0 L 1 1 M 0.5 0 L 0 0.5 Z')).toBe('M 0 0 L 1 1 Z M 0.5 0 L 0 0.5 Z');
});

describe("a path past the canvas's caps", () => {
    // Points from the left edge to the right, every other one off the top edge by `amplitude`.
    const zigzag = (count: number, amplitude: (i: number) => number) =>
        `M 0 0 ${Array.from({ length: count }, (_, i) => `L ${(i + 1) / count} ${i % 2 === 0 ? amplitude(i + 1) : 0}`).join(' ')}`;

    test('drops points on the line between their neighbors and tiny steps', () => {
        expect(pathOf(filled(`${zigzag(1000, () => 0.0001)} L 1 1 Z`))).toBe('M 0 0 L 1 0 L 1 1 Z');
    });

    test('takes the least tolerance that fits', () => {
        const wobbly = (amplitude: number, tail = amplitude) =>
            pathOf(line(zigzag(600, (i) => (i > 500 ? tail : amplitude))));
        // A wobble of 0.0015 goes at the second, one of 0.003 at the third.
        expect(wobbly(0.0015)).toBe('M 0 0 L 1 0');
        expect(wobbly(0.003)).toBe('M 0 0 L 1 0');
        // The first drops the 0.0005 wobble and fits, so the 0.0015 one stays.
        expect(wobbly(0.0005, 0.0015)?.split('L').length).toBeGreaterThan(90);
    });

    test("loses a closed subpath's last line back to its start", () => {
        const bars = Array.from({ length: 100 }, (_, i) => {
            const [left, right] = [i / 100, i / 100 + 0.005];
            return `M ${left} 0 L ${right} 0 L ${right} 0.5 L ${left} 0.5 L ${left} 0 Z`;
        });
        const found = pathOf(filled(bars.join(' ')));
        expect(found?.startsWith('M 0 0 L 0.005 0 L 0.005 0.5 L 0 0.5 Z M 0.01 0 L')).toBe(true);
        expect(found?.split('Z').length).toBe(101);
    });

    test('has a flat curve as a line, and keeps a curved one', () => {
        const flat = Array.from({ length: 600 }, (_, i) => `Q ${(i + 0.7) / 600} 0 ${(i + 1) / 600} 0`);
        expect(pathOf(filled(`M 0 0 ${flat.join(' ')} C 1 0.5 0.5 1 0 1`))).toBe('M 0 0 L 1 0 C 1 0.5 0.5 1 0 1');
    });

    test('and still past them once simplified is undrawn', () => {
        expect(geometry(filled(zigzag(MAX_PATH_COMMANDS, () => 1)))).toBeUndefined();
        const within = `M 0 0 ${'L 0 1 '.repeat(MAX_PATH_COMMANDS - 1)}`;
        expect(pathOf(line(within))?.split('L').length).toBe(MAX_PATH_COMMANDS);
        // A filled one keeps room to close each subpath it leaves open.
        expect(pathOf(filled(within))).toBe('M 0 0 L 0 1');
        const closing = `M 0 0 ${'L 0 1 '.repeat(MAX_PATH_COMMANDS - 2)}`;
        expect(closedPath(pathOf(filled(closing)) ?? '').match(/[MLZ]/g)).toHaveLength(MAX_PATH_COMMANDS);
    });

    test('of its bytes alone is undrawn too', () => {
        const waves = (count: number) => {
            const curves = Array.from({ length: count }, (_, i) => {
                const x = i * 0.0024;
                return `C ${x + 0.0008} 0.9877 ${x + 0.0016} 0.0123 ${x + 0.0024} 0.5056`;
            });
            return geometry(filled(`M 0 0 ${curves.join(' ')}`));
        };
        expect(waves(300)?.[0].path.length).toBeLessThan(MAX_PATH_BYTES);
        // 401 commands, under MAX_PATH_COMMANDS: only the bytes refuse it.
        expect(waves(400)).toBeUndefined();
    });
});

describe('the budget', () => {
    const spent = (...paths: DrawnPath[]) => ENOUGH - leftAfter(ENOUGH, (work) => geometriesOf(paths, work));

    test("is charged a filled path's outline and its box against the alike geometry it may join, and lines nothing", () => {
        expect(spent(...Array.from({ length: 250 }, () => line('M 0 0 L 0.1 0.1')))).toBe(0);
        const triangle = (at: number) => filled(`M ${at} ${at} L ${at + 0.1} ${at} L ${at + 0.1} ${at + 0.1} Z`);
        const alone = spent(triangle(0));
        expect(alone).toBeGreaterThan(0);
        expect(spent(triangle(0), triangle(0.2))).toBeGreaterThan(2 * alone);
    });

    test('is charged each point a simplifying pass scans', () => {
        const zigzag = Array.from({ length: 1000 }, (_, i) => `L ${(i + 1) / 1000} ${i % 2 === 0 ? 0.0001 : 0}`);
        // The pass over its 1,000 segments, and that pass's scan of the points between the ends it keeps.
        const scanned = spent(line(`M 0 0 ${zigzag.join(' ')}`));
        expect(scanned).toBeGreaterThan(1500);
        expect(scanned).toBeLessThan(4000);
    });

    test("that can't cover a step is not spent on it, and the shape is undrawn", () => {
        // 500 curves of a closed line, whose chords are past it.
        const waves = Array.from({ length: 500 }, (_, i) => `C ${i / 500} 0 ${i / 500} 1 ${(i + 1) / 500} 0.5`);
        const curves = filled(`M 0 0.5 ${waves.join(' ')} Z`);
        expect(leftAfter(5000, (work) => expect(geometriesOf([curves], work)).toBeUndefined())).toBe(5000);
        // 1,000 lines past MAX_PATH_COMMANDS, whose simplifying pass is.
        const zigzag = Array.from({ length: 1000 }, (_, i) => `L ${(i + 1) / 1000} ${i % 2}`);
        const lines = line(`M 0 0 ${zigzag.join(' ')}`);
        expect(leftAfter(5000, (work) => expect(geometriesOf([lines], work)).toBeUndefined())).toBe(5000);
    });

    // A path costs its reader too, on the same budget, so read ahead it would take what the one before it needs.
    test('is charged for a path before the next is read, and past it none is', () => {
        const read: number[] = [];
        const paths = function* (work: Budget) {
            for (const at of [0, 1, 2]) {
                read.push(at);
                expect(work.spend(1)).toBe(true);
                yield filled(rect(0, 0, 0.5, 0.5));
            }
        };
        const work = budget(6, 'Too large');
        expect(geometriesOf(paths(work), work)).toBeUndefined();
        expect(read).toEqual([0, 1]);
    });
});
