// A deck's export inside the transform process: the HTML download and the printed document through the canvas pages,
// the pptx and the odp. Each returns its bytes and the warnings that count what it left out.

import { readVectorFromDoc } from '@workspace/lib/vector';
import type * as Y from 'yjs';
import { sceneMediaNames } from '../../document/media';
import type {
    ExportMediaLoader,
    ExportTransformResult,
    SlidesExportFormat,
    TransformWarning,
} from '../../document/transform/protocol';
import { lossCounter, toTransferableBuffer } from '../../document/transform/protocol';
import { renderEigenslidesHtml } from '../canvas/transform';
import { withSvgFallbacks } from '../export-image';
import { sanitizeSceneHtml } from '../sanitize';

// The pptx and odp writers load lazily, so an HTML export never evaluates them. The rich-text filter the HTML export
// runs keeps a peer's javascript: link out of both.
export async function renderEigenslidesExport(
    doc: Y.Doc,
    format: SlidesExportFormat,
    title: string,
    loadMedia: ExportMediaLoader,
): Promise<ExportTransformResult & { warnings: TransformWarning[] }> {
    if (format !== 'pptx' && format !== 'odp') return renderEigenslidesHtml(doc, format, title, loadMedia);
    const write =
        format === 'odp' ? (await import('./odp/to-odp')).writeOdp : (await import('./pptx/to-pptx')).writePptx;
    const scene = sanitizeSceneHtml(readVectorFromDoc(doc));
    const media = await withSvgFallbacks(await loadMedia(sceneMediaNames(scene)));
    const losses = lossCounter();
    const file = write(scene, { title, media, lost: losses.lost });
    return { data: toTransferableBuffer(file), warnings: losses.warnings() };
}
