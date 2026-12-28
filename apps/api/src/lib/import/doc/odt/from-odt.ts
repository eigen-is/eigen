// Reads an odt file into an Eigen doc, straight from the OpenDocument XML, with its page, its headers and footers, its
// pictures, its charts and the warnings for what it left out. It runs in the transform process, which an odt import or
// convert hands the file to.

import type { JSONContent } from '@tiptap/core';
import { ODT_MIME } from '@workspace/lib/constants/mime';
import type { BandRoot } from '@workspace/lib/docs/eigendoc';
import { BAND_ROOTS, pageColumnWidth, pagePx } from '@workspace/lib/docs/eigendoc';
import { budget } from '../../../core/budget';
import { ApiError } from '../../../core/errors';
import type { XmlElement } from '../../../core/xml';
import { optional } from '../../../core/xml-package';
import { lossCounter } from '../../../document/transform/protocol';
import { odfChild, odfElements } from '../../../odf/odf';
import { openPackage } from '../../../odf/package';
import { odfStyles } from '../../../odf/styles';
import { IMAGE_TYPES, importMedia } from '../../media';
import { IMPORT_MESSAGES, importError } from '../../messages';
import { odfPictures } from '../../odf-media';
import { LAST_MARK } from '../../upright-jpeg';
import type { ReadDoc, ReadOptions } from '../blocks';
import { bandBlocks, checkedBands, checkedDoc, MAX_DOC_WEIGHT, shownMedia, weighBlocks } from '../blocks';
import { placeAnchors } from '../figures';
import { LIST_LEVELS, listCounts } from './numbering';
import { isPageless, readPage } from './package';
import type { Reader } from './paragraphs';
import { readFlow } from './paragraphs';
import { readNormal } from './styles';

// The largest of 1,326 real files takes two fifths of it.
const MAX_ODT_WORK = 40_000_000;

export function readOdt(buffer: Buffer, options: ReadOptions): ReadDoc {
    try {
        const messages = IMPORT_MESSAGES.odt;
        const pkg = openPackage(buffer, ODT_MIME, messages, MAX_ODT_WORK);
        const content = pkg.part('content.xml');
        const body = content && odfChild(content, 'office:body');
        const text = body && odfChild(body, 'office:text');
        if (!text) throw new ApiError(400, messages.invalid);
        const losses = lossCounter();
        const files = importMedia('odt', pkg.readMedia, options.maxMediaBytes, LAST_MARK.halfTurn);
        const stylesPart = optional(() => pkg.part('styles.xml'));
        const settingsPart = optional(() => pkg.part('settings.xml'));
        const styles = odfStyles(content, stylesPart);
        const normal = readNormal(styles, text);
        const { page: sheet, bands: bandElements } = readPage(text, styles, stylesPart, losses.lost);
        const page = { ...sheet, pageless: isPageless(settingsPart) };
        const reader: Reader = {
            pkg,
            styles,
            normal,
            picture: odfPictures(pkg.zip, files, IMAGE_TYPES),
            counts: listCounts(),
            outline: listCounts()(undefined),
            page,
            columnPx: Math.floor(pageColumnWidth(pagePx(page))),
            repeats: budget(MAX_DOC_WEIGHT, messages.tooLarge),
            publicOrigin: options.publicOrigin,
            lost: losses.lost,
        };
        const flow = { tables: 0, flows: 0, room: undefined };
        const read = readFlow(reader, odfElements(text), { ...flow, story: 'body' });
        const blocks = placeAnchors(read, normal.style, LIST_LEVELS);
        // The styles of a header stand beside it in styles.xml, and its lists count on their own.
        const bandStyles = stylesPart && odfStyles(stylesPart, stylesPart);
        // One that both the first page and the others show is read once, and each copy weighed.
        const shared = new Map<XmlElement, JSONContent[]>();
        const bandContent = BAND_ROOTS.flatMap((root): [BandRoot, JSONContent[]][] => {
            const element = bandElements[root];
            if (!element || !bandStyles) return [];
            const known = shared.get(element);
            if (known) return [[root, known]];
            const own: Reader = {
                ...reader,
                styles: bandStyles,
                counts: listCounts(),
                outline: listCounts()(undefined),
            };
            const band = readFlow(own, odfElements(element), { ...flow, story: 'band' });
            const kept = bandBlocks(band, losses.lost);
            shared.set(element, kept);
            return [[root, kept]];
        });
        weighBlocks([...blocks, ...bandContent.flatMap(([, band]) => band)], messages.tooLarge);
        const doc = checkedDoc(blocks, losses.lost);
        const bands = checkedBands(bandContent, losses.lost);
        return {
            doc,
            bands,
            page,
            style: normal.style,
            media: shownMedia([doc, ...Object.values(bands)], files.media, losses.lost),
            warnings: losses.warnings(),
        };
    } catch (error) {
        throw importError(error, 'odt');
    }
}
