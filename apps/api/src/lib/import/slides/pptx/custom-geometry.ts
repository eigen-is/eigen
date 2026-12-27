// Reads a shape's DrawingML geometry, its guides and its path list, into the subpaths each path draws in the shape's
// unit box, which geometriesOf turns into the paths a canvas stores. A custGeom comes through it, and so does every
// preset the preset reader expands.

import { clamp, PATH_COORD_MAX, PATH_COORD_MIN, round4 } from '@workspace/lib/vector';
import type { XmlElement } from '../../../core/xml';
import { xmlAttr, xmlElements } from '../../../core/xml';
import { DEGREE } from '../../../ooxml/drawingml';
import { A_NS, emu, isOn } from '../../../ooxml/ooxml';
import type { DrawnPath, GeometryPath, Point, Segment, Subpath } from '../geometry';
import { geometriesOf } from '../geometry';
import type { GuideList, Guides } from './guides';
import { evaluateGuides, guideListOf, guideValue, RADIANS_PER_UNIT } from './guides';
import { affords, charge, childOf, spend } from './lookup';

// The nodes of a custGeom's guide and path lists, its paths' and their commands' children, counted before any is read:
// the corpus's most is 4,636.
export const MAX_GEOMETRY_NODES = 32_768;

const FULL_TURN = 360 * DEGREE;

// A path's fill drawn as the shape's fill shaded, as LibreOffice draws it (EnhancedCustomShape2d.cxx): each sRGB channel
// blended toward white by a positive fraction, toward black by a negative one. ECMA-376 states no amounts.
const PATH_SHADES: ReadonlyMap<string, number> = new Map([
    ['darken', -0.4],
    ['darkenLess', -0.2],
    ['lighten', 0.4],
    ['lightenLess', 0.2],
]);

// The geometries a custGeom draws, or undefined where geometriesOf finds none or a cap or the read's budget is passed.
// `width` and `height` are the shape's extents in EMU, its guides' w and h; `mirrored` flips it across its box, as
// DrawingML flips a shape before it turns it; `adjustments` are a preset's, after its avLst.
export function customGeometry(
    custGeom: XmlElement,
    width: number,
    height: number,
    mirrored: boolean,
    adjustments: GuideList = [],
): GeometryPath[] | undefined {
    const [avLst, gdLst, pathLst] = ['avLst', 'gdLst', 'pathLst'].map((local) => childOf(custGeom, A_NS, local));
    const nodes = nodesOf([avLst, gdLst], pathLst);
    if (nodes === undefined || !affords(nodes)) return undefined;
    const guides = evaluateGuides(width, height, guideListOf(avLst), adjustments, guideListOf(gdLst));
    if (!guides) return undefined;
    const paths = pathLst ? xmlElements(pathLst).filter((path) => path.ns === A_NS && path.local === 'path') : [];
    charge(nodes - (avLst?.children.length ?? 0) - (gdLst?.children.length ?? 0));
    return geometriesOf(drawnPaths(paths, guides, { width, height, mirrored }), { charge, affords, spend });
}

type Extents = { width: number; height: number; mirrored: boolean };

// A path that paints nothing is left out unread.
function* drawnPaths(paths: XmlElement[], guides: Guides, extents: Extents): Iterable<DrawnPath> {
    for (const path of paths) {
        const fill = xmlAttr(path, '', 'fill');
        const filled = fill !== 'none';
        const shade = PATH_SHADES.get(fill ?? 'norm');
        const stroked = isOn(xmlAttr(path, '', 'stroke')) ?? true;
        if (filled || stroked) yield { filled, stroked, shade, subpaths: subpathsOf(path, guides, extents) };
    }
}

// Each count is read before the children it counts are walked.
function nodesOf(lists: (XmlElement | undefined)[], pathLst: XmlElement | undefined): number | undefined {
    let nodes =
        (pathLst?.children.length ?? 0) + lists.reduce((count, list) => count + (list?.children.length ?? 0), 0);
    if (nodes > MAX_GEOMETRY_NODES) return undefined;
    for (const path of pathLst ? xmlElements(pathLst) : []) {
        nodes += path.children.length;
        if (nodes > MAX_GEOMETRY_NODES) return undefined;
        for (const command of xmlElements(path)) nodes += command.children.length;
        if (nodes > MAX_GEOMETRY_NODES) return undefined;
    }
    return nodes;
}

// A path's w and h span the box; 0 or none spans the shape's EMU. Mirrored here, so the caps measure the path stored.
// Undefined where the read's budget can't cover its arcs.
function subpathsOf(path: XmlElement, guides: Guides, { width, height, mirrored }: Extents): Subpath[] | undefined {
    const span = (local: string, extent: number) => {
        const stated = emu(xmlAttr(path, '', local));
        return stated !== undefined && stated > 0 ? stated : extent;
    };
    const [w, h] = [span('w', width), span('h', height)];
    const boxed = (p: Point): Point => {
        const x = inBox(p.x, w);
        return { x: mirrored ? round4(1 - x) : x, y: inBox(p.y, h) };
    };
    const value = (command: XmlElement, local: string) => guideValue(guides, xmlAttr(command, '', local));
    const subpaths: Subpath[] = [];
    let open: Subpath | undefined;
    // Where the pen is, and where its subpath began, in the path's own space.
    let pen: Point = { x: 0, y: 0 };
    let start = pen;
    const begin = (at: Point) => {
        open = { start: boxed(at), segments: [], closed: false };
        subpaths.push(open);
        [pen, start] = [at, at];
    };
    const draw = (op: Segment['op'], points: Point[]) => {
        if (!open || open.closed) begin(pen);
        open?.segments.push({ op, points: points.map(boxed) });
        pen = points[points.length - 1];
    };
    const commands = xmlElements(path);
    // One node, but up to four curves each pass scans.
    if (!spend(4 * commands.filter((command) => command.local === 'arcTo').length)) return undefined;
    for (const command of commands) {
        if (command.ns !== A_NS) continue;
        const points = xmlElements(command)
            .filter((pt) => pt.ns === A_NS && pt.local === 'pt')
            .map((pt) => ({ x: value(pt, 'x'), y: value(pt, 'y') }));
        if (command.local === 'moveTo' && points.length >= 1) begin(points[0]);
        else if (command.local === 'lnTo' && points.length >= 1) draw('L', points.slice(0, 1));
        else if (command.local === 'cubicBezTo' && points.length >= 3) draw('C', points.slice(0, 3));
        else if (command.local === 'quadBezTo' && points.length >= 2) draw('Q', points.slice(0, 2));
        else if (command.local === 'arcTo') {
            const radii = { x: value(command, 'wR'), y: value(command, 'hR') };
            for (const curve of arcCurves(pen, radii, value(command, 'stAng'), value(command, 'swAng')))
                draw('C', curve);
        } else if (command.local === 'close' && open && !open.closed && open.segments.length > 0) {
            open.closed = true;
            pen = start;
        }
    }
    return subpaths.filter((subpath) => subpath.segments.length > 0);
}

// A box of no extent puts every point at its edge; NaN, from infinities canceling, at 0.
function inBox(value: number, extent: number): number {
    const unit = extent > 0 ? value / extent : 0;
    return Number.isNaN(unit) ? 0 : round4(clamp(unit, PATH_COORD_MIN, PATH_COORD_MAX));
}

// arcTo's angles are on the ellipse as drawn, so each maps to the parametric angle that reaches it, keeping its turns. A
// sweep past a full turn retraces it, so it stops at one: four quarters at most. A negative radius turns the mapping
// half a turn, so its ends can land a turn further apart: the parametric sweep stops at one too.
function arcCurves(from: Point, radii: Point, startAngle: number, sweepAngle: number): Point[][] {
    const start = (startAngle % FULL_TURN) * RADIANS_PER_UNIT;
    const sweep = clamp(sweepAngle, -FULL_TURN, FULL_TURN) * RADIANS_PER_UNIT;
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
