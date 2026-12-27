// Reads a docx file into an Eigen doc, straight from the WordprocessingML with no HTML between, with its bands, page,
// Normal style, pictures and the warnings for what it left out. It runs in the transform process, which a docx import
// or convert hands the file to.

import type { JSONContent } from '@tiptap/core';
import type { Node } from '@tiptap/pm/model';
import type { BandRoot, NormalStyle, PageSetup } from '@workspace/lib/docs/eigendoc';
import { BAND_EXCLUDED_NODES, BAND_ROOTS, bandHasContent, readOutline } from '@workspace/lib/docs/eigendoc';
import { MAX_DECOMPRESSED_BYTES } from '../../../core/zip';
import { readStoredEquation } from '../../../document/equation';
import type { TransformWarning } from '../../../document/transform/protocol';
import { lossCounter } from '../../../document/transform/protocol';
import type { ImportedMedia } from '../../media';
import { importMedia } from '../../media';
import { IMPORT_MESSAGES, importError } from '../../messages';
import { asParagraphs, checkedDoc, shownMedia, weighBlocks } from '../blocks';
import { readDocxPackage } from './package';
import { createReader, readBand, readDocument } from './paragraphs';

// Links into this instance come back root-relative through the public origin.
export type DocxOptions = { publicOrigin: string | undefined; maxMediaBytes: number };

export function readDocx(
    buffer: Buffer,
    options: DocxOptions,
): {
    doc: Node;
    bands: Partial<Record<BandRoot, Node>>;
    page: PageSetup;
    style: NormalStyle;
    media: ImportedMedia[];
    warnings: TransformWarning[];
} {
    try {
        const losses = lossCounter();
        const pkg = readDocxPackage(buffer, losses.lost);
        const files = importMedia('docx', pkg.readMedia, options.maxMediaBytes);
        const reader = createReader(pkg, files, losses.lost, options.publicOrigin);
        const content = readDocument(reader);
        // A band's schema holds none of BAND_EXCLUDED_NODES: each keeps its text.
        const withoutExcluded = (node: JSONContent): JSONContent[] => {
            if (!BAND_EXCLUDED_NODES.has(node.type ?? '')) {
                return [node.content ? { ...node, content: node.content.flatMap(withoutExcluded) } : node];
            }
            losses.lost('blocks-flattened');
            return asParagraphs(node);
        };
        // A part several references name is read once, and each copy weighed.
        const read = new Map<string, JSONContent[]>();
        const bandContent = BAND_ROOTS.flatMap((root): [BandRoot, JSONContent[]][] => {
            const part = pkg.bands[root];
            if (!part) return [];
            const blocks = read.get(part.path) ?? readBand(reader, part).flatMap(withoutExcluded);
            read.set(part.path, blocks);
            return [[root, blocks]];
        });
        weighBlocks([...content, ...bandContent.flatMap(([, blocks]) => blocks)], IMPORT_MESSAGES.docx.tooLarge);
        const doc = checkedDoc(content, losses.lost);
        // Each table of contents lists the doc's headings now, which differ from the entries Word saved when the file
        // lists other styles (\t), outline levels set by hand (\u), or headings renamed since Word last updated it.
        // A numbered heading's number is set off by a tab in Word's entry and by a space in the heading's text.
        const words = (texts: string[]) => texts.map((text) => text.replace(/\s+/g, ' ').trim()).join('\n');
        const outline = readOutline(doc);
        for (const toc of reader.tocs) {
            const derived = outline.filter(({ level }) => level <= toc.levels).map(({ text }) => text);
            if (words(derived) !== words(toc.saved)) losses.lost('toc-entries-changed');
        }
        const bands: Partial<Record<BandRoot, Node>> = {};
        for (const [root, blocks] of bandContent) {
            const band = checkedDoc(blocks, losses.lost);
            if (bandHasContent(band, readStoredEquation)) bands[root] = band;
        }
        const media = shownMedia([doc, ...Object.values(bands)], files.media, losses.lost);
        return { doc, bands, page: reader.page, style: reader.normal, media, warnings: losses.warnings() };
    } catch (error) {
        throw importError(error, 'docx');
    }
}

// The doc as JSON, for the audit and the tests, its pictures bounded by the zip cap alone; the import encodes the doc
// itself, with no copy between.
export function docxToPmJson(
    buffer: Buffer,
    { publicOrigin }: { publicOrigin?: string } = {},
): {
    json: JSONContent;
    bands: Partial<Record<BandRoot, JSONContent>>;
    page: PageSetup;
    style: NormalStyle;
    media: ImportedMedia[];
    warnings: TransformWarning[];
} {
    const { doc, bands, page, style, media, warnings } = readDocx(buffer, {
        publicOrigin,
        maxMediaBytes: MAX_DECOMPRESSED_BYTES,
    });
    const json = Object.fromEntries(Object.entries(bands).map(([root, band]) => [root, band.toJSON()]));
    return { json: doc.toJSON(), bands: json, page, style, media, warnings };
}
