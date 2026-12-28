// Reads a docx file into an Eigen doc, straight from the WordprocessingML with no HTML between, with its bands, page,
// Normal style, pictures and the warnings for what it left out. It runs in the transform process, which a docx import
// or convert hands the file to.

import type { JSONContent } from '@tiptap/core';
import type { BandRoot, NormalStyle, PageSetup } from '@workspace/lib/docs/eigendoc';
import { BAND_ROOTS } from '@workspace/lib/docs/eigendoc';
import { MAX_DECOMPRESSED_BYTES } from '../../../core/zip';
import type { TransformWarning } from '../../../document/transform/protocol';
import { lossCounter } from '../../../document/transform/protocol';
import type { ImportedMedia } from '../../media';
import { importMedia } from '../../media';
import { IMPORT_MESSAGES, importError } from '../../messages';
import { LAST_MARK } from '../../upright-jpeg';
import type { ReadDoc, ReadOptions } from '../blocks';
import { bandBlocks, checkedBands, checkedDoc, shownMedia, weighBlocks } from '../blocks';
import { countChangedEntries } from '../table-of-contents';
import { readDocxPackage } from './package';
import { createReader, readBand, readDocument } from './paragraphs';

export function readDocx(bytes: Uint8Array, options: ReadOptions): ReadDoc {
    try {
        const losses = lossCounter();
        const pkg = readDocxPackage(bytes, losses.lost);
        const files = importMedia('docx', pkg.readMedia, options.maxMediaBytes, LAST_MARK.halfTurn);
        const reader = createReader(pkg, files, losses.lost, options.publicOrigin);
        const content = readDocument(reader);
        // A part several references name is read once, and each copy weighed.
        const read = new Map<string, JSONContent[]>();
        const bandContent = BAND_ROOTS.flatMap((root): [BandRoot, JSONContent[]][] => {
            const part = pkg.bands[root];
            if (!part) return [];
            const blocks = read.get(part.path) ?? bandBlocks(readBand(reader, part), losses.lost);
            read.set(part.path, blocks);
            return [[root, blocks]];
        });
        weighBlocks([...content, ...bandContent.flatMap(([, blocks]) => blocks)], IMPORT_MESSAGES.docx.tooLarge);
        const doc = checkedDoc(content, losses.lost);
        countChangedEntries(doc, reader.tocs, losses.lost);
        const bands = checkedBands(bandContent, losses.lost);
        const media = shownMedia([doc, ...Object.values(bands)], files.media, losses.lost);
        return { doc, bands, page: reader.page, style: reader.normal, media, warnings: losses.warnings() };
    } catch (error) {
        throw importError(error, 'docx');
    }
}

// The doc as JSON, for the audit and the tests, its pictures bounded by the zip cap alone; the import encodes the doc
// itself, with no copy between.
export function docxToPmJson(
    bytes: Uint8Array,
    { publicOrigin }: { publicOrigin?: string } = {},
): {
    json: JSONContent;
    bands: Partial<Record<BandRoot, JSONContent>>;
    page: PageSetup;
    style: NormalStyle;
    media: ImportedMedia[];
    warnings: TransformWarning[];
} {
    const { doc, bands, page, style, media, warnings } = readDocx(bytes, {
        publicOrigin,
        maxMediaBytes: MAX_DECOMPRESSED_BYTES,
    });
    const json = Object.fromEntries(Object.entries(bands).map(([root, band]) => [root, band.toJSON()]));
    return { json: doc.toJSON(), bands: json, page, style, media, warnings };
}
