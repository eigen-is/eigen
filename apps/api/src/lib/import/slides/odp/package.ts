// An odp as the deck reader opens it: its pages in order, the master each one shows, the size of its slides and the
// words a footer or a date draws, with a resolver for the styles of each part. The deck and shape readers work through
// it, and through the state one read carries from slide to slide.

import { ODP_MIME } from '@workspace/lib/constants/mime';
import type { NewVectorElement } from '@workspace/lib/vector';
import { MAX_SLIDE_WIDTH } from '@workspace/lib/vector';
import type { Budget } from '../../../core/budget';
import { ApiError } from '../../../core/errors';
import type { XmlElement } from '../../../core/xml';
import { xmlTrimmedText } from '../../../core/xml';
import type { XmlPackage } from '../../../core/xml-package';
import { optional } from '../../../core/xml-package';
import type { CountedWarningCode } from '../../../document/transform/protocol';
import type { OdfName } from '../../../odf/odf';
import { odfAttr, odfChild, odfChildren, odfName, readLength } from '../../../odf/odf';
import { openPackage, packagePath } from '../../../odf/package';
import type { OdfStyles } from '../../../odf/styles';
import { odfStyles } from '../../../odf/styles';
import type { MediaPart } from '../../media';
import { IMPORT_MESSAGES } from '../../messages';
import type { SlideFit } from '../deck';
import { MAX_SLIDES } from '../deck';
import type { DeckSize } from '../elements';

export type OdpPackage = Pick<XmlPackage, 'zip' | 'readMedia'> & {
    pages: XmlElement[];
    // The styles of the pages, and those of the masters, whose automatic ones live beside them in styles.xml.
    styles: OdfStyles;
    masterStyles: OdfStyles;
    // The style:master-page a page shows.
    masterOf(page: XmlElement): XmlElement | undefined;
    // Whether the shape's layer is one that isn't shown. PowerPoint keeps a hidden shape on one.
    onHiddenLayer(shape: XmlElement): boolean;
    // In points, as the first page's master states it.
    slide: { width: number; height: number };
    // The words of a presentation:footer-decl or a presentation:date-time-decl, by its name.
    declared(kind: OdfName, name: string | undefined): string | undefined;
    // Whether the object a draw:object links is a chart, which only the manifest says.
    isChart(href: string | undefined): boolean;
};

// What a master shows on a slide: an element read once, or a drawing whose text each slide fills in.
export type Decoration = { element: NewVectorElement } | { drawing: XmlElement };

// What a walk over one deck shares: its budgets, its pictures, its losses.
export type DeckWalk = Omit<SlideFit, 'page'> &
    DeckSize & {
        pkg: OdpPackage;
        // The deck's width in pt, whose half points a text size snaps to.
        slideWidth: number;
        // The read's work, as elementWork counts it for each element visited, and a unit for each character read.
        work: Budget;
        // Each master's in order, copied onto every slide that shows it.
        decorations: Map<XmlElement, Decoration[]>;
        // A picture part as the deck keeps it, with the size it has by itself, in points; none when its bytes don't read.
        picture(part: MediaPart): { name: string; natural: { width: number; height: number } | undefined } | undefined;
        // Counts what the import leaves out or draws simpler, once for the element of the file it is in, however many
        // slides show it.
        lost(code: CountedWarningCode, source: XmlElement): void;
    };

// LibreOffice's 4:3, 28 by 21 cm, where the file states none.
const DEFAULT_SLIDE = { width: 793.7, height: 595.3 };

// A slide's side is an inch at least, as in PowerPoint.
const MIN_SIDE_PT = 72;

const CHART_TYPE = 'application/vnd.oasis.opendocument.chart';

export function readOdpPackage(bytes: Uint8Array): OdpPackage {
    const messages = IMPORT_MESSAGES.odp;
    const pkg = openPackage(bytes, ODP_MIME, messages);
    const content = pkg.part('content.xml');
    const body = content && odfChild(content, 'office:body');
    const presentation = body && odfChild(body, 'office:presentation');
    if (!presentation) throw new ApiError(400, messages.invalid);
    const pages = odfChildren(presentation, 'draw:page');
    if (pages.length > MAX_SLIDES) throw new ApiError(413, messages.tooLarge);

    const common = optional(() => pkg.part('styles.xml'));
    const masterList = common && odfChild(common, 'office:master-styles');
    const masters = byName(masterList ? odfChildren(masterList, 'style:master-page') : [], 'style:name');
    const masterOf = (page: XmlElement) => masters.get(odfAttr(page, 'draw:master-page-name') ?? '');
    const hidden = new Set(
        (masterList ? odfChildren(masterList, 'draw:layer-set') : [])
            .flatMap((layers) => odfChildren(layers, 'draw:layer'))
            .filter(isUndisplayed)
            .map((layer) => odfAttr(layer, 'draw:name')),
    );
    // LibreOffice shows this one whatever the file says, as an old one of its own marked it hidden by mistake.
    hidden.delete('DrawnInSlideshow');
    const declarations = new Map(
        [
            ...odfChildren(presentation, 'presentation:footer-decl'),
            ...odfChildren(presentation, 'presentation:date-time-decl'),
        ].map((element) => [`${odfName(element)} ${odfAttr(element, 'presentation:name')}`, xmlTrimmedText(element)]),
    );
    const manifest = optional(() => pkg.part('META-INF/manifest.xml'));
    const files = byName(manifest ? odfChildren(manifest, 'manifest:file-entry') : [], 'manifest:full-path');
    return {
        zip: pkg.zip,
        readMedia: pkg.readMedia,
        pages,
        styles: odfStyles(content, common),
        masterStyles: common ? odfStyles(common, common) : odfStyles(content, undefined),
        masterOf,
        onHiddenLayer: (shape) => hidden.has(odfAttr(shape, 'draw:layer') ?? 'layout'),
        slide: slideSize(common, pages[0] && masterOf(pages[0])),
        declared: (kind, name) => declarations.get(`${kind} ${name}`),
        isChart: (href) => {
            const entry = files.get(`${packagePath(href)?.replace(/\/$/, '')}/`);
            return entry !== undefined && odfAttr(entry, 'manifest:media-type') === CHART_TYPE;
        },
    };
}

function byName(elements: XmlElement[], attribute: OdfName): Map<string, XmlElement> {
    return new Map(elements.map((element) => [odfAttr(element, attribute) ?? '', element]));
}

function slideSize(common: XmlElement | undefined, master: XmlElement | undefined): { width: number; height: number } {
    const automatic = common && odfChild(common, 'office:automatic-styles');
    const name = master && odfAttr(master, 'style:page-layout-name');
    const layout =
        automatic &&
        odfChildren(automatic, 'style:page-layout').find((layout) => odfAttr(layout, 'style:name') === name);
    const properties = layout && odfChild(layout, 'style:page-layout-properties');
    const width = readLength(properties && odfAttr(properties, 'fo:page-width')) ?? 0;
    const height = readLength(properties && odfAttr(properties, 'fo:page-height')) ?? 0;
    if (width <= 0 || height <= 0) return DEFAULT_SLIDE;
    const held = (side: number) => Math.min(MAX_SLIDE_WIDTH, Math.max(MIN_SIDE_PT, side));
    return { width: held(width), height: held(height) };
}

// LibreOffice says of a shape what the standard says of a layer.
export function isUndisplayed(drawn: XmlElement): boolean {
    const display = odfAttr(drawn, 'draw:display') ?? odfAttr(drawn, 'drawooo:display');
    return display === 'none' || display === 'printer';
}
