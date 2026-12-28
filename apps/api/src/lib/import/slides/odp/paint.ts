// How an odp's shapes and slides paint: the fill, the line and the background of a style as the canvas stores them. The
// canvas has no gradient of LibreOffice's kinds here yet, no hatch of its lines and no picture in a shape, so each of
// those is the nearest plain color or nothing, and counted.

import type { BackgroundFill } from '@workspace/lib/types/background';
import { serializeFill } from '@workspace/lib/vector';
import type { XmlElement } from '../../../core/xml';
import type { CountedWarningCode, Lost } from '../../../document/transform/protocol';
import type { ReadFill } from '../../../odf/drawing';
import { readFill, readStroke } from '../../../odf/drawing';
import type { OdfName } from '../../../odf/odf';
import { odfAttr } from '../../../odf/odf';
import type { OdfStyles, StyleChain } from '../../../odf/styles';
import type { Stroke } from '../elements';
import { HAIRLINE_PX, NO_FILL, NO_STROKE } from '../elements';
import type { DeckWalk } from './package';

const SIMPLER: ReadonlyMap<string, CountedWarningCode> = new Map([
    ['gradient', 'fills-simplified'],
    ['hatch', 'fills-simplified'],
    ['bitmap', 'images-dropped'],
]);

// LibreOffice's fill for a shape whose styles state none.
const DEFAULT_FILL = '#729fcf';

// The color a shape fills with, or undefined for none.
export function fillColor(chain: StyleChain, styles: OdfStyles, lost: Lost): string | undefined {
    const fill = readFill((...names) => chain.property('style:graphic-properties', ...names), styles);
    return paintedColor({ kind: fill.kind ?? 'solid', color: fill.color ?? DEFAULT_FILL }, lost);
}

function paintedColor({ kind, color }: ReadFill, lost: Lost): string | undefined {
    if (kind === undefined || kind === 'none') return undefined;
    const simpler = SIMPLER.get(kind);
    if (simpler) lost(simpler);
    return kind === 'bitmap' ? undefined : color;
}

export function fillOf(color: string | undefined): string {
    return color === undefined ? NO_FILL : serializeFill({ type: 'solid', color, style: 'solid' });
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
export function backgroundOf(page: XmlElement, { pkg, lost }: DeckWalk): BackgroundFill | null {
    const master = pkg.masterOf(page);
    const look = pageLook(pkg.styles, page);
    const own = readFill(look, pkg.styles);
    if (own.kind !== undefined && own.kind !== 'none') return solidBackground(own, (code) => lost(code, page));
    if (!master || look('presentation:background-visible') === 'false') return null;
    const named = pkg.masterStyles.chain('presentation', `${odfAttr(master, 'style:name')}-background`);
    const [fill = own] = [
        readFill(pageLook(pkg.masterStyles, master), pkg.masterStyles),
        readFill((...names) => named.property('style:graphic-properties', ...names), pkg.masterStyles),
    ].filter(({ kind }) => kind !== undefined);
    return solidBackground(fill, (code) => lost(code, master));
}

function solidBackground(fill: ReadFill, lost: Lost): BackgroundFill | null {
    const color = paintedColor(fill, lost);
    return color === undefined ? null : { type: 'solid', color };
}

// What the drawing-page style of a page or a master states.
export function pageLook(styles: OdfStyles, page: XmlElement): (...names: OdfName[]) => string | undefined {
    const chain = styles.chain('drawing-page', odfAttr(page, 'draw:style-name'));
    return (...names) => chain.property('style:drawing-page-properties', ...names);
}
