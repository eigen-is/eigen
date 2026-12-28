// The odp reader's shapes: readSlide turns a draw:page into the slide it is, with its master's shapes beneath its own
// and groups flattened into their children, as LibreOffice places every shape on the page itself. A shape that is one
// of the canvas's kinds becomes that kind, and any other the path it draws. What the canvas has no element for leaves a
// box that says what was there.

import { truncateText } from '@workspace/lib/validation';
import type { Box, NewVectorElement, Point } from '@workspace/lib/vector';
import { normalizeAngle, pointsBounds, serializeCrop, TRANSPARENT_COLOR } from '@workspace/lib/vector';
import { droppedChart } from '../../../charts/file-chart';
import { ApiError } from '../../../core/errors';
import type { XmlElement } from '../../../core/xml';
import type { Lost } from '../../../document/transform/protocol';
import type { Placed } from '../../../odf/drawing';
import { placedBox, placedPoint, readArrowhead, readClip } from '../../../odf/drawing';
import type { OdfName } from '../../../odf/odf';
import { odfAttr, odfChild, odfChildren, odfElements, odfName, odfWork, readLength, readShare } from '../../../odf/odf';
import { readOdfChart } from '../../../odf/odf-chart';
import type { OdfStyles, StyleChain } from '../../../odf/styles';
import { PICTURE_TYPES } from '../../media';
import { IMPORT_MESSAGES } from '../../messages';
import { odfMediaPart } from '../../odf-media';
import type { ReadSlide } from '../deck';
import { onSlide, turned } from '../deck';
import type { DrawnShape, Dropped, Figure } from '../elements';
import { addElement, DROPPED, droppedBox, NO_FILL, pieBetween, shapeElements } from '../elements';
import { arcCurves, geometriesOf, inBox, subpathPen } from '../geometry';
import { customGeometry } from './custom-geometry';
import type { DeckWalk, Decoration } from './package';
import { isUndisplayed } from './package';
import { backgroundOf, fillColor, fillOf, pageLook, strokeOf } from './paint';
import { svgGeometry, svgSubpaths } from './svg-path';
import { automaticColor, hasSlideField, textOf } from './text';

const MAX_GROUP_DEPTH = 32;

// The frame's name, one line.
const NAME_MAX_LENGTH = 100;
// The name LibreOffice and PowerPoint give a page nobody named.
const DEFAULT_NAME = /^(page|slide)\d+$/i;

const WHITE = '#ffffff';

// What a frame holds beside a text or a picture. LibreOffice puts a picture of it in the frame too, for a program that
// can't draw the thing itself.
const HELD: ReadonlyMap<string, Dropped> = new Map([
    ['table:table', 'table'],
    ['draw:object', 'embedded'],
    ['draw:object-ole', 'embedded'],
    ['draw:plugin', 'object'],
    ['draw:applet', 'object'],
    ['draw:floating-frame', 'object'],
]);

const LINES = new Set(['draw:line', 'draw:connector', 'draw:measure']);
const SHAPES = new Set([
    'draw:caption',
    'draw:circle',
    'draw:custom-shape',
    'draw:ellipse',
    'draw:path',
    'draw:polygon',
    'draw:polyline',
    'draw:rect',
    'draw:regular-polygon',
]);

type Walk = {
    deck: DeckWalk;
    // The styles of the part the shapes are in.
    styles: OdfStyles;
    // The color of the slide behind them.
    ground: string;
    // What a field shows on the slide.
    fields: ReadonlyMap<string, string>;
    elements: NewVectorElement[];
    // The first title's words.
    title: string;
};

// `number` is the slide's, counted from 1.
export function readSlide(deck: DeckWalk, page: XmlElement, number: number): ReadSlide {
    // The frame: its name, a title of at most 100 characters, weighs nothing besides.
    deck.weight.charge(1);
    const background = backgroundOf(page, deck);
    const ground = background?.type === 'solid' ? background.color : WHITE;
    const fields = new Map([
        ['text:page-number', String(number)],
        [
            'presentation:footer',
            deck.pkg.declared('presentation:footer-decl', odfAttr(page, 'presentation:use-footer-name')) ?? '',
        ],
        [
            'presentation:date-time',
            deck.pkg.declared('presentation:date-time-decl', odfAttr(page, 'presentation:use-date-time-name')) ?? '',
        ],
    ]);
    const walk: Walk = { deck, styles: deck.pkg.styles, ground, fields, elements: [], title: '' };
    addDecorations(walk, page);
    for (const drawing of drawingsIn(deck, odfElements(page))) readDrawing(walk, drawing);
    const name = odfAttr(page, 'draw:name')?.trim() ?? '';
    return {
        name: truncateText(walk.title || (DEFAULT_NAME.test(name) ? '' : name), NAME_MAX_LENGTH),
        background,
        elements: walk.elements,
    };
}

// The master's placeholders that each slide says for itself whether it shows, by presentation:class, and whether one
// that doesn't say shows it, as in LibreOffice.
const FOOTERS: ReadonlyMap<string, { shows: OdfName; unsaid: boolean }> = new Map([
    ['footer', { shows: 'presentation:display-footer', unsaid: true }],
    ['date-time', { shows: 'presentation:display-date-time', unsaid: true }],
    ['page-number', { shows: 'presentation:display-page-number', unsaid: false }],
]);

// The drawings of the page's master, beneath its own. What it says of the slide, such as its number, is read again for
// each one.
function addDecorations(walk: Walk, page: XmlElement): void {
    const { deck } = walk;
    const { pkg } = deck;
    const master = pkg.masterOf(page);
    const look = pageLook(pkg.styles, page);
    if (!master || look('presentation:background-objects-visible') === 'false') return;
    for (const decoration of decorationsOf(walk, master)) {
        if ('element' in decoration) {
            addElement(walk.elements, { ...decoration.element }, deck);
            continue;
        }
        const { drawing } = decoration;
        const footer = FOOTERS.get(odfAttr(drawing, 'presentation:class') ?? '');
        if (!footer || (look(footer.shows) ?? String(footer.unsaid)) === 'true')
            readDrawing({ ...walk, styles: pkg.masterStyles }, drawing);
    }
}

// A master's other placeholders are prompts, never drawn on a slide.
function decorationsOf(walk: Walk, master: XmlElement): Decoration[] {
    const { deck, ground } = walk;
    // Text that states no color is black or white by the slide behind it.
    const key = `${odfAttr(master, 'style:name')} ${automaticColor(ground)}`;
    const known = deck.decorations.get(key);
    if (known) return known;
    const decorations: Decoration[] = [];
    for (const drawing of drawingsIn(deck, odfElements(master))) {
        const placeholder = odfAttr(drawing, 'presentation:class');
        if (placeholder !== undefined && !FOOTERS.has(placeholder)) continue;
        if (placeholder !== undefined || hasSlideField(drawing)) {
            decorations.push({ drawing });
            continue;
        }
        const elements: NewVectorElement[] = [];
        // Weighed again on each slide, the first one too.
        readDrawing({ ...walk, styles: deck.pkg.masterStyles, elements }, drawing);
        for (const element of elements) decorations.push({ element });
    }
    deck.decorations.set(key, decorations);
    return decorations;
}

// The drawings in order, those of a group in its place.
function* drawingsIn(deck: DeckWalk, shapes: XmlElement[], depth = 0): Generator<XmlElement> {
    if (depth > MAX_GROUP_DEPTH) throw new ApiError(413, IMPORT_MESSAGES.odp.tooLarge);
    for (const shape of shapes) {
        if (isUndisplayed(shape)) continue;
        const name = odfName(shape);
        // A group's own layer says nothing of the shapes in it.
        if (name === 'draw:g' || name === 'draw:a') yield* drawingsIn(deck, odfElements(shape), depth + 1);
        else if (!deck.pkg.onHiddenLayer(shape)) yield shape;
    }
}

function readDrawing(walk: Walk, drawing: XmlElement): void {
    const name = odfName(drawing) ?? '';
    if (LINES.has(name)) readLine(walk, drawing, name);
    else if (name === 'draw:frame') readFrame(walk, drawing);
    else if (name === 'dr3d:scene' || name === 'draw:control') {
        const placed = placedOn(walk, drawing);
        if (placed) dropped(walk, drawing, 'object', placed.box);
    } else if (SHAPES.has(name)) {
        const placed = placedOn(walk, drawing);
        if (placed) readShape(walk, drawing, placed, figureOf(drawing, name, placed));
    }
}

function push(walk: Walk, element: NewVectorElement): void {
    addElement(walk.elements, element, walk.deck);
}

function pushShape(walk: Walk, drawing: XmlElement, shape: DrawnShape): void {
    const { elements, simplified } = shapeElements(shape);
    if (simplified) walk.deck.lost('shapes-simplified', drawing);
    for (const element of elements) push(walk, element);
}

// A drawing's box in the frame's px, and in the file's own points, or undefined for one off the slide.
type OnSlide = Placed & { own: Box };

function placedOn(
    { deck }: Walk,
    drawing: XmlElement,
    size?: { width?: number; height?: number },
): OnSlide | undefined {
    const placed = placedBox(drawing, size);
    if (!placed) return undefined;
    const { x, y, width, height, angle } = placed.box;
    if (width === 0 && height === 0) return undefined;
    // A custom shape may be mirrored in its box too. Upside down is half a turn of one mirrored across, text and all.
    const geometry = odfChild(drawing, 'draw:enhanced-geometry');
    const isSet = (name: OdfName) => !!geometry && odfAttr(geometry, name) === 'true';
    const upended = isSet('draw:mirror-vertical');
    const flipped = isSet('draw:mirror-horizontal') !== upended;
    // LibreOffice writes a shape that is mirrored one way with the angle it had before, and it turns the other way.
    const turn = normalizeAngle((flipped ? -angle : angle) + (upended ? 180 : 0));
    const at = inFrame(deck, { x, y });
    const box = { ...at, width: width * deck.scale, height: height * deck.scale, angle: turn };
    const mirrored = placed.mirrored !== flipped;
    return onSlide(box, deck) ? { ...placed, mirrored, box, own: placed.box } : undefined;
}

function inFrame({ scale, offset }: DeckWalk, { x, y }: Point): Point {
    return { x: x * scale + offset.x, y: y * scale + offset.y };
}

function chainOf(styles: OdfStyles, shape: XmlElement): StyleChain {
    const own = odfAttr(shape, 'presentation:style-name');
    return own === undefined
        ? styles.chain('graphic', odfAttr(shape, 'draw:style-name'))
        : styles.chain('presentation', own);
}

// ── Shapes ──────────────────────────────────────────────────────────────────────────────────────────────────────

const RECTANGLE: NewVectorElement = { type: 'rectangle', corners: 'straight' };
const TEXT_BOX: NewVectorElement = { ...RECTANGLE, autoFit: true };
const ROUNDED: NewVectorElement = { type: 'rectangle', corners: 'curved' };
const ELLIPSE: NewVectorElement = { type: 'ellipse' };
const DIAMOND: NewVectorElement = { type: 'diamond', corners: 'straight' };

// By draw:type, where LibreOffice's own names and those it gives PowerPoint's presets differ.
const KINDS: ReadonlyMap<string, NewVectorElement> = new Map([
    ['rectangle', RECTANGLE],
    ['mso-spt202', TEXT_BOX],
    ['ooxml-rect', RECTANGLE],
    ['flowchart-process', RECTANGLE],
    ['ooxml-flowChartProcess', RECTANGLE],
    ['round-rectangle', ROUNDED],
    ['ooxml-roundRect', ROUNDED],
    ['ellipse', ELLIPSE],
    ['ooxml-ellipse', ELLIPSE],
    ['flowchart-connector', ELLIPSE],
    ['ooxml-flowChartConnector', ELLIPSE],
    ['diamond', DIAMOND],
    ['ooxml-diamond', DIAMOND],
    ['flowchart-decision', DIAMOND],
    ['ooxml-flowChartDecision', DIAMOND],
]);

// PowerPoint names no preset in an odp, so its rectangle is known by its path.
const WHOLE_BOX = 'M 0 0 L 1 0 L 1 1 L 0 1 Z';

function figureOf(shape: XmlElement, name: string, { own, mirrored }: OnSlide): Figure {
    if (name === 'draw:caption') return { kind: RECTANGLE };
    if (name === 'draw:rect')
        return { kind: (readLength(odfAttr(shape, 'draw:corner-radius')) ?? 0) > 0 ? ROUNDED : RECTANGLE };
    if (name === 'draw:ellipse' || name === 'draw:circle') return ellipseOf(shape, mirrored);
    if (name !== 'draw:custom-shape') return { outline: svgGeometry(shape, mirrored), route: 'freeform' };
    const geometry = odfChild(shape, 'draw:enhanced-geometry');
    if (!geometry) return { kind: RECTANGLE };
    const type = odfAttr(geometry, 'draw:type') ?? '';
    // Text set along a path, whose lines LibreOffice doesn't draw.
    if (odfAttr(geometry, 'draw:text-path') === 'true') return { outline: undefined };
    const kind = KINDS.get(type);
    if (kind) return { kind };
    if (type === 'ooxml-pie') {
        // PowerPoint's own angles, in 60,000ths of a degree.
        const [start, end] = (odfAttr(geometry, 'draw:modifiers') ?? '').trim().split(/\s+/).map(Number);
        if (Number.isFinite(start) && Number.isFinite(end))
            return { kind: pieBetween(start / 60_000, end / 60_000, own, mirrored) };
    }
    const outline = customGeometry(geometry, own, mirrored);
    return outline?.length === 1 && outline[0].path === WHOLE_BOX && outline[0].stroked
        ? { kind: RECTANGLE }
        : { outline, route: 'freeform' };
}

// A slice, a segment or an arc of an ellipse, between two angles against the clock.
function ellipseOf(shape: XmlElement, mirrored: boolean): Figure {
    const kind = odfAttr(shape, 'draw:kind') ?? 'full';
    if (kind === 'full') return { kind: ELLIPSE };
    const angle = (name: OdfName) => -(Number(odfAttr(shape, name)) || 0);
    const [from, to] = [angle('draw:end-angle'), angle('draw:start-angle')];
    const sweepAngle = normalizeAngle(to - from) || 360;
    const startAngle = normalizeAngle(mirrored ? 180 - from - sweepAngle : from);
    if (kind === 'section') return { kind: { type: 'pie', startAngle, sweepAngle } };
    const [start, sweep] = [startAngle, sweepAngle].map((degrees) => (degrees * Math.PI) / 180);
    const pen = subpathPen(({ x, y }) => ({ x: inBox(x, 1), y: inBox(y, 1) }));
    pen.move({ x: 0.5 + 0.5 * Math.cos(start), y: 0.5 + 0.5 * Math.sin(start) });
    for (const curve of arcCurves(pen.at, { x: 0.5, y: 0.5 }, start, sweep)) pen.draw('C', curve);
    const closed = kind === 'cut';
    if (closed) pen.close();
    const outline = geometriesOf([{ filled: closed, stroked: true, subpaths: pen.subpaths() }], odfWork);
    return { outline, route: 'freeform' };
}

// `holder` is the element with the shape's text, when that is not the shape.
function readShape(walk: Walk, shape: XmlElement, { box, skewed }: OnSlide, figure: Figure, holder = shape): void {
    const { deck, styles, ground, fields } = walk;
    // Counted once for the shape, however many slides show it.
    const lost: Lost = (code) => deck.lost(code, shape);
    const chain = chainOf(styles, shape);
    const outline = 'outline' in figure ? figure.outline : undefined;
    // What the canvas never draws loses nothing: a dropped outline's paint, a path's unpainted part.
    const lostIf = (drawn: boolean): Lost => (drawn ? lost : () => {});
    const color = fillColor(chain, styles, lostIf('kind' in figure || !!outline?.some((g) => g.filled)));
    const paint = { fill: fillOf(color), ...strokeOf(chain, styles, deck, holder === shape ? 'solid' : 'none') };
    const read = textOf(
        {
            holder,
            styles,
            chain,
            paragraphStyle: odfAttr(shape, 'draw:text-style-name'),
            ground: color ?? ground,
            fields,
        },
        deck,
        lost,
    );
    if (odfAttr(shape, 'presentation:class') === 'title') walk.title ||= read?.line ?? '';
    const painted = paint.fill !== NO_FILL || paint.strokeColor !== TRANSPARENT_COLOR;
    if (skewed && (painted || read)) lost('shapes-simplified');
    const turn = read ? textTurn(shape, chain) : 0;
    // LibreOffice grows a rectangle with its text, corners and all.
    const grows = read && chain.property('style:graphic-properties', 'draw:auto-grow-height') === 'true';
    const isTextBox = grows && 'kind' in figure && figure.kind.type === 'rectangle';
    pushShape(walk, shape, {
        figure: isTextBox ? { kind: { ...figure.kind, autoFit: true } } : figure,
        box,
        paint,
        ends: [readArrowhead(chain, styles, 'start'), readArrowhead(chain, styles, 'end')],
        text: read?.text,
        textBox: turn === 0 ? undefined : turned(box, turn),
    });
}

// The quarter turns the text takes over its shape's: its writing mode, or the angle a PowerPoint text is turned by.
function textTurn(shape: XmlElement, chain: StyleChain): number {
    const mode =
        chain.property('style:graphic-properties', 'loext:writing-mode') ??
        chain.property('style:paragraph-properties', 'style:writing-mode') ??
        '';
    const geometry = odfChild(shape, 'draw:enhanced-geometry');
    const angle = Number(geometry && odfAttr(geometry, 'draw:text-rotate-angle')) || 0;
    const turn = (mode.startsWith('tb') ? 90 : mode.startsWith('bt') ? 270 : 0) - angle;
    return (((Math.round(turn / 90) * 90) % 360) + 360) % 360;
}

// ── Frames ──────────────────────────────────────────────────────────────────────────────────────────────────────

function readFrame(walk: Walk, frame: XmlElement): void {
    const textBox = odfChild(frame, 'draw:text-box');
    const least = (name: OdfName) => readLength(textBox && odfAttr(textBox, name));
    const placed = placedOn(walk, frame, { width: least('fo:min-width'), height: least('fo:min-height') });
    if (!placed) return;
    const held = odfElements(frame).find((child) => HELD.has(odfName(child) ?? ''));
    const images = odfChildren(frame, 'draw:image');
    if (held) {
        const object = walk.deck.pkg.object(odfAttr(held, 'xlink:href'));
        const isChart = object?.kind === 'chart';
        const chart = isChart ? readOdfChart(object, 'table', 1 / walk.deck.scale) : undefined;
        if (chart && 'parts' in chart) {
            if (chart.simplified) walk.deck.lost('charts-simplified', frame);
            push(walk, { type: 'chart', ...placed.box, ...chart.look, ...chart.parts });
        } else if (isChart) dropped(walk, frame, 'chart', placed.box, chart && droppedChart(chart.unsupported));
        else dropped(walk, frame, HELD.get(odfName(held) ?? '') ?? 'object', placed.box);
    } else if (images.length > 0) readPicture(walk, frame, images, placed);
    else if (textBox) {
        const rounded = (readLength(odfAttr(textBox, 'draw:corner-radius')) ?? 0) > 0;
        readShape(walk, frame, placed, { kind: { ...(rounded ? ROUNDED : RECTANGLE), autoFit: true } }, textBox);
    }
}

// A frame may hold one picture in several formats, best first, such as an SVG and its PNG: the first the deck keeps.
function pictureOf(deck: DeckWalk, images: XmlElement[]): ReturnType<DeckWalk['picture']> {
    for (const image of images) {
        const part = odfMediaPart(deck.pkg.zip, odfAttr(image, 'xlink:href'), PICTURE_TYPES);
        const picture = part && deck.picture(part);
        if (picture) return picture;
    }
    return undefined;
}

function readPicture(walk: Walk, frame: XmlElement, images: XmlElement[], { box, mirrored }: OnSlide): void {
    const { deck, styles } = walk;
    const picture = pictureOf(deck, images);
    if (!picture) {
        dropped(walk, frame, 'picture', box);
        return;
    }
    const chain = chainOf(styles, frame);
    const graphic = (...names: OdfName[]) => chain.property('style:graphic-properties', ...names);
    const mirror = graphic('style:mirror') ?? '';
    const upended = mirror.includes('vertical');
    const clip = graphic('fo:clip');
    const crop = clip && picture.natural ? readClip(clip, picture.natural) : undefined;
    const stored = crop ? serializeCrop(crop) : clip?.match(/[1-9]/) ? null : '';
    if (stored === null) deck.lost('crops-dropped', frame);
    const opacity = readShare(graphic('draw:image-opacity')) ?? 1;
    push(walk, {
        type: 'image',
        ...box,
        // One upside down is half a turn of one mirrored across.
        angle: normalizeAngle(box.angle + (upended ? 180 : 0)),
        ...strokeOf(chain, styles, deck, 'none'),
        mediaName: picture.name,
        objectFit: 'fill',
        crop: stored ?? '',
        flipH: (mirror.includes('horizontal') !== upended) !== mirrored,
        opacity: Math.round(opacity * 100),
        corners: 'straight',
    });
}

// A loss the user can see on the slide, saying what was there.
function dropped(
    { deck, elements, ground }: Walk,
    drawing: XmlElement,
    what: Dropped,
    box: Box,
    lines: string[] = [DROPPED[what].label],
): void {
    deck.lost(DROPPED[what].code, drawing);
    addElement(elements, droppedBox(lines, box, automaticColor(ground), deck.slideWidth), deck);
}

// ── Lines ───────────────────────────────────────────────────────────────────────────────────────────────────────

// A route's units, hundredths of a millimeter, in points.
const ROUTE_UNIT = 72 / 2540;

// A line, a measure or a connector, whose stored route is where it runs whatever it is attached to.
function readLine(walk: Walk, shape: XmlElement, name: string): void {
    const { deck, styles } = walk;
    const at = (x: OdfName, y: OdfName) =>
        placedPoint(shape, { x: readLength(odfAttr(shape, x)) ?? 0, y: readLength(odfAttr(shape, y)) ?? 0 });
    const [start, end] = [at('svg:x1', 'svg:y1'), at('svg:x2', 'svg:y2')];
    const chain = chainOf(styles, shape);
    const paint = { fill: NO_FILL, ...strokeOf(chain, styles, deck, 'solid') };
    const ends = [readArrowhead(chain, styles, 'start'), readArrowhead(chain, styles, 'end')];
    const type = name === 'draw:connector' ? (odfAttr(shape, 'draw:type') ?? 'standard') : 'line';
    if (type === 'line') {
        const [from, to] = [inFrame(deck, start), inFrame(deck, end)];
        const { minX: x, minY: y, maxX, maxY } = pointsBounds([from, to]);
        // LibreOffice draws nothing of a line with no length.
        if (maxX === x && maxY === y) return;
        const box = { x, y, width: maxX - x, height: maxY - y, angle: 0 };
        if (onSlide(box, deck)) pushShape(walk, shape, { figure: { line: [from, to] }, box, paint, ends });
        return;
    }
    const stored = odfAttr(shape, 'svg:d');
    const unit = stored ? ROUTE_UNIT : 1;
    const route = stored ?? routeBetween(start, end, type === 'curve');
    const points: Point[] = [];
    svgSubpaths(route, (p) => {
        points.push(p);
        return p;
    });
    if (points.length === 0) return;
    // The route starts at the line's start, whatever its own origin is.
    const { minX, minY, maxX, maxY } = pointsBounds(points);
    const corner = inFrame(deck, {
        x: start.x + (minX - points[0].x) * unit,
        y: start.y + (minY - points[0].y) * unit,
    });
    const [width, height] = [maxX - minX, maxY - minY];
    const box = { ...corner, width: width * unit * deck.scale, height: height * unit * deck.scale, angle: 0 };
    if (!onSlide(box, deck)) return;
    const subpaths = svgSubpaths(route, (p) => ({ x: inBox(p.x - minX, width), y: inBox(p.y - minY, height) }));
    const outline = geometriesOf([{ filled: false, stroked: true, subpaths }], odfWork);
    const figure: Figure = { outline, route: type === 'curve' ? 'curved' : 'bent' };
    pushShape(walk, shape, { figure, box, paint, ends });
}

// PowerPoint states no route, so it is the one a connector takes with nothing around it: across, over and across.
function routeBetween(start: Point, end: Point, curved: boolean): string {
    const middle = (start.x + end.x) / 2;
    return curved
        ? `M${start.x} ${start.y}C${middle} ${start.y} ${middle} ${end.y} ${end.x} ${end.y}`
        : `M${start.x} ${start.y}H${middle}V${end.y}H${end.x}`;
}
