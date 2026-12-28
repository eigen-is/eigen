// Reads the SVG path of a draw:path or a connector's route, and the points of a polygon or a polyline, into the
// subpaths they draw. LibreOffice writes its lines and curves relative to the last point, in every short form SVG has.
// It writes no arc, so an arc reads as the line between its ends.

import { round4 } from '@workspace/lib/vector';
import type { Budget } from '../../../core/budget';
import type { XmlElement } from '../../../core/xml';
import { odfAttr, odfLongAttr } from '../../../odf/odf';
import type { GeometryPath, Point, Subpath } from '../geometry';
import { geometriesOf, inBox, subpathPen } from '../geometry';

// How many values a command takes, over and over until the next command.
const VALUES: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7 };

const PATH_TOKEN = /[A-Za-z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;

// The subpaths up to the first thing that is no SVG path, or undefined where the read's budget can't cover them.
export function svgSubpaths(path: string, boxed: (point: Point) => Point, work: Budget): Subpath[] | undefined {
    if (!work.spend(1 + path.length)) return undefined;
    const pen = subpathPen(boxed);
    const tokens = path.match(PATH_TOKEN) ?? [];
    let command = '';
    // The control point the last curve arrived from, which a smooth one of its kind mirrors.
    let control: { of: 'C' | 'Q'; at: Point } | undefined;
    for (let at = 0; at < tokens.length; ) {
        if (/^[A-Za-z]/.test(tokens[at])) {
            command = tokens[at++];
            if (command.toUpperCase() === 'Z') {
                pen.close();
                control = undefined;
            }
            continue;
        }
        const kind = command.toUpperCase();
        const values = tokens.slice(at, at + (VALUES[kind] ?? 0)).map(Number);
        if (values.length === 0 || values.length < VALUES[kind]) break;
        at += values.length;
        const from = pen.at;
        const origin = command === kind ? { x: 0, y: 0 } : from;
        const point = (i: number) => ({ x: origin.x + values[i], y: origin.y + values[i + 1] });
        const mirrored = (of: 'C' | 'Q') =>
            control?.of === of ? { x: 2 * from.x - control.at.x, y: 2 * from.y - control.at.y } : from;
        const curve = (of: 'C' | 'Q', points: Point[]) => {
            pen.draw(of, points);
            control = { of, at: points[points.length - 2] };
        };
        if (kind === 'C') curve('C', [point(0), point(2), point(4)]);
        else if (kind === 'S') curve('C', [mirrored('C'), point(0), point(2)]);
        else if (kind === 'Q') curve('Q', [point(0), point(2)]);
        else if (kind === 'T') curve('Q', [mirrored('Q'), point(0)]);
        else {
            control = undefined;
            if (kind === 'M') pen.move(point(0));
            else if (kind === 'H') pen.draw('L', [{ x: origin.x + values[0], y: from.y }]);
            else if (kind === 'V') pen.draw('L', [{ x: from.x, y: origin.y + values[0] }]);
            else pen.draw('L', [point(values.length - 2)]);
        }
        // What follows a move's first point is lines.
        if (kind === 'M') command = command === 'M' ? 'L' : 'l';
    }
    return pen.subpaths();
}

// The geometry of a draw:path, a draw:polygon or a draw:polyline. One that is open anywhere only strokes, as LibreOffice
// draws it. Undefined where geometriesOf finds none or the read's budget is passed.
export function svgGeometry(shape: XmlElement, mirrored: boolean, work: Budget): GeometryPath[] | undefined {
    const points = odfLongAttr(shape, 'draw:points');
    const closes = shape.local === 'polygon' ? 'Z' : '';
    const path = points === undefined ? (odfLongAttr(shape, 'svg:d') ?? '') : `M${points}${closes}`;
    const [left = 0, top = 0, width = 0, height = 0] = (odfAttr(shape, 'svg:viewBox') ?? '')
        .split(/[\s,]+/)
        .map(Number);
    const boxed = (p: Point): Point => {
        const x = inBox(p.x - left, width);
        return { x: mirrored ? round4(1 - x) : x, y: inBox(p.y - top, height) };
    };
    const subpaths = svgSubpaths(path, boxed, work);
    const filled = subpaths?.every((subpath) => subpath.closed) ?? false;
    return geometriesOf([{ filled, stroked: true, subpaths }], work);
}
