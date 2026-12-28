// The odp writer's frame: the page layout, a page around its drawings and the master page it shows, and the state one
// export carries from slide to slide. A background is its master's, since PowerPoint draws none a slide states itself.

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
import { notesXml } from './notes';
import { elementXml } from './shapes';

export type Deck = {
    // Points per px, and the deck's width in pt, which its speaker notes' size converts at.
    scale: number;
    slideWidth: number;
    automatic: StylePool;
    // The styles others build on, which stand in styles.xml.
    common: StylePool;
    // The fonts the runs name, each a face the part declares.
    fonts: Set<string>;
    images: PackageImages;
    charts: OdfPackageFile[];
    // The name of the master page that paints each background, by its fill attributes.
    masters: Map<string, string>;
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

// An empty frame background prints on white paper.
const PAPER = '#ffffff';

// The page layout, in points, and the masters the slides use.
export function mastersXml(width: number, height: number, masters: Deck['masters']): string {
    const orientation = width >= height ? 'landscape' : 'portrait';
    const layout = `<style:page-layout style:name="PM1"><style:page-layout-properties fo:margin="0pt" fo:page-width="${pt(width)}" fo:page-height="${pt(height)}" style:print-orientation="${orientation}"/></style:page-layout>`;
    const styles = [...masters].map(([fill, name]) => pageStyleXml(`${name}Page`, fill));
    const pages = [...masters.values()].map(
        (name) =>
            `<style:master-page style:name="${name}" style:page-layout-name="PM1" draw:style-name="${name}Page"/>`,
    );
    return `<office:automatic-styles>${layout}${styles.join('')}</office:automatic-styles><office:master-styles>${pages.join('')}</office:master-styles>`;
}

function pageStyleXml(name: string, fill: string): string {
    return `<style:style style:name="${name}" style:family="drawing-page"><style:drawing-page-properties${fill} draw:background-size="border" presentation:background-visible="true" presentation:background-objects-visible="true"/></style:style>`;
}

// `number` is the slide's, counted from 1.
export function slideXml(frame: VectorFrame, elements: VectorElement[], number: number, deck: Deck): string {
    const { automatic, masters } = deck;
    const ground = groundOf(parseBackgroundFill(frame.background), frame, deck);
    const shapes = shownElements(frame, elements, deck.byId).map((el) => elementXml(el, { deck, ground }));
    const style = automatic.use('dp', (name) => pageStyleXml(name, ''));
    const fill = fillAttributes(ground ?? PAPER);
    const master = masters.get(fill) ?? `Master${masters.size + 1}`;
    masters.set(fill, master);
    const name = frame.name ? ` draw:name="${escapeXml(frame.name)}"` : '';
    return `<draw:page${name} draw:style-name="${style}" draw:master-page-name="${master}">${shapes.join('')}${notesXml(frame, number, deck)}</draw:page>`;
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
