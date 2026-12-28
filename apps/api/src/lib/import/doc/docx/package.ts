// The docx reader's frame: the package as it is read, which is the document part and the parts it names, such as the
// styles and the final section's headers and footers, and the state one read carries. It also holds the caps a crafted
// file is held to.

import type { JSONContent } from '@tiptap/core';
import type { BandRoot, NormalStyle, PageSetup } from '@workspace/lib/docs/eigendoc';
import { BAND_ROOTS, bandEdge, FIRST_PAGE_BAND } from '@workspace/lib/docs/eigendoc';
import type { Budget } from '../../../core/budget';
import { budget, CHARS_PER_UNIT } from '../../../core/budget';
import { ApiError } from '../../../core/errors';
import type { XmlElement } from '../../../core/xml';
import { xmlAttr, xmlElements } from '../../../core/xml';
import { optional } from '../../../core/xml-package';
import type { ZipReader } from '../../../core/zip';
import type { Lost } from '../../../document/transform/protocol';
import type { DrawingTheme } from '../../../ooxml/drawingml';
import { R_NS, W_NS } from '../../../ooxml/ooxml';
import type { OoxmlPackage, Part } from '../../../ooxml/opc';
import { openPackage, relOfType } from '../../../ooxml/opc';
import { WEB_VIEW } from '../../../ooxml/wordml';
import type { MediaFiles } from '../../media';
import { IMPORT_MESSAGES } from '../../messages';
import { MAX_DOC_WEIGHT } from '../blocks';
import type { DocxChart } from './drawings';
import type { FontTable, Theme } from './fonts';
import { descendants, onOff, w, wChild } from './lookup';
import type { Numbering } from './numbering';
import type { Field, OpenToc } from './runs';
import type { DocxRunProps, Styles } from './styles';

// A piece past a run's first is a node no tag counts, about 600 bytes held before the output is weighed; the corpus's
// most is 1,055.
export const MAX_DOCX_PIECES = 75_000;

// readChart builds every point a cache declares before the spec's cap refuses them, a few tags each up to 68,000 slots,
// so a file of many small chart parts is bounded by their cost (chartCost) together. The corpus's most is 1,740.
export const MAX_DOCX_CHART_WORK = 1_000_000;

export type DocxPackage = {
    zip: ZipReader;
    document: Part;
    styles?: XmlElement;
    numbering?: XmlElement;
    theme?: XmlElement;
    fontTable?: XmlElement;
    footnotes?: Part;
    endnotes?: Part;
    // The final section's headers and footers, a first-page one only with w:titlePg, which makes page 1 different.
    bands: Partial<Record<BandRoot, Part>>;
    titlePg: boolean;
    // Word opens the file in Web Layout, as a page-less doc's docx does, so it imports page-less.
    webView: boolean;
    contentTypeOf: OoxmlPackage['contentTypeOf'];
    // A part a drawing names, read when met; a damaged one is no part.
    part(path: string): XmlElement | undefined;
    readMedia: OoxmlPackage['readMedia'];
    // A piece a run's text splits into past its first is a node no XML tag counts, so it has a cap of its own, as has
    // each node of a note's copy past its first.
    pieces: Budget;
    // An equation's MathML is charged as it is written: a space in m:t writes 26 characters, so a few KB zipped would
    // build hundreds of MB before the output is weighed.
    mathml: Budget;
    // A chart's read cost (chartCost), spent only when the allowance left covers it: one it can't is left out. Its spec
    // string still weighs in the output budget, so enough charts can refuse the document.
    charts: Budget;
};

export type Reader = {
    pkg: DocxPackage;
    theme: Theme;
    fontTable: FontTable;
    styles: Styles;
    numbering: Numbering;
    // Named per import, so a replace's pictures land beside the ones a restored version names.
    files: MediaFiles;
    // Each note by type and id, its part beside it, and each as read at its depth: a note is read once per depth
    // however often it is referenced. The notes being read, outermost first.
    noteElements: Map<string, { part: Part; note: XmlElement }>;
    notes: Map<string, { content: JSONContent[]; weight: number }>;
    openNotes: string[];
    fields: Field[];
    // The table of contents whose result the walk is in, and each one the body holds, in document order.
    openToc: OpenToc | undefined;
    tocs: OpenToc[];
    // The parts of a SmartArt's or a band's chart read: each is read once.
    graphicParts: Set<string>;
    // The theme's colors a chart's series take, and each chart part as read.
    colors: DrawingTheme;
    charts: Map<XmlElement, DocxChart>;
    // The body's size in half-points, its complex script's, and its color, which no run needs a mark for.
    bodySize: number;
    bodySizeCs: number;
    baseColor: string | undefined;
    // The docx's Normal as the doc stores it, which a run in its font and a paragraph in its format need no mark for.
    normal: NormalStyle;
    // The doc holds one page, the body's final section's; its text column places anchors and caps widths.
    page: PageSetup;
    columnTwips: number;
    columnPx: number;
    // What the doc can't hold, by kind: SmartArt, whose graphic the schema can't hold, a chart that came in as words, an
    // earlier section whose page differs from the doc's, a picture a band anchored, which it holds as a block figure,
    // and what a band drops (a picture behind the text or a VML one, a letterhead or a watermark, a note reference).
    lost: Lost;
    publicOrigin: string | undefined;
};

// Per part: its relationships, the story it tells (only the body's breaks page, and only the body's pictures float), the
// tables around it, the table style, the cell's width in px, whether the text sits on a fill the schema drops, the
// cell fill drawn behind it, whether it is a shape's text, and whether a text box's.
export type Scope = {
    part: Part;
    story: 'body' | 'note' | 'band';
    tables: number;
    tableRun?: DocxRunProps;
    room?: number;
    onFill?: boolean;
    fill?: string;
    inShape?: boolean;
    // Inside a text box, whose paragraphs own no spacing and whose pictures draw in line.
    box?: boolean;
};

// Counts in `lost` the bands the file names that no doc holds: an even page's, which Word draws only with
// evenAndOddHeaders, and one in a part that is missing or damaged.
export function readDocxPackage(bytes: Uint8Array, lost: Lost): DocxPackage {
    const pkg = openPackage(bytes, IMPORT_MESSAGES.docx);
    const { tooLarge } = IMPORT_MESSAGES.docx;
    const documentPath = relOfType(pkg.relationships(''), 'officeDocument') ?? 'word/document.xml';
    const documentRels = pkg.relationships(documentPath);
    // By relationship, else where Word puts the part.
    const located = (type: string) => relOfType(documentRels, type) ?? `word/${type}.xml`;
    const document = pkg.part(documentPath);
    if (!document) throw new ApiError(400, IMPORT_MESSAGES.docx.invalid);
    const xml = (type: string) => optional(() => pkg.part(located(type)));
    const part = (type: string) =>
        optional((): Part | undefined => {
            const path = located(type);
            const root = pkg.part(path);
            return root && { path, root, rels: pkg.relationships(path) };
        });
    // Word takes a reference a section leaves out from the section before it, so the last one of each type is the final
    // section's. A first-page band shows only where the final section has w:titlePg, an even one only with the setting.
    const references = new Map<string, string>();
    for (const section of descendants(document, W_NS, 'sectPr'))
        for (const reference of xmlElements(section)) {
            const id = xmlAttr(reference, R_NS, 'id');
            const kind = BAND_REFERENCES.get(reference.local);
            if (reference.ns === W_NS && kind && id) references.set(`${kind}:${w(reference, 'type') ?? 'default'}`, id);
        }
    const titlePg = onOff(wChild(wChild(wChild(document, 'body'), 'sectPr'), 'titlePg')) === true;
    const bands: Partial<Record<BandRoot, Part>> = {};
    for (const root of BAND_ROOTS) {
        const edge = bandEdge(root);
        const first = root === FIRST_PAGE_BAND[edge];
        const id = references.get(`${edge}:${first ? 'first' : 'default'}`);
        const rel = id ? documentRels.get(id) : undefined;
        if (!rel || rel.external || !rel.type.endsWith(`/${edge}`) || (first && !titlePg)) continue;
        const band = optional((): Part | undefined => {
            const tree = pkg.part(rel.target);
            return tree && { path: rel.target, root: tree, rels: pkg.relationships(rel.target) };
        });
        if (band) bands[root] = band;
        else lost('band-content-dropped');
    }
    const settings = xml('settings');
    const even = ['header:even', 'footer:even'].filter((key) => references.has(key));
    if (even.length > 0 && onOff(wChild(settings, 'evenAndOddHeaders')) === true)
        for (const _ of even) lost('even-bands-dropped');
    return {
        zip: pkg.zip,
        document: { path: documentPath, root: document, rels: documentRels },
        styles: xml('styles'),
        numbering: xml('numbering'),
        theme: xml('theme'),
        fontTable: xml('fontTable'),
        footnotes: part('footnotes'),
        endnotes: part('endnotes'),
        bands,
        titlePg,
        webView: w(wChild(settings, 'view'), 'val') === WEB_VIEW,
        contentTypeOf: pkg.contentTypeOf,
        part: (path) => optional(() => pkg.part(path)),
        readMedia: pkg.readMedia,
        pieces: budget(MAX_DOCX_PIECES, tooLarge),
        mathml: budget(MAX_DOC_WEIGHT * CHARS_PER_UNIT, tooLarge),
        charts: budget(MAX_DOCX_CHART_WORK, tooLarge),
    };
}

const BAND_REFERENCES = new Map([
    ['headerReference', 'header'],
    ['footerReference', 'footer'],
]);
