// Reads a pptx file into the slides of a deck: the frames, the elements on them and the pictures they show. It runs in
// the transform process, whose pptx import step writes the result as a Yjs update.

import { xmlAttr } from '../../../core/xml';
import { lossCounter } from '../../../document/transform/protocol';
import { EMU_PER_POINT, P_NS } from '../../../ooxml/ooxml';
import { MAX_SLIDE_EMU, MIN_SLIDE_EMU } from '../../../ooxml/presentationml';
import { importMedia } from '../../media';
import { IMPORT_MESSAGES, importError } from '../../messages';
import { LAST_MARK } from '../../upright-jpeg';
import type { ReadDeck, ReadOptions, ReadSlide } from '../deck';
import { fitSlide } from '../deck';
import { deckSize } from '../elements';
import { createInheritance } from './inherit';
import { childOf, withWorkBudget } from './lookup';
import { readNotes } from './notes';
import type { DeckWalk } from './package';
import { readPptxPackage } from './package';
import { backgroundOf } from './paint';
import { readSlideShapes } from './shapes';

// The read's work, charged through the lookups for what a file can repeat, such as children scanned, color transforms,
// text and chart points. Whatever a file repeats, the read does no more than this.
export const MAX_PPTX_WORK = 3_000_000;

// PowerPoint's 4:3, 10 by 7.5 in, where the file states none.
const DEFAULT_SLIDE_EMU = { cx: 9_144_000, cy: 6_858_000 };

export function readPptx(bytes: Uint8Array, options: ReadOptions): ReadDeck {
    try {
        return withWorkBudget(MAX_PPTX_WORK, () => readDeck(bytes, options));
    } catch (error) {
        throw importError(error, 'pptx');
    }
}

function readDeck(bytes: Uint8Array, options: ReadOptions): ReadDeck {
    const pkg = readPptxPackage(bytes);
    const sldSz = childOf(pkg.presentation.root, P_NS, 'sldSz');
    const side = (name: string, fallback: number) => {
        const value = Number(sldSz && xmlAttr(sldSz, '', name));
        return Number.isFinite(value) && value > 0 ? Math.min(MAX_SLIDE_EMU, Math.max(MIN_SLIDE_EMU, value)) : fallback;
    };
    const cx = side('cx', DEFAULT_SLIDE_EMU.cx);
    const cy = side('cy', DEFAULT_SLIDE_EMU.cy);
    const { page, ...fit } = fitSlide(cx, cy, EMU_PER_POINT, options.deck);

    // Named per import, so an Import into a deck that holds an earlier one's pictures overwrites none.
    const files = importMedia('pptx', pkg.readMedia, options.maxMediaBytes, LAST_MARK.quarterTurn);
    const losses = lossCounter();
    const deck: DeckWalk = {
        pkg,
        ...fit,
        ...deckSize(IMPORT_MESSAGES.pptx.tooLarge),
        slideWidth: page.slideWidth,
        decorations: new Map(),
        lost: losses.lost,
        // Read as it is named, so a picture past the caps or whose bytes don't read is dropped where it is shown.
        mediaName: files.name,
    };

    const inheritance = createInheritance(pkg);
    const slides = pkg.slides.flatMap((path): ReadSlide[] => {
        const part = pkg.slide(path);
        if (!part) return [];
        const slide = inheritance(part);
        const { elements, title } = readSlideShapes(deck, slide);
        return [{ name: title, background: backgroundOf(slide, deck), notes: readNotes(deck, slide), elements }];
    });

    return { slides, media: files.media, warnings: losses.warnings(), page };
}
