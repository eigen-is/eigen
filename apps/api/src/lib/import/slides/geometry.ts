// Turns a shape's subpaths, in its unit box, into what canvas path elements store: absolute M/L/C/Q/Z, filled nonzero.
// It winds each subpath by how deep it nests, so a contour inside another is a hole, concatenates the paths that paint
// alike, and simplifies a path past the canvas's caps. A deck's reader hands it the subpaths of its format's own
// geometry, such as a pptx's custGeom.

import {
    clamp,
    MAX_PATH_BYTES,
    MAX_PATH_COMMANDS,
    PATH_COORD_MAX,
    PATH_COORD_MIN,
    round4,
} from '@workspace/lib/vector';
import type { Budget } from '../../core/budget';

// A subpath is a move and a segment at least, so a filled path of more can never fit: its nesting is never worked out.
const MAX_SUBPATHS = MAX_PATH_COMMANDS / 2;

// Paths painting alike concatenate only while their boxes overlap none of the others': the canvas fills nonzero, but the
// pptx export writes the element as one a:path, which LibreOffice fills even-odd, so an overlap would come back a hole.
// A shape is this many geometries at most, so twice as many elements, a filled open one's fill and line apart: past it
// an alike path concatenates overlapping or not, and one painting a new way leaves the shape undrawn.
export const MAX_SHAPE_PATHS = 32;

// A curve's outline is its chords, as many as Wang's formula says keep within this fraction of the box of it, so a
// contour that close inside another still nests: ends and middles alone make an octagon 7.6% inside a circle.
const OUTLINE_TOLERANCE = 0.001;
const MAX_CURVE_CHORDS = 16;

// Past the caps, a point within a tolerance of the line its neighbors draw goes, as does a curve that bulges no more:
// the least of these, in fractions of the box, that fits. The corpus's largest, a 2,222-point map outline, fits at the
// last, 2 px on its slide.
const SIMPLIFY_TOLERANCES = [0.001, 0.002, 0.004];
// Each split halves a run at best; past this depth a run keeps its points, so a pass costs 16 scans of them at most.
const MAX_SIMPLIFY_DEPTH = 16;

// `filled` holds for an open path too: PowerPoint fills an unclosed subpath as if closed, as SVG does, so the element
// writer fills closedPath(path) and strokes the path as drawn; a filled path leaves room for those closes. `shade` draws
// the shape's fill shaded: blended toward white by a positive fraction, toward black by a negative one.
export type GeometryPath = { path: string; closed: boolean; filled: boolean; stroked: boolean; shade?: number };

export type Point = { x: number; y: number };
export type Segment = { op: 'L' | 'C' | 'Q'; points: Point[] };
// In the shape's unit box, with a segment at least. A reader takes every point through unitBox, so it is finite, in the
// range the canvas keeps and at 4 decimals: the canvas refuses a path with a NaN, and longer numbers fill its cap.
export type Subpath = { start: Point; segments: Segment[]; closed: boolean };

// How a path paints: its fill, its line or both.
type Paint = Omit<GeometryPath, 'path' | 'closed'>;
// A path as a format draws it, its subpaths undefined where the read's budget couldn't cover them.
export type DrawnPath = Paint & { subpaths: readonly Subpath[] | undefined };
type Painted = Paint & { subpaths: Subpath[]; boxes: Bounds[] };

// One geometry for each way the paths paint, the paths painting alike and apart concatenated, in the order they first
// draw but the filled before the lines, as LibreOffice and Apache POI stroke over every fill. Undefined when nothing is
// drawn, or past a cap or the read's budget, `work`: each path is charged to it before the next is taken.
export function geometriesOf(paths: Iterable<DrawnPath>, work: Budget): GeometryPath[] | undefined {
    const painted: Painted[] = [];
    const lastPainted = new Map<string, Painted>();
    for (const { filled, stroked, shade, subpaths: drawn } of paths) {
        if (!drawn || (filled && drawn.length > MAX_SUBPATHS)) return undefined;
        if (drawn.length === 0) continue;
        // An open line alone has no hole to wind, and its arrowheads follow the order of its points.
        const lone = drawn.length === 1 && !drawn[0].closed;
        const subpaths = filled && !lone ? windByNesting(drawn, work) : drawn;
        if (!subpaths) return undefined;
        const box = boundsOf(subpaths.flatMap(pointsOf));
        const key = `${filled} ${stroked} ${shade}`;
        const last = lastPainted.get(key);
        const full = painted.length >= MAX_SHAPE_PATHS;
        // Its box against each of the alike geometry's it may join.
        if (filled && last && !full && !work.spend(last.boxes.length)) return undefined;
        if (last && (!filled || full || !last.boxes.some((other) => overlap(box, other)))) {
            last.subpaths.push(...subpaths);
            last.boxes.push(box);
        } else if (full) return undefined;
        else {
            const started = { filled, stroked, shade, subpaths: [...subpaths], boxes: [box] };
            painted.push(started);
            lastPainted.set(key, started);
        }
    }
    const geometries: GeometryPath[] = [];
    for (const { filled, stroked, shade, subpaths } of painted) {
        let path = pathWithinCaps(subpaths, filled);
        const segments = subpaths.reduce((count, subpath) => count + subpath.segments.length, 0);
        for (const tolerance of SIMPLIFY_TOLERANCES) {
            if (path !== undefined) break;
            // The pass's own scan of the segments, then reduced's of each run's points at each depth it splits to.
            if (!work.affords(segments * (MAX_SIMPLIFY_DEPTH + 2))) return undefined;
            work.charge(segments);
            path = pathWithinCaps(
                subpaths.map((subpath) => simplified(subpath, tolerance, work)),
                filled,
            );
        }
        if (path === undefined) return undefined;
        const closed = subpaths.every((subpath) => subpath.closed);
        geometries.push(shade ? { path, closed, filled, stroked, shade } : { path, closed, filled, stroked });
    }
    return geometries.length > 0 ? geometries.sort((a, b) => Number(b.filled) - Number(a.filled)) : undefined;
}

// A filled path as the fill draws it, each subpath closed.
export function closedPath(path: string): string {
    return path
        .split(/ (?=M)/)
        .map((subpath) => (subpath.endsWith('Z') ? subpath : `${subpath} Z`))
        .join(' ');
}

// A box of no extent puts every point at its edge; NaN, from infinities canceling, at 0.
export function inBox(value: number, extent: number): number {
    const unit = extent > 0 ? value / extent : 0;
    return Number.isNaN(unit) ? 0 : round4(clamp(unit, PATH_COORD_MIN, PATH_COORD_MAX));
}

// Puts a point of a path's own space in the unit box of the shape the path spans, flipped across it where the shape is.
export function unitBox(
    { x, y, width, height }: { x: number; y: number; width: number; height: number },
    mirrored = false,
): (point: Point) => Point {
    return (point) => {
        const across = inBox(point.x - x, width);
        return { x: mirrored ? round4(1 - across) : across, y: inBox(point.y - y, height) };
    };
}

// Draws a path's subpaths command by command, in the path's own space. `boxed` puts a point of it in the shape's unit box.
export type Pen = {
    // Where the last command ended.
    readonly at: Point;
    move(to: Point): void;
    // The segment's points after the one the pen is at. One after a close begins where that subpath began.
    draw(op: Segment['op'], points: Point[]): void;
    close(): void;
    // Those that draw something.
    subpaths(): Subpath[];
};

export function subpathPen(boxed: (point: Point) => Point): Pen {
    const subpaths: Subpath[] = [];
    let open: Subpath | undefined;
    let at: Point = { x: 0, y: 0 };
    let start = at;
    const move = (to: Point) => {
        open = { start: boxed(to), segments: [], closed: false };
        subpaths.push(open);
        [at, start] = [to, to];
    };
    return {
        get at() {
            return at;
        },
        move,
        draw: (op, points) => {
            if (!open || open.closed) move(at);
            open?.segments.push({ op, points: points.map(boxed) });
            at = points[points.length - 1];
        },
        close: () => {
            if (!open || open.closed || open.segments.length === 0) return;
            open.closed = true;
            at = start;
        },
        subpaths: () => subpaths.filter((subpath) => subpath.segments.length > 0),
    };
}

// An arc from a point, as cubics: four at most. Its angles, in radians and clockwise, are on the ellipse as drawn, so
// each maps to the parametric angle that reaches it, keeping its turns. A sweep past a full turn retraces it, so a
// caller stops it at one. A negative radius turns the mapping half a turn, so its ends can land a turn further apart:
// the parametric sweep stops at one too.
export function arcCurves(from: Point, radii: Point, start: number, sweep: number): Point[][] {
    const parametric = (visual: number) => {
        const turns = Math.round((visual - Math.atan2(Math.sin(visual), Math.cos(visual))) / (2 * Math.PI));
        return Math.atan2(radii.x * Math.sin(visual), radii.y * Math.cos(visual)) + turns * 2 * Math.PI;
    };
    const first = parametric(start);
    const last = first + clamp(parametric(start + sweep) - first, -2 * Math.PI, 2 * Math.PI);
    const center = { x: from.x - radii.x * Math.cos(first), y: from.y - radii.y * Math.sin(first) };
    const on = (t: number) => ({ x: center.x + radii.x * Math.cos(t), y: center.y + radii.y * Math.sin(t) });
    const tangent = (t: number, k: number) => ({ x: -k * radii.x * Math.sin(t), y: k * radii.y * Math.cos(t) });
    const count = Math.ceil(Math.abs(last - first) / (Math.PI / 2) - 1e-9);
    const step = (last - first) / count;
    // A quarter or less of an ellipse as one cubic: its control points 4/3·tan(θ/4) along the tangents.
    const k = (4 / 3) * Math.tan(step / 4);
    const curves: Point[][] = [];
    let p0 = from;
    for (let i = 1; i <= count; i++) {
        const [a, b] = [first + (i - 1) * step, first + i * step];
        const p3 = on(b);
        const [t0, t3] = [tangent(a, k), tangent(b, k)];
        curves.push([{ x: p0.x + t0.x, y: p0.y + t0.y }, { x: p3.x - t3.x, y: p3.y - t3.y }, p3]);
        p0 = p3;
    }
    return curves;
}

// PowerPoint fills each path on its own and LibreOffice even-odd, while the canvas fills nonzero: each subpath winds by
// how deep it lies among its path's others, the outermost clockwise, a hole in one the other way, an island in that
// clockwise again. A contour inside another of its path is then a hole however the file wound it, and roughjs's even-odd
// hatch agrees. Undefined where the read's budget can't cover the work, before it begins.
function windByNesting(subpaths: readonly Subpath[], work: Budget): Subpath[] | undefined {
    // Each subpath's probe against each other's bounds; then the outlines and the tests the probes take, before either.
    if (!work.spend(subpaths.length * (subpaths.length - 1))) return undefined;
    const bounds = subpaths.map((subpath) => boundsOf(pointsOf(subpath)));
    // The middle of the first segment, on the curve, where a chord's middle would lie inside it: as far inside the
    // contour around as the subpath is, and off a vertex it may share with it.
    const probes = subpaths.map(({ start, segments }) => pointOn(start, segments[0], 0.5));
    const around = probes.map((probe, i) =>
        bounds.flatMap(([min, max], j) =>
            j !== i && probe.x >= min.x && probe.x <= max.x && probe.y >= min.y && probe.y <= max.y ? [j] : [],
        ),
    );
    const lengths = subpaths.map(outlineLengthOf);
    const tests = around.flat().reduce((count, j) => count + lengths[j], 0);
    if (!work.spend(lengths.reduce((count, length) => count + length, tests))) return undefined;
    const outlines = subpaths.map(outlineOf);
    return subpaths.map((subpath, i) => {
        const depth = around[i].filter((j) => encloses(outlines[j], probes[i])).length;
        const area = areaOf(outlines[i]);
        return area !== 0 && area < 0 === (depth % 2 === 0) ? reversed(subpath) : subpath;
    });
}

// Its start and every point its segments name: a curve lies within their bounds.
function pointsOf({ start, segments }: Subpath): Point[] {
    return [start, ...segments.flatMap((segment) => segment.points)];
}

function outlineLengthOf({ start, segments }: Subpath): number {
    let [length, from] = [1, start];
    for (const segment of segments) {
        length += chordsOf(from, segment);
        from = segment.points[segment.points.length - 1];
    }
    return length;
}

// A subpath as a polygon: each line's end, each curve's chords' ends.
function outlineOf({ start, segments }: Subpath): Point[] {
    const outline = [start];
    let from = start;
    for (const segment of segments) {
        const chords = chordsOf(from, segment);
        for (let i = 1; i <= chords; i++) outline.push(pointOn(from, segment, i / chords));
        from = outline[outline.length - 1];
    }
    return outline;
}

// Wang's formula: a curve of degree d lies within the tolerance of √(d(d−1)/8 · m / tolerance) chords, m the largest
// second difference of its control points.
function chordsOf(from: Point, { op, points }: Segment): number {
    if (op === 'L') return 1;
    const controls = [from, ...points];
    let most = 0;
    for (let i = 2; i < controls.length; i++) {
        const [a, b, c] = [controls[i - 2], controls[i - 1], controls[i]];
        most = Math.max(most, Math.hypot(a.x - 2 * b.x + c.x, a.y - 2 * b.y + c.y));
    }
    const degree = points.length;
    const chords = Math.ceil(Math.sqrt((degree * (degree - 1) * most) / (8 * OUTLINE_TOLERANCE)));
    return clamp(chords, 1, MAX_CURVE_CHORDS);
}

// De Casteljau's: the segment's point at t, its end exactly at 1.
function pointOn(from: Point, { points }: Segment, t: number): Point {
    let controls = [from, ...points];
    while (controls.length > 1) {
        const previous = controls;
        controls = previous.slice(1).map((p, i) => ({
            x: previous[i].x * (1 - t) + p.x * t,
            y: previous[i].y * (1 - t) + p.y * t,
        }));
    }
    return controls[0];
}

type Bounds = [min: Point, max: Point];

function boundsOf(points: Point[]): Bounds {
    const [min, max] = [{ ...points[0] }, { ...points[0] }];
    for (const { x, y } of points) {
        [min.x, min.y] = [Math.min(min.x, x), Math.min(min.y, y)];
        [max.x, max.y] = [Math.max(max.x, x), Math.max(max.y, y)];
    }
    return [min, max];
}

// Sharing an edge is no overlap: bricks laid side by side stay one path.
function overlap([aMin, aMax]: Bounds, [bMin, bMax]: Bounds): boolean {
    return aMin.x < bMax.x && bMin.x < aMax.x && aMin.y < bMax.y && bMin.y < aMax.y;
}

// Twice the signed area, positive for a clockwise outline (y down).
function areaOf(outline: Point[]): number {
    let area = 0;
    for (const [i, p] of outline.entries()) {
        const q = outline[(i + 1) % outline.length];
        area += p.x * q.y - q.x * p.y;
    }
    return area;
}

// Even-odd: a ray to the right crosses the outline an odd number of times.
function encloses(outline: Point[], p: Point): boolean {
    let inside = false;
    for (const [i, a] of outline.entries()) {
        const b = outline[(i + 1) % outline.length];
        if (a.y > p.y !== b.y > p.y && p.x < a.x + ((p.y - a.y) * (b.x - a.x)) / (b.y - a.y)) inside = !inside;
    }
    return inside;
}

function reversed({ start, segments, closed }: Subpath): Subpath {
    const ends = [start, ...segments.map((segment) => segment.points[segment.points.length - 1])];
    return {
        start: ends[ends.length - 1],
        segments: segments
            .map(({ op, points }, i) => ({ op, points: [...points.slice(0, -1).reverse(), ends[i]] }))
            .reverse(),
        closed,
    };
}

// The canonical spelling the canvas reader keeps, or undefined past its caps; a filled path's within them closed.
function pathWithinCaps(subpaths: Subpath[], filled: boolean): string | undefined {
    const closes = filled ? subpaths.filter((subpath) => !subpath.closed).length : 0;
    const commands = subpaths.reduce(
        (count, { segments, closed }) => count + 1 + segments.length + (closed ? 1 : 0),
        closes,
    );
    if (commands > MAX_PATH_COMMANDS) return undefined;
    const parts: string[] = [];
    for (const { start, segments, closed } of subpaths) {
        parts.push(`M ${start.x} ${start.y}`);
        for (const { op, points } of segments) parts.push(`${op} ${points.map(({ x, y }) => `${x} ${y}`).join(' ')}`);
        if (closed) parts.push('Z');
    }
    const path = parts.join(' ');
    return path.length + ' Z'.length * closes <= MAX_PATH_BYTES ? path : undefined;
}

// A curve that bulges less than the tolerance is its chord; each run of lines keeps only the points that turn it more,
// and a closed subpath's last line back to its start is the close's.
function simplified(subpath: Subpath, tolerance: number, work: Budget): Subpath {
    const segments: Segment[] = [];
    let run: Point[] = [subpath.start];
    const flush = () => {
        for (const point of reduced(run, tolerance, work).slice(1)) segments.push({ op: 'L', points: [point] });
    };
    for (const segment of subpath.segments) {
        const end = segment.points[segment.points.length - 1];
        const from = run[run.length - 1];
        if (segment.op === 'L' || segment.points.every((p) => distance(p, from, end) <= tolerance)) {
            run.push(end);
            continue;
        }
        flush();
        segments.push(segment);
        run = [end];
    }
    flush();
    const last = segments[segments.length - 1];
    const closing = subpath.closed && last.op === 'L' && segments.length > 1;
    if (closing && last.points[0].x === subpath.start.x && last.points[0].y === subpath.start.y) segments.pop();
    return { ...subpath, segments };
}

// Ramer–Douglas–Peucker over a run's points, its ends kept.
function reduced(points: Point[], tolerance: number, work: Budget): Point[] {
    const last = points.length - 1;
    if (last < 2) return points;
    const kept = points.map((_, i) => i === 0 || i === last);
    const spans: [from: number, to: number, depth: number][] = [[0, last, 0]];
    for (let span = spans.pop(); span; span = spans.pop()) {
        const [from, to, depth] = span;
        work.charge(to - from);
        let farthest = -1;
        let most = tolerance;
        for (let i = from + 1; i < to; i++) {
            const d = distance(points[i], points[from], points[to]);
            if (d > most) [farthest, most] = [i, d];
        }
        if (farthest < 0) continue;
        if (depth >= MAX_SIMPLIFY_DEPTH) kept.fill(true, from, to);
        else {
            kept[farthest] = true;
            spans.push([from, farthest, depth + 1], [farthest, to, depth + 1]);
        }
    }
    return points.filter((_, i) => kept[i]);
}

// From p to the segment a–b.
function distance(p: Point, a: Point, b: Point): number {
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const length = dx * dx + dy * dy;
    const t = length > 0 ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / length, 0, 1) : 0;
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
