// A presentation file's import in the transform process: the slides its format's reader makes, encoded as one Yjs update
// of frames and elements, so the reader and the encoding both stay off the event loop. The main thread inserts the
// slides or replaces the deck's with them, and writes the pictures through Drive.

import type { ImportFormat } from '@workspace/lib/types/drive-convert';
import {
    generateNKeysBetween,
    newFrameId,
    serializeBackgroundFill,
    writeElementInDoc,
    writeFrameInDoc,
} from '@workspace/lib/vector';
import * as Y from 'yjs';
import type { SlidesImportJob, SlidesImportTransformResult, TransformWarning } from '../../document/transform/protocol';
import { toTransferableBuffer, toTransferableMedia } from '../../document/transform/protocol';
import { importError } from '../messages';
import type { ReadDeck, ReadOptions } from './deck';
import { IMPORTED_STYLE } from './elements';
import { readOdp } from './odp/from-odp';
import { readPptx } from './pptx/from-pptx';

const READERS: Record<ImportFormat<'eigenslides'>, (bytes: Uint8Array, options: ReadOptions) => ReadDeck> = {
    pptx: readPptx,
    odp: readOdp,
};

export function importToSlidesUpdate(
    data: ArrayBuffer,
    job: Pick<SlidesImportJob, 'sourceFormat' | 'deck' | 'maxMediaBytes'>,
): SlidesImportTransformResult & { warnings: TransformWarning[] } {
    const { slides, media, warnings, page } = READERS[job.sourceFormat](Buffer.from(data), job);
    let update: Uint8Array;
    try {
        const doc = new Y.Doc();
        doc.transact(() => {
            // A Convert's or a replace's deck takes the page. On an inserting Import… it is the open deck's own, and the
            // insert leaves that deck's meta alone.
            const meta = doc.getMap('meta');
            meta.set('slideWidth', page.slideWidth);
            meta.set('slideHeight', page.slideHeight);
            const frameKeys = generateNKeysBetween(null, null, slides.length);
            const elementKeys = generateNKeysBetween(
                null,
                null,
                slides.reduce((sum, slide) => sum + slide.elements.length, 0),
            );
            let next = 0;
            for (const [i, slide] of slides.entries()) {
                const frameId = newFrameId();
                writeFrameInDoc(doc, {
                    id: frameId,
                    index: frameKeys[i],
                    name: slide.name,
                    notes: slide.notes,
                    ...(slide.background && { background: serializeBackgroundFill(slide.background) }),
                });
                for (const element of slide.elements)
                    writeElementInDoc(doc, { ...element, frameId }, elementKeys[next++], IMPORTED_STYLE);
            }
        });
        update = Y.encodeStateAsUpdate(doc);
        doc.destroy();
    } catch (error) {
        throw importError(error, job.sourceFormat);
    }
    return {
        update: toTransferableBuffer(update),
        images: toTransferableMedia(media),
        warnings,
    };
}
