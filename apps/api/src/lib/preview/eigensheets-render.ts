// A workbook's preview body: the first rows and columns of its first shown sheet, drawn by the sheet export's renderer
// and sanitized. It runs in the transform process, so it reaches neither the Mount nor the transform seam, and its
// floating images resolve through the URL map the main thread prepared. The renderer stays out of the main process.

import { engineBook } from '@workspace/sheet/engine';
import type * as Y from 'yjs';
import { readBook, UNSETTLED_BOOK } from '../document/sheets';
import type { TransformWarning } from '../document/transform/protocol';
import { sanitizeExportHtml } from '../export/sanitize';
import { renderSheetsPreviewHtml } from '../export/sheets/render';
import { applyPreviewByteGuard, renderPreviewTruncatedMarker } from './preview-marker';

// A workbook no book loads from previews as nothing, as an empty one does.
export function renderEigensheetsPreviewBody(
    doc: Y.Doc,
    mediaUrls: Map<string, string>,
): { body: string; warnings: TransformWarning[] } {
    const workbook = readBook(doc);
    if (typeof workbook === 'string') return { body: '', warnings: [] };
    const warnings: TransformWarning[] = workbook.engine.settled() ? [] : [UNSETTLED_BOOK];
    const { html, truncated } = renderSheetsPreviewHtml(engineBook(workbook), mediaUrls);
    // Same ref-stripping sanitizer as every preview body: a cell bg `url(http://…)` must not beacon
    // viewers, with the prepared media URLs allow-listed so the floating images survive.
    const sanitized = sanitizeExportHtml(html, { allowedRefs: new Set(mediaUrls.values()) });
    const body = truncated ? `${sanitized}${renderPreviewTruncatedMarker()}` : sanitized;

    return { body: applyPreviewByteGuard(body, warnings), warnings };
}
