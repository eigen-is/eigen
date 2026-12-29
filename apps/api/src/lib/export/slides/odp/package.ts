// The odp writer's frame: the page layout, a page around its drawings and the master page it shows, and the state one
// export carries from slide to slide. A background is its master's, since PowerPoint draws none a slide states itself,
// and a gradient the slide's over the color halfway on its master, since Google Slides draws none.

import { mixOklab } from '@workspace/lib/background';
import { lightenColor } from '@workspace/lib/constants/colors';
import type { BackgroundFill, FillPaint } from '@workspace/lib/types/background';
import type { VectorElement, VectorFrame } from '@workspace/lib/vector';
import { parseBackgroundFill } from '@workspace/lib/vector';
import { escapeXml } from '@workspace/lib/xml';
import type { LossCounter } from '../../../document/transform/protocol';
import { colorAndOpacity, pt } from '../../../odf/odf';
import type { OdfPackageFile } from '../../../odf/package';
import type { StylePool } from '../../../odf/style-pool';
import type { PackageImages } from '../../export-image';
import { shownElements } from '../elements';
import { notesXml } from './notes';
import { backgroundAttributes } from './pictures';
import { elementXml, paintAttributes } from './shapes';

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

// What the slides are called: one without a name as LibreOffice calls it, and a name another slide has numbered, since
// PowerPoint refuses a file with two slides of one name or of none.
export function slideNames(frames: readonly VectorFrame[]): string[] {
    const taken = new Set<string>();
    return frames.map((frame, index) => {
        const base = frame.name || `page${index + 1}`;
        let name = base;
        for (let copy = 2; taken.has(name); copy += 1) name = `${base} (${copy})`;
        taken.add(name);
        return name;
    });
}

// `number` is the slide's, counted from 1, and its name one no other slide of the file has.
export function slideXml(frame: VectorFrame, elements: VectorElement[], number: number, deck: Deck): string {
    const { automatic, masters } = deck;
    const background = parseBackgroundFill(frame.background);
    const ground = background?.type === 'solid' ? overPaper(background.color) : undefined;
    const shapes = shownElements(frame, elements, deck.byId).map((el) => elementXml(el, { deck, ground }));
    const picture = background?.type === 'image' ? backgroundAttributes(background, frame, deck) : undefined;
    const paint = pagePaint(background);
    const gradient = paint.type === 'gradient' ? paint : undefined;
    const own = gradient ? paintAttributes(gradient, deck) : '';
    const style = automatic.use('dp', (name) => pageStyleXml(name, own));
    const under = gradient ? ({ type: 'solid', color: mixOklab(gradient.from, gradient.to, 0.5) } as const) : paint;
    const fill = picture ?? paintAttributes(under, deck);
    const master = masters.get(fill) ?? `Master${masters.size + 1}`;
    masters.set(fill, master);
    return `<draw:page draw:name="${escapeXml(frame.name)}" draw:style-name="${style}" draw:master-page-name="${master}">${shapes.join('')}${notesXml(frame, number, deck)}</draw:page>`;
}

// LibreOffice draws a page's background without its opacity, so a color goes out as it shows over the paper.
function pagePaint(background: BackgroundFill | null): FillPaint {
    if (background?.type === 'solid') return { type: 'solid', color: overPaper(background.color) };
    if (background?.type === 'gradient')
        return { ...background, from: overPaper(background.from), to: overPaper(background.to) };
    return { type: 'solid', color: PAPER };
}

function overPaper(color: string): string {
    const paint = colorAndOpacity(color);
    return paint ? lightenColor(paint.color, 1 - paint.opacity) : PAPER;
}
