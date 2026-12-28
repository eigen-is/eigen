// What the drawings of every OpenDocument file share, both ways: where a frame or a shape lies, the side of a picture a
// crop cuts off, and the fill, the line and the arrowheads a graphic style draws with. A length is in points and
// everything else in Eigen's own terms. What a slide, a page or a sheet makes of a drawing is up to its format.

import { gradientStops } from '@workspace/lib/background';
import type { FillPaint } from '@workspace/lib/types/background';
import type { Arrowhead, Box, ImageCrop, Point, StrokeStyle } from '@workspace/lib/vector';
import { normalizeAngle, serializeCrop } from '@workspace/lib/vector';
import { escapeXml } from '@workspace/lib/xml';
import type { XmlElement } from '../core/xml';
import type { OdfName } from './odf';
import { colorAndOpacity, odfAttr, odfChild, percentOf, pt, readColor, readLength, readShare } from './odf';
import type { StylePool } from './style-pool';
import type { OdfStyles, StyleChain } from './styles';

type Lookup = Pick<StyleChain, 'property'>;
type Resources = Pick<OdfStyles, 'drawing'>;

// What a drawing's style says of how it is placed and painted.
export const graphic = (chain: Lookup, ...names: OdfName[]) => chain.property('style:graphic-properties', ...names);

type Size = { width: number; height: number };

// x' = a·x + c·y + e, y' = b·x + d·y + f, with y pointing down.
type Matrix = [a: number, b: number, c: number, d: number, e: number, f: number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

// The first applies first.
function product([a, b, c, d, e, f]: Matrix, [a2, b2, c2, d2, e2, f2]: Matrix): Matrix {
    return [
        a2 * a + c2 * b,
        b2 * a + d2 * b,
        a2 * c + c2 * d,
        b2 * c + d2 * d,
        a2 * e + c2 * f + e2,
        b2 * e + d2 * f + f2,
    ];
}

function applied([a, b, c, d, e, f]: Matrix, { x, y }: Point): Point {
    return { x: a * x + c * y + e, y: b * x + d * y + f };
}

// A draw:transform's steps in the order they are written, which is the order they apply in. Its angles are in radians
// and turn against the clock.
function readTransform(value: string | undefined): Matrix {
    let matrix = IDENTITY;
    for (const [, name, list] of value?.matchAll(/(matrix|rotate|scale|skewX|skewY|translate)\s*\(([^()]*)\)/g) ?? []) {
        const values = list.split(/[\s,]+/).filter(Boolean);
        const [p = 0, q, r = 0, s = 0] = values.map(Number);
        const length = (at: number) => readLength(values[at]) ?? 0;
        const step: Matrix =
            name === 'matrix'
                ? [p, q ?? 0, r, s, length(4), length(5)]
                : name === 'rotate'
                  ? [Math.cos(p), -Math.sin(p), Math.sin(p), Math.cos(p), 0, 0]
                  : name === 'scale'
                    ? [p, 0, 0, q ?? p, 0, 0]
                    : name === 'skewX'
                      ? [1, 0, Math.tan(-p), 1, 0, 0]
                      : name === 'skewY'
                        ? [1, Math.tan(-p), 0, 1, 0, 0]
                        : [1, 0, 0, 1, length(0), length(1)];
        matrix = product(matrix, step);
    }
    return matrix.every(Number.isFinite) ? matrix : IDENTITY;
}

// The angle between a drawing's sides may be this far off a right one, which is what rounding makes of one that is not
// skewed.
const MAX_SKEW = 0.01;

// `mirrored` says that the drawing is flipped across its height before it turns, and `skewed` that its sides stand at an
// angle no box has.
export type Placed = { box: Box; mirrored: boolean; skewed: boolean };

// `size` is what the drawing's content says of its own size, for a frame that leaves a side out. Undefined for one
// without a size.
export function placedBox(drawing: XmlElement, size: Partial<Size> = {}): Placed | undefined {
    const width = readLength(odfAttr(drawing, 'svg:width')) ?? size.width;
    const height = readLength(odfAttr(drawing, 'svg:height')) ?? size.height;
    if (width === undefined || height === undefined || width < 0 || height < 0) return undefined;
    const transform = readTransform(odfAttr(drawing, 'draw:transform'));
    const [a, b, c, d] = transform;
    const along = Math.hypot(a, b);
    const area = a * d - b * c;
    if (along === 0 || area === 0) return undefined;
    const x = readLength(odfAttr(drawing, 'svg:x')) ?? 0;
    const y = readLength(odfAttr(drawing, 'svg:y')) ?? 0;
    const center = applied(transform, { x: x + width / 2, y: y + height / 2 });
    const [w, h] = [width * along, (height * Math.abs(area)) / along];
    const mirrored = area < 0;
    const turn = (Math.atan2(b, a) * 180) / Math.PI + (mirrored ? 180 : 0);
    return {
        box: { x: center.x - w / 2, y: center.y - h / 2, width: w, height: h, angle: normalizeAngle(turn) },
        mirrored,
        skewed: Math.abs(a * c + b * d) > MAX_SKEW * along * Math.hypot(c, d),
    };
}

// The quarter turns the text takes over its drawing's, in degrees with the clock: its writing mode, or the angle a
// PowerPoint text is turned by.
export function textTurn(drawing: XmlElement, chain: Lookup): number {
    const mode =
        graphic(chain, 'loext:writing-mode', 'style:writing-mode') ??
        chain.property('style:paragraph-properties', 'style:writing-mode') ??
        '';
    const geometry = odfChild(drawing, 'draw:enhanced-geometry');
    const angle = Number(geometry && odfAttr(geometry, 'draw:text-rotate-angle')) || 0;
    const turn = (mode.startsWith('tb') ? 90 : mode.startsWith('bt') ? 270 : 0) - angle;
    return normalizeAngle(Math.round(turn / 90) * 90);
}

// A point of the drawing, such as the end of a line, where its transform puts it.
export function placedPoint(drawing: XmlElement, point: Point): Point {
    return applied(readTransform(odfAttr(drawing, 'draw:transform')), point);
}

// A turned drawing states no place of its own: it turns about its corner, which then moves to where it lands.
export function boxAttributes({ x, y, width, height, angle }: Box): string {
    const size = ` svg:width="${pt(width)}" svg:height="${pt(height)}"`;
    if (angle === 0) return `${size} svg:x="${pt(x)}" svg:y="${pt(y)}"`;
    const turn = (-angle * Math.PI) / 180;
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    const corner = {
        x: x + width / 2 - (width / 2) * cos - (height / 2) * sin,
        y: y + height / 2 + (width / 2) * sin - (height / 2) * cos,
    };
    return `${size} draw:transform="rotate (${Math.round(turn * 1e7) / 1e7}) translate (${pt(corner.x)} ${pt(corner.y)})"`;
}

// A frame around something that paints itself, such as a chart. LibreOffice gives one without a style a line and a fill.
export function plainFrameStyle(pool: StylePool, extra = ''): string {
    return pool.use(
        'fr',
        (name) =>
            `<style:style style:name="${name}" style:family="graphic"><style:graphic-properties draw:stroke="none" draw:fill="none"${extra}/></style:style>`,
    );
}

const ROUND_RECTANGLE_FORMULAS = [
    '45',
    '$0 *sin(?f0 *(pi/180))',
    '?f1 *3163/7636',
    'left+?f2 ',
    'top+?f2 ',
    'right-?f2 ',
    'bottom-?f2 ',
    'left+$0 ',
    'top+$0 ',
    'bottom-$0 ',
    'right-$0 ',
]
    .map((formula, i) => `<draw:equation draw:name="f${i}" draw:formula="${formula}"/>`)
    .join('');

// By draw:type, LibreOffice's own names and those it gives Office's presets.
const RECTANGLES: ReadonlyMap<string, 'straight' | 'curved'> = new Map([
    ['rectangle', 'straight'],
    ['mso-spt202', 'straight'],
    ['ooxml-rect', 'straight'],
    ['ooxml-actionButtonBlank', 'straight'],
    ['flowchart-process', 'straight'],
    ['ooxml-flowChartProcess', 'straight'],
    ['round-rectangle', 'curved'],
    ['ooxml-roundRect', 'curved'],
]);

// The corners of a shape that is a rectangle, undefined for any other. Office names no preset, so its rectangle is
// known by a path around the whole view box.
export function rectangleCorners(geometry: XmlElement): 'straight' | 'curved' | undefined {
    const named = RECTANGLES.get(odfAttr(geometry, 'draw:type') ?? '');
    if (named) return named;
    const [, width, height] = odfAttr(geometry, 'svg:viewBox')?.match(/^0 0 (\S+) (\S+)$/) ?? [];
    // The L of a line may be repeated for each point.
    const path = odfAttr(geometry, 'draw:enhanced-path')?.replaceAll('L ', '');
    const [, right, bottom] = path?.match(/^M 0 0 (\S+) 0 \1 (\S+) 0 \2 Z N$/) ?? [];
    // Office rounds the path and the view box each on its own.
    const near = (drawn: string | undefined, side: string | undefined) =>
        Math.abs(Number(drawn) - Number(side)) < Number(side) / 1000;
    return near(right, width) && near(bottom, height) ? 'straight' : undefined;
}

// The geometry of a rectangle with round corners. The radius, in the unit of the sides, counts in 21600ths of the shorter.
export function roundRectangleXml({ width, height }: Size, radius: number): string {
    const modifier = Math.min(10_800, Math.round((radius / Math.min(width, height)) * 21_600));
    return `<draw:enhanced-geometry svg:viewBox="0 0 21600 21600" draw:path-stretchpoint-x="10800" draw:path-stretchpoint-y="10800" draw:text-areas="?f3 ?f4 ?f5 ?f6" draw:type="round-rectangle" draw:modifiers="${modifier}" draw:enhanced-path="M ?f7 0 X 0 ?f8 L 0 ?f9 Y ?f7 21600 L ?f10 21600 X 21600 ?f9 L 21600 ?f8 Y ?f10 0 Z N">${ROUND_RECTANGLE_FORMULAS}<draw:handle draw:handle-position="$0 top" draw:handle-switched="true" draw:handle-range-x-minimum="0" draw:handle-range-x-maximum="10800"/></draw:enhanced-geometry>`;
}

// ── Pictures ────────────────────────────────────────────────────────────────────────────────────────────────────

// A fo:clip as shares of the picture, before a mirror as Eigen's own crop. `natural` is the picture's own size, which its
// lengths are measured on.
export function readClip(value: string | undefined, natural: Size): ImageCrop | undefined {
    const [, list] = value?.slice(0, 256).match(/^\s*rect\s*\(([^)]*)\)/) ?? [];
    if (list === undefined) return undefined;
    // A side of `auto` is uncropped.
    const [t = 0, r = 0, b = 0, l = 0] = list
        .trim()
        .split(/\s*,\s*|\s+/)
        .map((side) => readLength(side) ?? 0);
    const { width, height } = natural;
    return { l: l / width, t: t / height, r: r / width, b: b / height };
}

export function clipAttribute(crop: ImageCrop | null, natural: Size): string {
    if (!crop) return '';
    const { width, height } = natural;
    const sides = [crop.t * height, crop.r * width, crop.b * height, crop.l * width];
    return ` fo:clip="rect(${sides.map(pt).join(', ')})"`;
}

// Writer cuts a picture after it mirrors it, where a slide and Eigen cut it before. This is the crop of the one in the
// terms of the other, both ways.
export function mirroredCrop({ l, t, r, b }: ImageCrop, flips: { flipH: boolean; flipV: boolean }): ImageCrop {
    return { l: flips.flipH ? r : l, t: flips.flipV ? b : t, r: flips.flipH ? l : r, b: flips.flipV ? t : b };
}

// LibreOffice mirrors a picture across alone, so one upside down is half a turn of one mirrored across, both ways.
export type PictureLook = { angle: number; flipH: boolean; crop: string | null };

// A picture as its frame's style and transform show it. Its crop is null where the file states one Eigen can't store.
export function readPictureLook(
    chain: Lookup,
    { box, mirrored }: Pick<Placed, 'box' | 'mirrored'>,
    natural: Size | undefined,
): PictureLook {
    const mirror = graphic(chain, 'style:mirror') ?? '';
    const upended = mirror.includes('vertical');
    const clip = graphic(chain, 'fo:clip');
    const crop = clip && natural ? readClip(clip, natural) : undefined;
    return {
        angle: normalizeAngle(box.angle + (upended ? 180 : 0)),
        flipH: (mirror.includes('horizontal') !== upended) !== mirrored,
        crop: crop ? serializeCrop(crop) : clip?.match(/[1-9]/) ? null : '',
    };
}

// The angle its frame turns by, and what its style says.
export function pictureLook(
    { angle, flipH, flipV }: { angle: number; flipH: boolean; flipV: boolean },
    crop: ImageCrop | null,
    natural: Size | undefined,
): { angle: number; properties: string } {
    const mirror = flipH !== flipV ? ' style:mirror="horizontal"' : '';
    return {
        angle: normalizeAngle(angle + (flipV ? 180 : 0)),
        properties: `${mirror}${natural ? clipAttribute(crop, natural) : ''}`,
    };
}

// Each of a frame's pictures in the package's Pictures folder, best first, such as an SVG and the PNG for a reader that
// draws none.
export function imagesXml(names: (string | undefined)[]): string {
    return names
        .filter((name) => name !== undefined)
        .map(
            (name) =>
                `<draw:image xlink:href="Pictures/${escapeXml(name)}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/>`,
        )
        .join('');
}

// ── Fill, line and arrowheads ───────────────────────────────────────────────────────────────────────────────────

// Its angle is a true one in CSS's terms, up at 0 and with the clock.
type Gradient = Omit<Extract<FillPaint, { type: 'gradient' }>, 'type'>;

// `kind` is undefined where no style says how the drawing fills. The color of a gradient is the one it starts in, and
// that of a hatch the one behind its lines, or of its lines where nothing is behind them. `shape` is how a gradient
// spreads, such as linear or radial, and `picture` the definition that links the picture of a bitmap.
export type ReadFill = {
    kind: string | undefined;
    color: string | undefined;
    gradient?: Gradient & { shape: string | undefined };
    picture?: XmlElement;
};

// `property` asks the group a drawing's fill is in, which a page keeps with its own properties.
export function readFill(property: (...names: OdfName[]) => string | undefined, styles: Resources): ReadFill {
    const kind = property('draw:fill');
    const opacity = readShare(property('draw:opacity'));
    const solid = property('draw:fill-color');
    const ramp = kind === 'gradient' && styles.drawing('draw:gradient', property('draw:fill-gradient-name'));
    const hatch =
        kind === 'hatch' &&
        property('draw:fill-hatch-solid') !== 'true' &&
        styles.drawing('draw:hatch', property('draw:fill-hatch-name'));
    const color = ramp ? odfAttr(ramp, 'draw:start-color') : hatch ? odfAttr(hatch, 'draw:color') : solid;
    // A gradient of the opacity stands in for the plain one.
    const fade = ramp && styles.drawing('draw:opacity', property('draw:opacity-name'));
    return {
        kind: opacity === 0 && !fade ? 'none' : kind,
        color: readColor(color, opacity),
        gradient: ramp ? readGradient(ramp, fade || undefined, opacity) : undefined,
        picture: kind === 'bitmap' ? styles.drawing('draw:fill-image', property('draw:fill-image-name')) : undefined,
    };
}

function readGradient(ramp: XmlElement, fade: XmlElement | undefined, opacity: number | undefined) {
    const end = (color: OdfName, share: OdfName) =>
        readColor(odfAttr(ramp, color), fade ? readShare(odfAttr(fade, share)) : opacity);
    const [from, to] = [end('draw:start-color', 'draw:start'), end('draw:end-color', 'draw:end')];
    if (!from || !to) return undefined;
    const angle = normalizeAngle(180 - readAngle(odfAttr(ramp, 'draw:angle')));
    return { shape: odfAttr(ramp, 'draw:style'), from, to, angle };
}

// In degrees against the clock. PowerPoint and Google Slides write a bare number, which counts tenths.
function readAngle(value: string | undefined): number {
    const angle = Number.parseFloat(value ?? '') || 0;
    return value?.trim().endsWith('deg') ? angle : angle / 10;
}

export function fillAttributes(color: string, opacity = 1): string {
    const paint = colorAndOpacity(color, opacity);
    if (!paint) return ' draw:fill="none"';
    const see = paint.opacity < 1 ? ` draw:opacity="${percentOf(paint.opacity)}"` : '';
    return ` draw:fill="solid" draw:fill-color="${paint.color}"${see}`;
}

// A gradient's definition stands in `common`, the pool of the file's common styles. LibreOffice draws its nine stops,
// and a program that knows two colors its ends. One that fades as it goes needs a second gradient, of its opacity.
export function gradientAttributes(common: StylePool, { from, to, angle }: Gradient, opacity = 1): string {
    const stops = gradientStops(from, to);
    const [first, last] = [stops[0], stops[stops.length - 1]];
    const along = `draw:style="linear" draw:angle="${Math.round(normalizeAngle(180 - angle) * 100) / 100}deg" draw:border="0%"`;
    const colors = stops.map(
        (stop) =>
            `<loext:gradient-stop svg:offset="${stop.offset}" loext:color-type="rgb" loext:color-value="${stop.color}"/>`,
    );
    const gradient = common.use(
        'Gradient',
        (name) =>
            `<draw:gradient draw:name="${name}" ${along} draw:start-color="${first.color}" draw:end-color="${last.color}" draw:start-intensity="100%" draw:end-intensity="100%">${colors.join('')}</draw:gradient>`,
    );
    const [start, end] = [first, last].map((stop) => percentOf(stop.opacity * opacity));
    const fade = () =>
        common.use(
            'Fade',
            (name) => `<draw:opacity draw:name="${name}" ${along} draw:start="${start}" draw:end="${end}"/>`,
        );
    const see = start !== end ? ` draw:opacity-name="${fade()}"` : start !== '100%' ? ` draw:opacity="${start}"` : '';
    return ` draw:fill="gradient" draw:fill-gradient-name="${gradient}"${see}`;
}

export type OdfStroke = { color: string; widthPt: number; style: StrokeStyle };

// Undefined for no line. `fallback` is what the drawing has where no style says: a shape has a line, a frame none.
export function readStroke(chain: Lookup, styles: Resources, fallback: 'solid' | 'none'): OdfStroke | undefined {
    const kind = graphic(chain, 'draw:stroke') ?? fallback;
    if (kind === 'none') return undefined;
    const opacity = readShare(graphic(chain, 'svg:stroke-opacity'));
    if (opacity === 0) return undefined;
    const widthPt = Math.max(0, readLength(graphic(chain, 'svg:stroke-width')) ?? 0);
    const dash = kind === 'dash' ? styles.drawing('draw:stroke-dash', graphic(chain, 'draw:stroke-dash')) : undefined;
    return {
        color: readColor(graphic(chain, 'svg:stroke-color') ?? '#000000', opacity) ?? '#000000',
        widthPt,
        style: kind !== 'dash' ? 'solid' : dash && isDotted(dash, widthPt) ? 'dotted' : 'dashed',
    };
}

// Dots no longer than the line is wide, or of no length stated, and nothing longer between them.
function isDotted(dash: XmlElement, widthPt: number): boolean {
    const length = odfAttr(dash, 'draw:dots1-length');
    const second = odfAttr(dash, 'draw:dots2-length');
    const isDot = (value: string | undefined) => {
        const percent = value?.match(/^(\d+(?:\.\d+)?)%$/)?.[1];
        return percent !== undefined ? Number(percent) <= 100 : (readLength(value) ?? 0) <= widthPt * 1.05;
    };
    return isDot(length) && (odfAttr(dash, 'draw:dots2') === undefined || isDot(second));
}

// The name LibreOffice gives the head of an open arrow and a round one, in the files it makes from PowerPoint's. Any
// other is filled and pointed, whatever language names it.
const HEAD_BY_NAME: [RegExp, Arrowhead][] = [
    [/open|line/i, 'arrow'],
    [/oval|circle|diamond/i, 'circle'],
];

export function readArrowhead(chain: Lookup, styles: Resources, end: 'start' | 'end'): Arrowhead {
    const name = graphic(chain, `draw:marker-${end}`);
    if (!name || !styles.drawing('draw:marker', name)) return 'none';
    return HEAD_BY_NAME.find(([pattern]) => pattern.test(name))?.[1] ?? 'triangle';
}

// The three heads and the two dashes a line of Eigen's has, as LibreOffice defines those of a PowerPoint file. A bar has
// no marker: it is a line of its own.
const MARKERS: Record<Exclude<Arrowhead, 'none' | 'bar'>, { name: string; size: number; path: string }> = {
    arrow: {
        name: 'msArrowOpenEnd_20_9',
        size: 550,
        path: 'M275 0l275 475-75 75-150-275v275h-100v-275l-150 275-75-75z',
    },
    triangle: { name: 'msArrowEnd_20_9', size: 500, path: 'M250 0l250 500h-500z' },
    circle: {
        name: 'msArrowOvalEnd_20_9',
        size: 500,
        path: 'M250 0l125 35 90 90 35 125-35 125-90 90-125 35-125-35-90-90-35-125 35-125 90-90z',
    },
};
const DASHES: Record<Exclude<StrokeStyle, 'solid'>, { name: string; length: string }> = {
    dashed: { name: 'Long_20_Dash_20__28_Rounded_29_', length: '301%' },
    dotted: { name: 'Long_20_Dot_20__28_Rounded_29_', length: '1%' },
};

// The definitions strokeAttributes names, for the common styles of the file.
export function strokeResourcesXml(): string {
    const markers = Object.values(MARKERS).map(
        ({ name, size, path }) =>
            `<draw:marker draw:name="${name}" draw:display-name="${name.replace('_20_', ' ')}" svg:viewBox="0 0 ${size} ${size}" svg:d="${path}"/>`,
    );
    const dashes = Object.values(DASHES).map(
        ({ name, length }) =>
            `<draw:stroke-dash draw:name="${name}" draw:style="round" draw:dots1="1" draw:dots1-length="${length}" draw:distance="399%"/>`,
    );
    return [...markers, ...dashes].join('');
}

// A head on a thin line stays as large as one on a line of 2 points, as PowerPoint and LibreOffice draw it.
const MIN_HEADED_WIDTH = 2;

// Eigen draws every stroke with round caps and joins.
export function strokeAttributes(
    stroke: OdfStroke | undefined,
    opacity = 1,
    ends: [Arrowhead, Arrowhead] = ['none', 'none'],
): string {
    const paint = stroke && stroke.widthPt > 0 && colorAndOpacity(stroke.color, opacity);
    if (!paint) return ' draw:stroke="none"';
    const { widthPt, style } = stroke;
    const heads = (['start', 'end'] as const).map((end, i) => {
        const head = ends[i];
        if (head === 'none' || head === 'bar') return '';
        const width = ((MARKERS[head].size / 100) * Math.max(MIN_HEADED_WIDTH, widthPt)).toFixed(3);
        return ` draw:marker-${end}="${MARKERS[head].name}" draw:marker-${end}-width="${width}pt" draw:marker-${end}-center="${head === 'circle'}"`;
    });
    return [
        style === 'solid' ? ' draw:stroke="solid"' : ` draw:stroke="dash" draw:stroke-dash="${DASHES[style].name}"`,
        ` svg:stroke-width="${pt(widthPt)}" svg:stroke-color="${paint.color}"`,
        paint.opacity < 1 ? ` svg:stroke-opacity="${percentOf(paint.opacity)}"` : '',
        ' draw:stroke-linejoin="round" svg:stroke-linecap="round"',
        ...heads,
    ].join('');
}
