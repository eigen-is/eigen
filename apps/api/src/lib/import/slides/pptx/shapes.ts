// The pptx reader's shapes: readSlideShapes turns a slide's shape tree into canvas elements, the layout's and the
// master's shapes beneath the slide's own, groups flattened into their children, and a SmartArt graphic into the shapes
// of the drawing PowerPoint cached of it. A shape takes what it leaves out from its placeholder and the theme, and
// anything past the caps is refused. The deck reader calls it once per slide.

import { truncateText } from '@workspace/lib/validation';
import type { Arrowhead, Box, NewVectorElement } from '@workspace/lib/vector';
import { isBordered, normalizeAngle, serializeFill, TRANSPARENT_COLOR } from '@workspace/lib/vector';
import { ApiError } from '../../../core/errors';
import type { XmlElement } from '../../../core/xml';
import { xmlAttr, xmlElements } from '../../../core/xml';
import type { CountedWarningCode, Lost } from '../../../document/transform/protocol';
import {
    ARROWHEAD_BY_LINE_END,
    DEFAULT_LINE_WIDTH_EMU,
    DEGREE,
    diagramTextBodies,
    drawingLines,
    lineWidthEmu,
    readCrop,
    strokeStyleOf,
} from '../../../ooxml/drawingml';
import {
    A_NS,
    C_NS,
    DGM_NS,
    DSP_NS,
    isAlternateContent,
    isOn,
    OLE_NS,
    ooxmlChild,
    P_NS,
    R_NS,
    TBL_NS,
} from '../../../ooxml/ooxml';
import { CHART_NOT_IMPORTED, droppedChart } from '../../../ooxml/ooxml-chart';
import type { Part } from '../../../ooxml/opc';
import { PICTURE_NOT_IMPORTED } from '../../media';
import { IMPORT_MESSAGES } from '../../messages';
import { connectorArrow, freeformArrow } from '../connector';
import { onSlide, turned } from '../deck';
import type { Stroke } from '../elements';
import { addElement, droppedBox, HAIRLINE_PX, lineBetween, NO_FILL, NO_STROKE, pathsOf } from '../elements';
import type { GeometryPath } from '../geometry';
import { frameChart } from './chart';
import { customGeometry } from './custom-geometry';
import type { Guides } from './guides';
import { evaluateGuides, guideListOf } from './guides';
import type { PlaceholderKey, ShapeProperties, SlideInheritance } from './inherit';
import {
    decorationsOf,
    inheritedPlaceholders,
    listStyleOf,
    nonVisualOf,
    placeholderKind,
    placeholderOf,
    propertiesOf,
    readXfrm,
    spTreeOf,
} from './inherit';
import { cachedBy, charge, childOf, prefixedAttrOf } from './lookup';
import type { DeckWalk } from './package';
import { blipMedia, presentationAlternative } from './package';
import type { GroupFill } from './paint';
import { elementGradientAngle, fillIn, paintOf, styleFill, styleLine, textColorOf } from './paint';
import type { Place, Placed } from './placement';
import { inFrame, inGroup, place } from './placement';
import { PRESET_KINDS, presetGeometry } from './preset-geometry';
import { richTextOf, verticalTurnOf } from './text';

const MAX_GROUP_DEPTH = 32;

// What a dropped object leaves on the slide in its place, and the warning that counts it.
const DROPPED = {
    table: { label: 'Table not imported', code: 'tables-dropped' },
    chart: { label: CHART_NOT_IMPORTED, code: 'charts-dropped' },
    diagram: { label: 'SmartArt not imported', code: 'diagrams-dropped' },
    ole: { label: 'Embedded object not imported', code: 'objects-dropped' },
    object: { label: 'Object not imported', code: 'objects-dropped' },
    picture: { label: PICTURE_NOT_IMPORTED, code: 'images-dropped' },
} satisfies Record<string, { label: string; code: CountedWarningCode }>;
type Dropped = keyof typeof DROPPED;

const GRAPHIC_KINDS = new Map<string, Dropped>([
    [TBL_NS, 'table'],
    [C_NS, 'chart'],
    [DGM_NS, 'diagram'],
    [OLE_NS, 'ole'],
]);

// The title's text, one line, for the frame's name.
const TITLE_MAX_LENGTH = 100;

export type SlideShapes = { elements: NewVectorElement[]; title: string };

type Walk = {
    deck: DeckWalk;
    inheritance: SlideInheritance;
    // The part whose relationships name the pictures and the links.
    part: Part;
    // A layout's or master's shapes: its placeholders are prompts, never drawn on a slide.
    copied: boolean;
    out: SlideShapes;
};

export function readSlideShapes(deck: DeckWalk, inheritance: SlideInheritance): SlideShapes {
    const out: SlideShapes = { elements: [], title: '' };
    // The frame: its name, a title of at most 100 characters, weighs nothing besides.
    deck.weight.charge(1);
    const root: Place = (shape) => ({
        ...shape,
        x: shape.x * deck.scale + deck.offset.x,
        y: shape.y * deck.scale + deck.offset.y,
        width: shape.width * deck.scale,
        height: shape.height * deck.scale,
    });
    for (const part of decorationsOf(inheritance)) {
        const walk: Walk = { deck, inheritance, part, copied: true, out };
        // A slide's clrMapOvr repaints them.
        const key = `${part.path} ${JSON.stringify([...inheritance.theme.colors.map])}`;
        const known = deck.decorations.get(key);
        if (known) {
            for (const element of known) push(walk, { ...element });
            continue;
        }
        const elements = out.elements.length;
        const tree = spTreeOf(part.root);
        if (tree) readTree(walk, xmlElements(tree), root, 0, undefined);
        deck.decorations.set(key, out.elements.slice(elements));
    }
    const tree = spTreeOf(inheritance.slide.root);
    const walk: Walk = { deck, inheritance, part: inheritance.slide, copied: false, out };
    if (tree) readTree(walk, xmlElements(tree), root, 0, undefined);
    // A slide without a title keeps the name its cSld gives it, which the writer writes a frame's name to.
    const cSld = childOf(inheritance.slide.root, P_NS, 'cSld');
    out.title ||= truncateText((cSld && xmlAttr(cSld, '', 'name')?.trim()) ?? '', TITLE_MAX_LENGTH);
    return out;
}

function readTree(walk: Walk, shapes: XmlElement[], placeIn: Place, depth: number, group: GroupFill | undefined): void {
    if (depth > MAX_GROUP_DEPTH) throw new ApiError(413, IMPORT_MESSAGES.pptx.tooLarge);
    for (const shape of shapes) {
        charge(1);
        if (isAlternateContent(shape)) {
            readTree(walk, presentationAlternative(shape), placeIn, depth + 1, group);
            continue;
        }
        if (!DRAWN.get(shape.ns)?.has(shape.local)) continue;
        const cNvPr = childOf(nonVisualOf(shape) ?? shape, shape.ns, 'cNvPr');
        if (cNvPr && isOn(xmlAttr(cNvPr, '', 'hidden'))) continue;
        if (shape.local === 'grpSp') {
            const grpSpPr = childOf(shape, shape.ns, 'grpSpPr');
            const xfrm = readXfrm(grpSpPr && childOf(grpSpPr, A_NS, 'xfrm'));
            const fill = fillIn(grpSpPr);
            const size = fill && xfrm ? place(placeIn, xfrm).box : { width: 1, height: 1 };
            const angle = elementGradientAngle(size.width, size.height);
            const groupFill: GroupFill | undefined =
                fill && ((lost) => paintOf(fill, walk.inheritance.theme, { group, angle, lost }) ?? group?.(lost));
            readTree(walk, xmlElements(shape), xfrm ? inGroup(placeIn, xfrm) : placeIn, depth + 1, groupFill ?? group);
            continue;
        }
        if (shape.local === 'contentPart') {
            walk.deck.lost(DROPPED.object.code, shape);
            continue;
        }
        const own = placeholderOf(shape);
        if (walk.copied && own) continue;
        const inherited = own ? inheritedPlaceholders(own, walk.inheritance) : [];
        const chain = [propertiesOf(shape), ...inherited.map((placeholder) => placeholder.properties)];
        const xfrm = chain.find((link) => link.xfrm)?.xfrm;
        if (!xfrm) continue;
        const placed = place(placeIn, xfrm);
        if (!onSlide(placed.box, walk.deck)) continue;
        // The p:style the shape paints by: a placeholder with none of its own takes its layout's or master's.
        const style = chain.find((link) => link.style)?.style;
        if (shape.local === 'graphicFrame') readGraphicFrame(walk, shape, placed, placeIn, depth);
        else if (shape.local === 'pic') readPicture(walk, shape, chain, linesOf(chain, walk, style), placed);
        else {
            // A SmartArt drawing's shape sets its text in a box of its own, turned by the shape's turn and its own.
            const text = readXfrm(childOf(shape, DSP_NS, 'txXfrm'));
            const textBox = text && place(placeIn, { ...text, rot: xfrm.rot + text.rot }).box;
            readShape(walk, { shape, own, chain, style, placed, textBox, group });
        }
    }
}

// The shapes a slide's tree holds, and those of the drawing PowerPoint caches of a SmartArt graphic.
const DRAWN = new Map([
    [P_NS, new Set(['sp', 'pic', 'cxnSp', 'grpSp', 'graphicFrame', 'contentPart'])],
    [DSP_NS, new Set(['sp', 'grpSp'])],
]);

function push(walk: Walk, element: NewVectorElement): void {
    addElement(walk.out.elements, element, walk.deck);
}

// A drawn shape and what it inherits: its placeholder, what it and the layout's and master's placeholders it takes from
// state, nearest first, and where it lands.
type Leaf = {
    shape: XmlElement;
    own: PlaceholderKey | undefined;
    chain: ShapeProperties[];
    // The p:style its paint and text take.
    style: XmlElement | undefined;
    placed: Placed;
    // Where its text goes, when not in the shape's own box.
    textBox?: Box;
    group: GroupFill | undefined;
};

function readShape(walk: Walk, leaf: Leaf): void {
    const { shape, own, chain, style, placed, textBox: textAt, group } = leaf;
    const { theme } = walk.inheritance;
    const shaped = chain.find((link) => link.geometry !== undefined);
    const geometry = shaped?.geometry ?? 'rect';
    const kind = PRESET_KINDS.get(geometry);
    const native = kind !== undefined || geometry === 'pie';
    const linear = LINES.has(geometry);
    const connector = CONNECTORS.get(geometry);
    const outline = native || linear ? undefined : outlineOf(shaped?.geom, geometry, placed);
    const body = childOf(shape, shape.ns, 'txBody');
    const lines = linesOf(chain, walk, style);
    const source = body && {
        body,
        inherited: chain.slice(1),
        listStyle: listStyleOf(own, walk.inheritance),
        style,
        rels: walk.part.rels,
    };
    // Counted once for the shape, however many slides show it.
    const lost: Lost = (code) => walk.deck.lost(code, shape);
    const text = source && richTextOf(source, theme, walk.deck, lost);
    if (text && body && own && placeholderKind(own.type) === 'title' && !walk.copied) walk.out.title ||= titleOf(body);
    const { box } = placed;
    const turn = text && source ? verticalTurnOf(source, lost) : 0;
    const textBox = turned(textAt ?? box, turn);
    // What the canvas never draws loses nothing: a line's fill, a dropped outline's paint, a path's unpainted part.
    const lostIf = (drawn: boolean) => (drawn ? lost : UNDRAWN);
    const fill = fillOf(chain, walk, { group, style, box, lost: lostIf(native || !!outline?.some((g) => g.filled)) });
    const stroke = strokeOf(lines, walk, lostIf(native || linear || !!outline?.some((g) => g.stroked)));
    const paint = { fill, ...stroke };
    const ends = [arrowheadOf(lines.lns, 'headEnd'), arrowheadOf(lines.lns, 'tailEnd')];
    const painted = paint.fill !== NO_FILL || paint.strokeColor !== TRANSPARENT_COLOR;
    // The canvas insets a bordered element's text past its border too, where PowerPoint's inset runs from the edge.
    const framedBy = (stroke: Stroke) =>
        text && {
            ...text,
            padding: isBordered(stroke) ? Math.max(0, text.padding - stroke.strokeWidth) : text.padding,
        };
    const framed = framedBy(paint);
    // txBox marks a text box. A marked straight rectangle is one, and any other marked shape keeps its text in a box
    // on top.
    const cNvSpPr = childOf(nonVisualOf(shape) ?? shape, shape.ns, 'cNvSpPr');
    const marked = isOn(cNvSpPr && xmlAttr(cNvSpPr, '', 'txBox'));
    // Text in the shape's own box and level goes into the shape. Text with a box of its own, or turned, sits on top.
    const inside = !textAt && turn === 0 && !marked ? framed : undefined;
    const textOnTop = () =>
        text &&
        push(walk, {
            type: 'rectangle',
            autoFit: true,
            ...textBox,
            ...text,
            ...NO_STROKE,
            fill: NO_FILL,
            corners: 'straight',
        });
    // A shape holding its text is drawn even unpainted.
    const shapeAndText = (drawn: NewVectorElement) => {
        if (inside) push(walk, { ...box, ...paint, ...drawn, ...inside });
        else {
            if (painted) push(walk, { ...box, ...paint, ...drawn });
            textOnTop();
        }
    };
    // A placeholder such as a title or a footer is a text box too, and so is a body that grows its shape to its text.
    // A text box grows with its text, where a rectangle lets it spill.
    const bodyPr = body && childOf(body, A_NS, 'bodyPr');
    const grows = bodyPr !== undefined && childOf(bodyPr, A_NS, 'spAutoFit') !== undefined;
    // An empty one marked txBox comes back too while it paints, since the export marks every text box.
    const textBoxed = framed ? own !== undefined || marked || grows : marked && painted;
    if (textBoxed && !textAt && kind?.type === 'rectangle' && kind.corners === 'straight')
        push(walk, { type: 'rectangle', autoFit: true, ...textBox, ...framed, ...paint, corners: 'straight' });
    else if (kind) shapeAndText(kind);
    else if (geometry === 'pie') shapeAndText({ type: 'pie', ...pieAngles(shaped?.geom, placed) });
    else if (linear) {
        if (paint.strokeColor !== TRANSPARENT_COLOR)
            push(walk, { ...lineBetween(placed.start, placed.end, stroke, ends), fill });
        textOnTop();
    } else if (outline) {
        const headed = ends.some((end) => end !== 'none') && paint.strokeColor !== TRANSPARENT_COLOR;
        // A connector with a head is the arrow that draws it, and so is an open freeform line with one, which is how
        // the pptx export writes an arrow of more than two points. One without a head stays a path.
        const [line, ...more] = outline;
        const freeform =
            geometry === 'custGeom' && more.length === 0 && line.stroked && (!line.filled || paint.fill === NO_FILL);
        const arrow = !headed
            ? undefined
            : connector
              ? connectorArrow(connector, line.path, box, stroke, ends)
              : freeform
                ? freeformArrow(line.path, box, stroke, ends)
                : undefined;
        if (arrow) push(walk, arrow);
        else {
            const paths = pathsOf(outline, box, paint);
            // A path has no arrowheads, and PowerPoint draws a line's ends only on an open one, such as an arc's.
            if (headed && outline.some((g) => g.stroked && !g.closed)) lost('shapes-simplified');
            // A shape drawn as one closed path holds its text, as a kind does, and so does one that paints nothing.
            // The text is inset past the border that path draws, which a path marked stroke="0" does not.
            const holder: (NewVectorElement & Stroke) | undefined =
                paths.length === 1
                    ? paths[0]
                    : more.length === 0
                      ? {
                            type: 'path',
                            ...box,
                            path: line.path,
                            closed: line.closed,
                            fill: NO_FILL,
                            ...NO_STROKE,
                        }
                      : undefined;
            if (inside && holder?.closed) {
                push(walk, { ...holder, ...framedBy(holder) });
                return;
            }
            for (const element of paths) push(walk, element);
        }
        textOnTop();
    } else {
        // A custGeom or preset past the path caps or the read's budget, or a preset no definition names.
        if (painted) lost('shapes-simplified');
        textOnTop();
    }
}

function readPicture(
    walk: Walk,
    shape: XmlElement,
    chain: ShapeProperties[],
    lines: Lines,
    { box, mirrored }: Placed,
): void {
    const blipFill = ooxmlChild(shape, shape.ns, 'blipFill', presentationAlternative);
    const blip = blipFill && childOf(blipFill, A_NS, 'blip');
    const part = blipMedia(walk.deck.pkg, walk.part, blip);
    const mediaName = part && walk.deck.mediaName(part);
    if (!mediaName) {
        // A blip naming no picture is an empty placeholder's prompt, not a picture.
        if (part || (blip && (prefixedAttrOf(blip, R_NS, 'embed') || prefixedAttrOf(blip, R_NS, 'link'))))
            dropped(walk, shape, 'picture', box);
        return;
    }
    const lost: Lost = (code) => walk.deck.lost(code, shape);
    const crop = readCrop(blipFill && childOf(blipFill, A_NS, 'srcRect'));
    if (crop === null) lost('crops-dropped');
    push(walk, {
        type: 'image',
        ...box,
        ...strokeOf(lines, walk, lost),
        mediaName,
        objectFit: 'fill',
        crop: crop ?? '',
        flipH: mirrored,
        // PowerPoint's crop to a rounded rectangle, as the pptx export writes a picture's curved corners.
        corners: chain.find((link) => link.geometry !== undefined)?.geometry === 'roundRect' ? 'curved' : 'straight',
    });
}

// A chart the reader draws becomes a chart, and a SmartArt graphic the shapes of the drawing PowerPoint cached of it.
// Any other graphic, and one it can't draw, leaves a box saying what was there.
function readGraphicFrame(walk: Walk, shape: XmlElement, { box, xfrm }: Placed, placeIn: Place, depth: number): void {
    const graphic = childOf(shape, A_NS, 'graphic');
    const data = graphic && childOf(graphic, A_NS, 'graphicData');
    const kind = GRAPHIC_KINDS.get((data && xmlAttr(data, '', 'uri')) ?? '') ?? 'object';
    if (kind === 'diagram') {
        const relIds = data && childOf(data, DGM_NS, 'relIds');
        const diagram = relIds && walk.deck.pkg.diagram(walk.part, relIds);
        const drawing = diagram?.drawing;
        const tree = drawing && childOf(drawing.root, DSP_NS, 'spTree');
        const before = walk.out.elements.length;
        if (drawing && tree) {
            const inDrawing: Walk = { ...walk, part: drawing };
            readTree(inDrawing, xmlElements(tree), inFrame(placeIn, xfrm), depth + 1, undefined);
        }
        // The drawing's shapes are loose on the slide: the canvas has no groups, and nothing lays them out again. A
        // drawing PowerPoint cached empty shows nothing, so the box stands in for it with the graphic's text.
        if (walk.out.elements.length > before) walk.deck.lost('diagrams-flattened', shape);
        else dropped(walk, shape, kind, box, [DROPPED.diagram.label, ...diagramLines(diagram?.data)]);
        return;
    }
    const chart =
        kind === 'chart' && data ? frameChart(walk.deck, walk.part, data, walk.inheritance.theme.colors) : undefined;
    if (chart && 'parts' in chart) {
        if (chart.simplified) walk.deck.lost('charts-simplified', shape);
        push(walk, { type: 'chart', ...box, ...chart.look, ...chart.parts });
    } else dropped(walk, shape, kind, box, chart && droppedChart(chart.unsupported));
}

const diagramTexts = cachedBy<null, string[]>();

// A SmartArt graphic's text, a line each, for the box that stands in for a graphic without a drawing.
function diagramLines(data: XmlElement | undefined): string[] {
    if (!data) return [];
    return diagramTexts(data, null, () => {
        const bodies = diagramTextBodies(data);
        charge(bodies.length);
        return bodies
            .flatMap(drawingLines)
            .map((line) => line.trim())
            .filter(Boolean);
    });
}

// A loss the user can see on the slide, saying what was there.
function dropped(walk: Walk, shape: XmlElement, what: Dropped, box: Box, lines = [DROPPED[what].label]): void {
    walk.deck.lost(DROPPED[what].code, shape);
    push(walk, droppedBox(lines, box, textColorOf(walk.inheritance.theme.colors), walk.deck.slideWidth));
}

function titleOf(body: XmlElement): string {
    return truncateText(drawingLines(body).join(' ').replace(/\s+/g, ' ').trim(), TITLE_MAX_LENGTH);
}

// The first fill the chain states, a placeholder's own before its layout's and master's. Without one, the fill is
// p:style's fillRef, whose phClr is that style's color.
function fillOf(
    chain: ShapeProperties[],
    walk: Walk,
    { group, style, box, lost }: { group: GroupFill | undefined; style: XmlElement | undefined; box: Box; lost: Lost },
): string {
    const { theme } = walk.inheritance;
    const options = { group, angle: elementGradientAngle(box.width, box.height), lost };
    const fill = chain.find((link) => link.fill)?.fill;
    const reference = style && childOf(style, A_NS, 'fillRef');
    const paint = fill
        ? paintOf(fill, theme, options)
        : reference && paintOf(styleFill(theme, xmlAttr(reference, '', 'idx')), theme, { ...options, reference });
    return paint ? serializeFill({ ...paint, style: 'solid' }) : NO_FILL;
}

// The a:ln the chain states, nearest first, then the lnStyleLst entry p:style's lnRef names: each of width, dash, ends
// and color comes from the first that states it.
type Lines = { lns: XmlElement[]; entry: XmlElement | undefined; reference: XmlElement | undefined };

function linesOf(chain: ShapeProperties[], walk: Walk, style: XmlElement | undefined): Lines {
    const reference = style && childOf(style, A_NS, 'lnRef');
    const entry = reference && styleLine(walk.inheritance.theme, xmlAttr(reference, '', 'idx'));
    const lns = chain.flatMap((link) => link.ln ?? []);
    return { lns: entry ? [...lns, entry] : lns, entry, reference };
}

// No a:ln and no lnRef, or neither stating a color, is no stroke. A gradient line strokes in its first color.
function strokeOf(lines: Lines, walk: Walk, lost: Lost): Stroke {
    const ln = lines.lns.find((found) => fillIn(found) !== undefined);
    const fill = fillIn(ln);
    const reference = ln === lines.entry ? lines.reference : undefined;
    const paint = fill && paintOf(fill, walk.inheritance.theme, { reference, lost });
    if (fill && paint?.type === 'gradient') lost('fills-simplified');
    const color = paint?.type === 'gradient' ? paint.from : paint?.color;
    if (!color || color === TRANSPARENT_COLOR) return NO_STROKE;
    const width =
        lines.lns.map((found) => lineWidthEmu(xmlAttr(found, '', 'w'))).find((found) => found !== undefined) ??
        DEFAULT_LINE_WIDTH_EMU;
    const preset = lines.lns.map((found) => childOf(found, A_NS, 'prstDash')).find((found) => found !== undefined);
    const dash = preset && xmlAttr(preset, '', 'val');
    return {
        strokeColor: color,
        strokeWidth: width > 0 ? width * walk.deck.scale : HAIRLINE_PX,
        strokeStyle: strokeStyleOf(dash),
    };
}

const LINES = new Set(['line', 'straightConnector1']);

const CONNECTORS: ReadonlyMap<string, 'bent' | 'curved'> = new Map([
    ['bentConnector2', 'bent'],
    ['bentConnector3', 'bent'],
    ['bentConnector4', 'bent'],
    ['bentConnector5', 'bent'],
    ['curvedConnector2', 'curved'],
    ['curvedConnector3', 'curved'],
    ['curvedConnector4', 'curved'],
    ['curvedConnector5', 'curved'],
]);

const outlines = cachedBy<string, GeometryPath[] | undefined>();

// A custGeom's or preset's paths in the shape's own extents, which are its guides' w and h, mirrored as the shape
// lands. They are worked out once per geometry, however many slides show it.
function outlineOf(
    geom: XmlElement | undefined,
    geometry: string,
    { xfrm, mirrored }: Placed,
): GeometryPath[] | undefined {
    if (!geom) return undefined;
    return outlines(geom, `${xfrm.cx} ${xfrm.cy} ${mirrored}`, () =>
        geometry === 'custGeom'
            ? customGeometry(geom, xfrm.cx, xfrm.cy, mirrored)
            : presetGeometry(geometry, childOf(geom, A_NS, 'avLst'), xfrm.cx, xfrm.cy, mirrored),
    );
}

// A pie's adj1 and adj2 are angles on the ellipse as drawn in its own box; the kind's are its box-normalized circle's,
// which a group's scale leaves alone.
function pieAngles(preset: XmlElement | undefined, placed: Placed): { startAngle: number; sweepAngle: number } {
    const { cx: width, cy: height } = placed.xfrm;
    const list = preset && childOf(preset, A_NS, 'avLst');
    const guides =
        list && pieGuides(list, `${width} ${height}`, () => evaluateGuides(width, height, guideListOf(list)));
    const degrees = (name: string, fallback: number) => {
        const value = guides?.get(name);
        return value === undefined ? fallback : value / DEGREE;
    };
    const parametric = (visual: number) => {
        const r = (visual * Math.PI) / 180;
        return normalizeAngle((Math.atan2(width * Math.sin(r), height * Math.cos(r)) * 180) / Math.PI);
    };
    const start = parametric(degrees('adj1', 0));
    const end = parametric(degrees('adj2', 270));
    const sweep = normalizeAngle(end - start) || 360;
    // A mirrored slice runs the other way round its box.
    return { startAngle: placed.mirrored ? normalizeAngle(180 - start - sweep) : start, sweepAngle: sweep };
}

// A pie's avLst evaluated once for its extents, however many shapes its placeholder places.
const pieGuides = cachedBy<string, Guides | undefined>();

// An a:ln's headEnd or tailEnd, the nearest that states one, as the arrowhead that draws closest.
function arrowheadOf(lns: XmlElement[], local: 'headEnd' | 'tailEnd'): Arrowhead {
    const decoration = lns.map((ln) => childOf(ln, A_NS, local)).find((found) => found !== undefined);
    return ARROWHEAD_BY_LINE_END.get((decoration && xmlAttr(decoration, '', 'type')) ?? 'none') ?? 'none';
}

const UNDRAWN: Lost = () => {};
