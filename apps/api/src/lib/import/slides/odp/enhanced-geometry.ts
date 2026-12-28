// Reads a custom shape's draw:enhanced-geometry, its formulas and its path, into the subpaths each path draws in the
// shape's unit box, which geometriesOf turns into the paths a canvas stores. LibreOffice draws every preset and every
// freeform of a PowerPoint file this way, and PowerPoint itself writes each shape as one.

import { round4 } from '@workspace/lib/vector';
import type { Budget } from '../../../core/budget';
import type { XmlElement } from '../../../core/xml';
import { odfAttr, odfChildren, odfLongAttr } from '../../../odf/odf';
import type { DrawnPath, GeometryPath, Pen, Point } from '../geometry';
import { arcCurves, geometriesOf, inBox, subpathPen } from '../geometry';
import { formulaValues } from './formulas';

// The formulas of a shape measure its size in hundredths of a millimeter.
const UNITS_PER_POINT = 2540 / 72;

// The box of a shape that states none, which is every one of the binary PowerPoint format.
const DEFAULT_VIEW_BOX = '0 0 21600 21600';

// How many values a command takes, over and over until the next command.
const VALUES: Record<string, number> = {
    M: 2,
    L: 2,
    C: 6,
    Q: 4,
    G: 4,
    A: 8,
    B: 8,
    V: 8,
    W: 8,
    T: 6,
    U: 6,
    X: 2,
    Y: 2,
};

// A path's fill drawn as the shape's fill shaded: a share toward white, or toward black where it is negative.
const SHADES: Record<string, number> = { H: -0.4, I: -0.2, J: 0.4, K: 0.2 };

const PATH_TOKEN = /[A-Z]|\?\w+|\$\d+|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|[a-z]+/g;

type Extents = { width: number; height: number };
export type Flips = { x: boolean; y: boolean };

// The geometries the element draws in a shape of these extents, in points, or undefined where geometriesOf finds none
// or the read's budget is passed.
export function enhancedGeometry(
    geometry: XmlElement,
    { width, height }: Extents,
    flips: Flips,
    work: Budget,
): GeometryPath[] | undefined {
    // LibreOffice states an arc as PowerPoint does in an attribute of its own, and the standard one leaves it out.
    const path = odfLongAttr(geometry, 'drawooo:enhanced-path') ?? odfLongAttr(geometry, 'draw:enhanced-path') ?? '';
    const formulas = new Map<string, string>();
    // Each command, value and curve takes a character of the path at least.
    let length = 1 + path.length;
    for (const equation of odfChildren(geometry, 'draw:equation')) {
        const formula = odfAttr(equation, 'draw:formula') ?? '';
        formulas.set(odfAttr(equation, 'draw:name') ?? '', formula);
        length += 1 + formula.length;
    }
    if (!work.spend(length)) return undefined;
    const own = { width: width * UNITS_PER_POINT, height: height * UNITS_PER_POINT };
    const [left = 0, top = 0, boxWidth = 0, boxHeight = 0] = numbersOf(
        odfAttr(geometry, 'svg:viewBox') ?? DEFAULT_VIEW_BOX,
    );
    // Where the box has no size, each path may have one, or it draws in the shape's own.
    const sizes = numbersOf(odfAttr(geometry, 'drawooo:sub-view-size'));
    // A shape with a stretch point scales as its shorter side does, so its corners stay as they are and its box is
    // longer than the view box says. Only `right` and `bottom` follow, and a path's own value on that edge.
    const [stretchX, stretchY] = (['draw:path-stretchpoint-x', 'draw:path-stretchpoint-y'] as const).map((name) =>
        numberOf(odfAttr(geometry, name)),
    );
    const extentsOf = (index: number) => {
        const width = boxWidth || sizes[2 * index] || own.width;
        const height = boxHeight || sizes[2 * index + 1] || own.height;
        const scale = Math.min(own.width / width, own.height / height);
        const longer = {
            width: stretchX === undefined || scale === 0 ? width : own.width / scale,
            height: stretchY === undefined || scale === 0 ? height : own.height / scale,
        };
        return { width, height, longer };
    };
    const { width: viewWidth, height: viewHeight, longer } = extentsOf(0);
    const valueFor = formulaValues(
        formulas,
        numbersOf(odfAttr(geometry, 'draw:modifiers')),
        new Map([
            ['left', left],
            ['top', top],
            ['right', left + longer.width],
            ['bottom', top + longer.height],
            ['xstretch', stretchX ?? 0],
            ['ystretch', stretchY ?? 0],
            ['hasstroke', 1],
            ['hasfill', 1],
            ['width', viewWidth],
            ['height', viewHeight],
            ['logwidth', own.width],
            ['logheight', own.height],
            ['pi', Math.PI],
        ]),
    );
    const boxedIn = (index: number) => {
        const { longer } = extentsOf(index);
        return (p: Point): Point => {
            const [x, y] = [inBox(p.x - left, longer.width), inBox(p.y - top, longer.height)];
            return { x: flips.x ? round4(1 - x) : x, y: flips.y ? round4(1 - y) : y };
        };
    };
    // The values are x and y in turn, but for a command's angles, which no box is as wide as.
    const edges = [
        [String(left + viewWidth), 'right'],
        [String(top + viewHeight), 'bottom'],
    ];
    const valueAt = (token: string, at: number) => {
        const [edge, name] = edges[at % 2];
        return valueFor(token === edge ? name : token);
    };
    return geometriesOf(pathsOf(path.match(PATH_TOKEN) ?? [], valueAt, boxedIn), work);
}

function* pathsOf(
    tokens: string[],
    valueAt: (token: string, at: number) => number,
    boxedIn: (index: number) => (point: Point) => Point,
): Generator<DrawnPath> {
    let paths = 0;
    let pen = subpathPen(boxedIn(paths));
    let paint: Omit<DrawnPath, 'subpaths'> = { filled: true, stroked: true };
    let command = '';
    // A quarter leaves along the other axis than the one before it did.
    let quarters = 0;
    // An arc a path starts with starts it where the arc does.
    let begun = false;
    for (let at = 0; at < tokens.length; ) {
        const token = tokens[at];
        if (/^[A-Z]$/.test(token)) {
            command = token;
            quarters = 0;
            at++;
            if (command === 'Z') pen.close();
            else if (command === 'F') paint = { ...paint, filled: false };
            else if (command === 'S') paint = { ...paint, stroked: false };
            else if (Object.hasOwn(SHADES, command)) paint = { ...paint, shade: SHADES[command] };
            else if (command === 'N') {
                if (paint.filled || paint.stroked) yield { ...paint, subpaths: pen.subpaths() };
                pen = subpathPen(boxedIn(++paths));
                paint = { filled: true, stroked: true };
                begun = false;
            }
            continue;
        }
        const count = VALUES[command] ?? 0;
        if (count === 0 || at + count > tokens.length) {
            at++;
            continue;
        }
        draw(pen, command, tokens.slice(at, at + count).map(valueAt), quarters++, begun);
        begun = true;
        // What follows a move's first point is lines.
        if (command === 'M') command = 'L';
        at += count;
    }
    if (paint.filled || paint.stroked) yield { ...paint, subpaths: pen.subpaths() };
}

function draw(pen: Pen, command: string, values: number[], quarters: number, begun: boolean): void {
    const point = (at: number): Point => ({ x: values[at], y: values[at + 1] });
    if (command === 'M') pen.move(point(0));
    else if (command === 'L') pen.draw('L', [point(0)]);
    else if (command === 'C') pen.draw('C', [point(0), point(2), point(4)]);
    else if (command === 'Q') pen.draw('Q', [point(0), point(2)]);
    else if (command === 'G') arc(pen, point(0), radians(values[2]), turnOf(radians(values[3])));
    else if (command === 'X' || command === 'Y') quarter(pen, point(0), (command === 'X') === (quarters % 2 === 0));
    else if (command === 'T' || command === 'U') {
        const [start, end] = [radians(values[4]), radians(values[5])];
        const sweep = Math.abs(end - start) >= FULL_TURN ? FULL_TURN : clockwise(end - start);
        arcFrom(pen, point(0), point(2), start, sweep, command === 'U' || !begun);
    } else {
        // An arc of the ellipse in a box, from and to the rays through two points.
        const [min, max, from, to] = [point(0), point(2), point(4), point(6)];
        const center = { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2 };
        const radii = { x: Math.abs(max.x - min.x) / 2, y: Math.abs(max.y - min.y) / 2 };
        // PowerPoint writes each arc twice, once each way round, with an empty box for the one it doesn't mean.
        if (radii.x === 0 || radii.y === 0) return;
        const angle = (p: Point) => Math.atan2(p.y - center.y, p.x - center.x);
        const [start, end] = [angle(from), angle(to)];
        const sweep =
            command === 'W' || command === 'V'
                ? clockwise(end - start) || FULL_TURN
                : -(clockwise(start - end) || FULL_TURN);
        arcFrom(pen, center, radii, start, sweep, command === 'B' || command === 'V' || !begun);
    }
}

const FULL_TURN = 2 * Math.PI;

function radians(degrees: number): number {
    return ((degrees % 360) * Math.PI) / 180 + (degrees !== 0 && degrees % 360 === 0 ? FULL_TURN : 0);
}

function clockwise(angle: number): number {
    return ((angle % FULL_TURN) + FULL_TURN) % FULL_TURN;
}

// A sweep past a full turn draws nothing new.
function turnOf(sweep: number): number {
    return Math.max(-FULL_TURN, Math.min(FULL_TURN, sweep));
}

function arc(pen: Pen, radii: Point, start: number, sweep: number): void {
    for (const curve of arcCurves(pen.at, radii, start, sweep)) pen.draw('C', curve);
}

// An arc about a center, after a move to where it starts or a line there.
function arcFrom(pen: Pen, center: Point, radii: Point, start: number, sweep: number, moves: boolean): void {
    // The angle is that of the ray on the ellipse as drawn.
    const t = Math.atan2(radii.x * Math.sin(start), radii.y * Math.cos(start));
    const from = { x: center.x + radii.x * Math.cos(t), y: center.y + radii.y * Math.sin(t) };
    if (moves) pen.move(from);
    else pen.draw('L', [from]);
    arc(pen, radii, start, sweep);
}

// A quarter of an ellipse as one cubic, leaving along the x axis or the y axis and arriving along the other.
const QUARTER = (4 / 3) * Math.tan(Math.PI / 8);

function quarter(pen: Pen, to: Point, alongX: boolean): void {
    const from = pen.at;
    const [dx, dy] = [(to.x - from.x) * QUARTER, (to.y - from.y) * QUARTER];
    const [out, back] = alongX
        ? [
              { x: from.x + dx, y: from.y },
              { x: to.x, y: to.y - dy },
          ]
        : [
              { x: from.x, y: from.y + dy },
              { x: to.x - dx, y: to.y },
          ];
    pen.draw('C', [out, back, to]);
}

function numbersOf(value: string | undefined): number[] {
    return (value ?? '')
        .split(/[\s,]+/)
        .filter(Boolean)
        .map((number) => numberOf(number) ?? 0);
}

function numberOf(value: string | undefined): number | undefined {
    const number = Number(value);
    return value && Number.isFinite(number) ? number : undefined;
}
