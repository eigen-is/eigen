// The odp writer's entry: a deck's scene to the bytes of an OpenDocument presentation, run in the transform process.
// Each frame is a page of drawings on the master page of its background. What a drawing can't show is counted through
// the loss counter the caller passes. Gradients and picture backgrounds are not written yet.

import { ODP_MIME } from '@workspace/lib/constants/mime';
import { stripEigenExtension } from '@workspace/lib/types/drive';
import type { VectorScene } from '@workspace/lib/vector';
import { elementsInFrame, SLIDE_SIZES, slidePxToPt } from '@workspace/lib/vector';
import { ApiError } from '../../../core/errors';
import type { LossCounter } from '../../../document/transform/protocol';
import { strokeResourcesXml } from '../../../odf/drawing';
import type { OdfPrefix } from '../../../odf/odf';
import { odfRoot, writePackage } from '../../../odf/package';
import { stylePool } from '../../../odf/style-pool';
import { fontFacesXml } from '../../../odf/text';
import type { PackageMedia } from '../../export-image';
import { packageImages } from '../../export-image';
import type { Deck } from './package';
import { mastersXml, pageXml } from './package';

const PREFIXES: OdfPrefix[] = ['draw', 'fo', 'loext', 'office', 'presentation', 'style', 'svg', 'text', 'xlink'];

// Takes the scene sanitizeSceneHtml returns, and media by name as the main thread's media prep hands it over (an SVG
// beside its PNG).
export function writeOdp(
    scene: VectorScene,
    { title, media, lost }: { title: string; media: PackageMedia[]; lost: LossCounter['lost'] },
): Uint8Array {
    if (scene.frames.length === 0) throw new ApiError(400, 'The deck is empty');
    const { slideSize, slideWidth } = scene.meta;
    const deck: Deck = {
        scale: slidePxToPt(1, slideWidth),
        automatic: stylePool(),
        common: stylePool(),
        fonts: new Set(),
        images: packageImages(media, 'Pictures'),
        charts: [],
        masters: new Map(),
        byId: new Map(scene.elements.map((el) => [el.id, el])),
        lost,
    };
    const pages = scene.frames.map((frame) => pageXml(frame, elementsInFrame(scene.elements, frame.id), deck));
    return writePackage({
        mimetype: ODP_MIME,
        title: stripEigenExtension(title),
        content: odfRoot(
            'document-content',
            PREFIXES,
            `${fontFacesXml([...deck.fonts])}<office:automatic-styles>${deck.automatic.xml()}</office:automatic-styles><office:body><office:presentation>${pages.join('')}</office:presentation></office:body>`,
        ),
        styles: odfRoot(
            'document-styles',
            PREFIXES,
            `<office:styles>${strokeResourcesXml()}${deck.common.xml()}</office:styles>${mastersXml(slideWidth, SLIDE_SIZES[slideSize].height * deck.scale, deck.masters)}`,
        ),
        settings: {},
        files: [...deck.images.files, ...deck.charts],
    });
}
