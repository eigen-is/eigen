// A spreadsheet's export inside the transform process: the HTML download, the document WeasyPrint prints, the xlsx and
// the ods. Each returns its bytes and the warnings that count what it left out.

import { engineBook } from '@workspace/sheet/engine';
import type * as Y from 'yjs';
import { ApiError } from '../../core/errors';
import { mediaNamesIn, toDataUriMap } from '../../document/media';
import { readBook, UNSETTLED_BOOK } from '../../document/sheets';
import type { ExportMediaLoader, SheetExportFormat, TransformWarning } from '../../document/transform/protocol';
import {
    htmlExportMode,
    lossCounter,
    toTransferableBuffer,
    toTransferableText,
} from '../../document/transform/protocol';
import { withSvgFallbacks } from '../export-image';

// The writers load lazily, so an HTML export never evaluates the xlsx writer. A workbook no book loads from exports
// nothing, and the formulas the read had no time for export the values they hold, with a warning. Images embed as
// data: URIs in the HTML, and go into an xlsx and an ods as the media prep made them, an SVG beside its PNG.
export async function renderEigensheetsExport(
    doc: Y.Doc,
    format: SheetExportFormat,
    title: string,
    loadMedia: ExportMediaLoader,
): Promise<{ data: ArrayBuffer; warnings: TransformWarning[] }> {
    const workbook = readBook(doc);
    if (typeof workbook === 'string') {
        throw new ApiError(409, `This workbook does not open (${workbook}) and cannot be exported`);
    }
    const warnings: TransformWarning[] = workbook.engine.settled() ? [] : [UNSETTLED_BOOK];
    const book = engineBook(workbook);
    const images = book.sheets().map((sheet) => [...sheet.records('image').values()]);
    const losses = lossCounter();

    switch (format) {
        case 'html':
        case 'pdf-html': {
            const { sheetsHtmlDocument } = await import('./render');
            const media = await loadMedia(mediaNamesIn(images));
            const html = sheetsHtmlDocument({
                title,
                book,
                mediaUrls: toDataUriMap(media),
                mode: htmlExportMode(format),
                lost: losses.lost,
            });
            return { data: toTransferableText(html), warnings: [...warnings, ...losses.warnings()] };
        }
        case 'xlsx': {
            const { writeXlsx } = await import('./xlsx/to-xlsx');
            const media = await withSvgFallbacks(await loadMedia(mediaNamesIn(images)));
            const xlsx = writeXlsx(book, { title, media, lost: losses.lost });
            return { data: toTransferableBuffer(xlsx), warnings: [...warnings, ...losses.warnings()] };
        }
        case 'ods': {
            const { writeOds } = await import('./ods/to-ods');
            const media = await withSvgFallbacks(await loadMedia(mediaNamesIn(images)));
            const ods = writeOds(book, { title, media, lost: losses.lost });
            return { data: toTransferableBuffer(ods), warnings: [...warnings, ...losses.warnings()] };
        }
    }
}
