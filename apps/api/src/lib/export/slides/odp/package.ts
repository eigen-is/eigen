// The odp writer's frame: the page layout and the one master page, a page around its drawings, and the state one export
// carries from slide to slide.

import type { BackgroundFill } from '@workspace/lib/types/background';
import type { VectorElement, VectorFrame } from '@workspace/lib/vector';
import { parseBackgroundFill } from '@workspace/lib/vector';
import { escapeXml } from '@workspace/lib/xml';
import type { LossCounter } from '../../../document/transform/protocol';
import { fillAttributes } from '../../../odf/drawing';
import { pt } from '../../../odf/odf';
import type { OdfPackageFile } from '../../../odf/package';
import type { StylePool } from '../../../odf/style-pool';
import type { PackageImages } from '../../export-image';
import { shownElements } from '../elements';
import { elementXml } from './shapes';

export type Deck = {
    // Points per px.
    scale: number;
    automatic: StylePool;
    // The fonts the runs name, each a face the part declares.
    fonts: Set<string>;
    images: PackageImages;
    charts: OdfPackageFile[];
    // The elbow router reads the shapes an arrow is bound to.
    byId: Map<string, VectorElement>;
    // Counts what the odp leaves out or draws simpler, once per element or frame.
    lost: LossCounter['lost'];
};

export type Slide = {
    deck: Deck;
    // An arrow label's mask paints the slide's solid color, where Eigen masks the shaft out under the text.
    ground: string | undefined;
};

const MASTER = 'Default';

// A white page under every slide, as an empty frame background prints on white paper. In points.
export function masterXml(width: number, height: number): string {
    const orientation = width >= height ? 'landscape' : 'portrait';
    const layout = `<style:page-layout style:name="PM1"><style:page-layout-properties fo:margin="0pt" fo:page-width="${pt(width)}" fo:page-height="${pt(height)}" style:print-orientation="${orientation}"/></style:page-layout>`;
    const white = pageStyle('Mdp1', '#ffffff');
    return `<office:automatic-styles>${layout}${white}</office:automatic-styles><office:master-styles><style:master-page style:name="${MASTER}" style:page-layout-name="PM1" draw:style-name="Mdp1"/></office:master-styles>`;
}

// Without a color the page shows its master's.
function pageStyle(name: string, color: string | undefined): string {
    const fill = color === undefined ? '' : fillAttributes(color);
    return `<style:style style:name="${name}" style:family="drawing-page"><style:drawing-page-properties${fill} draw:background-size="border" presentation:background-visible="true" presentation:background-objects-visible="true"/></style:style>`;
}

export function pageXml(frame: VectorFrame, elements: VectorElement[], deck: Deck): string {
    const ground = groundOf(parseBackgroundFill(frame.background), frame, deck);
    const shapes = shownElements(frame, elements, deck.byId).map((el) => elementXml(el, { deck, ground }));
    const style = deck.automatic.use('dp', (name) => pageStyle(name, ground));
    const name = frame.name ? ` draw:name="${escapeXml(frame.name)}"` : '';
    return `<draw:page${name} draw:style-name="${style}" draw:master-page-name="${MASTER}">${shapes.join('')}</draw:page>`;
}

// A gradient is drawn in the color it starts in, and a picture not at all.
function groundOf(background: BackgroundFill | null, frame: VectorFrame, { lost }: Deck): string | undefined {
    if (background?.type === 'gradient') lost('fills-simplified', frame);
    if (background?.type === 'image') lost('images-dropped', frame);
    return background?.type === 'solid'
        ? background.color
        : background?.type === 'gradient'
          ? background.from
          : undefined;
}
