// Reads an odp file into the slides of a deck: the frames, the elements on them and the pictures they show. It runs in
// the transform process, whose slides import step writes the result as a Yjs update. Speaker notes, tables, equations,
// gradients and animations are not read yet.

import { budget } from '../../../core/budget';
import { naturalSize } from '../../../core/image-size';
import { lossCounter } from '../../../document/transform/protocol';
import { importMedia } from '../../media';
import { IMPORT_MESSAGES, importError } from '../../messages';
import { LAST_MARK } from '../../upright-jpeg';
import type { DeckOptions, ReadDeck } from '../deck';
import { fitSlide } from '../deck';
import { deckSize } from '../elements';
import type { DeckWalk } from './package';
import { readOdpPackage } from './package';
import { readSlide } from './shapes';

// The largest real deck, of 180,000 drawings and formulas, takes two fifths of it.
const MAX_ODP_WORK = 20_000_000;

export function readOdp(bytes: Uint8Array, options: DeckOptions): ReadDeck {
    try {
        const messages = IMPORT_MESSAGES.odp;
        const work = budget(MAX_ODP_WORK, messages.tooLarge);
        const pkg = readOdpPackage(bytes, work);
        const { page, ...fit } = fitSlide(pkg.slide.width, pkg.slide.height, 1, options.deck);
        const files = importMedia('odp', pkg.readMedia, options.maxMediaBytes, LAST_MARK.quarterTurn);
        const losses = lossCounter();
        const pictures = new Map<string, ReturnType<DeckWalk['picture']>>();
        const deck: DeckWalk = {
            pkg,
            ...fit,
            ...deckSize(messages.tooLarge),
            slideWidth: page.slideWidth,
            work,
            decorations: new Map(),
            picture: (part) => {
                const name = files.name(part);
                if (name === undefined || pictures.has(name))
                    return name === undefined ? undefined : pictures.get(name);
                const stored = files.media.findLast((file) => file.name === name);
                const picture = { name, natural: stored && naturalSize(stored.data) };
                pictures.set(name, picture);
                return picture;
            },
            lost: losses.lost,
        };
        const slides = pkg.pages.map((page, i) => readSlide(deck, page, i + 1));
        return { slides, media: files.media, warnings: losses.warnings(), page };
    } catch (error) {
        throw importError(error, 'odp');
    }
}
