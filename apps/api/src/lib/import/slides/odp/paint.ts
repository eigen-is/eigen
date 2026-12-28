// How an odp's shapes and slides paint: the fill, the line and the background of a style as the canvas stores them. The
// canvas has no gradient but a linear one, no hatch of LibreOffice's lines and no picture in a shape, so each of those
// is the nearest it has or nothing, and counted.

import { mixOklab } from '@workspace/lib/background';
import type { BackgroundFill, FillPaint } from '@workspace/lib/types/background';
import type { Stroke } from '@workspace/lib/vector';
import { DEG_TO_RAD, normalizeAngle, serializeFill } from '@workspace/lib/vector';
import type { XmlElement } from '../../../core/xml';
import type { CountedWarningCode, Lost } from '../../../document/transform/protocol';
import type { ReadFill } from '../../../odf/drawing';
import { readFill, readStroke } from '../../../odf/drawing';
import type { OdfName } from '../../../odf/odf';
import { odfAttr, readLength, readShare } from '../../../odf/odf';
import type { OdfStyles, StyleChain } from '../../../odf/styles';
import { HAIRLINE_PX, NO_FILL, NO_STROKE } from '../elements';
import type { DeckWalk } from './package';

const SIMPLER: ReadonlyMap<string, CountedWarningCode> = new Map([
    ['gradient', 'fills-simplified'],
    ['hatch', 'fills-simplified'],
    ['bitmap', 'images-dropped'],
]);

// LibreOffice's fill for a shape whose styles state none.
const DEFAULT_FILL = '#729fcf';

// What a shape in this box fills with, or undefined for nothing.
export function shapePaint(chain: StyleChain, styles: OdfStyles, box: Size, lost: Lost): FillPaint | undefined {
    const fill = readFill((...names) => chain.property('style:graphic-properties', ...names), styles);
    return paintOf({ ...fill, kind: fill.kind ?? 'solid', color: fill.color ?? DEFAULT_FILL }, lost, box);
}

type Size = { width: number; height: number };

// A gradient lies along the units of its element's box on the canvas, and at its own angle on a slide, which the
// default box gives.
function paintOf(
    { kind, color, gradient }: ReadFill,
    lost: Lost,
    { width, height }: Size = { width: 1, height: 1 },
): FillPaint | undefined {
    if (kind === undefined || kind === 'none') return undefined;
    const simpler = gradient?.shape === 'linear' ? undefined : SIMPLER.get(kind);
    if (simpler) lost(simpler);
    if (kind === 'bitmap' || color === undefined) return undefined;
    if (!gradient) return { type: 'solid', color };
    const along = gradient.angle * DEG_TO_RAD;
    const angle = Math.atan2(width * Math.sin(along), height * Math.cos(along)) / DEG_TO_RAD;
    const { from, to } = gradient;
    return { type: 'gradient', from, to, angle: normalizeAngle(Math.round(angle * 1000) / 1000) };
}

export function fillOf(paint: FillPaint | undefined): string {
    return paint ? serializeFill({ ...paint, style: 'solid' }) : NO_FILL;
}

// The color a text without one of its own is read against: a gradient's is the one halfway.
export function groundOf(paint: BackgroundFill | null | undefined): string | undefined {
    if (paint?.type === 'gradient') return mixOklab(paint.from, paint.to, 0.5);
    return paint?.type === 'solid' ? paint.color : undefined;
}

// `fallback` is what the drawing has where no style says: a shape has a line, a frame none.
export function strokeOf(
    chain: StyleChain,
    styles: OdfStyles,
    { scale }: Pick<DeckWalk, 'scale'>,
    fallback: 'solid' | 'none',
): Stroke {
    const stroke = readStroke(chain, styles, fallback);
    if (!stroke) return NO_STROKE;
    return {
        strokeColor: stroke.color,
        strokeWidth: stroke.widthPt > 0 ? stroke.widthPt * scale : HAIRLINE_PX,
        strokeStyle: stroke.style,
    };
}

// The page's own fill, else its master's, which an older LibreOffice keeps in a style named after the master.
export function backgroundOf(page: XmlElement, deck: DeckWalk): BackgroundFill | null {
    const { pkg, lost } = deck;
    const master = pkg.masterOf(page);
    const look = pageLook(pkg.styles, page);
    const own = readFill(look, pkg.styles);
    if (own.kind !== undefined && own.kind !== 'none') return backgroundIn(own, look, deck, (code) => lost(code, page));
    if (!master || look('presentation:background-visible') === 'false') return null;
    const named = pkg.masterStyles.chain('presentation', `${odfAttr(master, 'style:name')}-background`);
    const looks: PageLook[] = [
        pageLook(pkg.masterStyles, master),
        (...names) => named.property('style:graphic-properties', ...names),
    ];
    for (const look of looks) {
        const fill = readFill(look, pkg.masterStyles);
        if (fill.kind !== undefined) return backgroundIn(fill, look, deck, (code) => lost(code, master));
    }
    return null;
}

function backgroundIn(fill: ReadFill, look: PageLook, deck: DeckWalk, lost: Lost): BackgroundFill | null {
    const picture = fill.picture && deck.picture([fill.picture]);
    if (!picture) return paintOf(fill, lost) ?? null;
    const { width, height } = deck.pkg.slide;
    const covers = (name: OdfName, side: number) => {
        const stated = look(name);
        return (readShare(stated) ?? (readLength(stated) ?? 0) / side) > WHOLE;
    };
    const sides = [covers('draw:fill-image-width', width), covers('draw:fill-image-height', height)];
    const repeat = look('style:repeat') ?? 'repeat';
    // Tiles, or one picture smaller than the slide.
    if (repeat === 'repeat' ? sides.includes(false) : repeat === 'no-repeat' && !sides.includes(true))
        lost('fills-simplified');
    const fit = repeat === 'no-repeat' && sides.includes(false) ? 'contain' : 'cover';
    return { type: 'image', mediaName: picture.name, fit };
}

// The share of a slide's side that is all of it, but for rounding.
const WHOLE = 0.999;

type PageLook = (...names: OdfName[]) => string | undefined;

// What the drawing-page style of a page or a master states.
export function pageLook(styles: OdfStyles, page: XmlElement): PageLook {
    const chain = styles.chain('drawing-page', odfAttr(page, 'draw:style-name'));
    return (...names) => chain.property('style:drawing-page-properties', ...names);
}
