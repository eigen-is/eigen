// The pptx reader's speaker notes: the text of the notes page a slide names, as LightEditor HTML. The deck reader calls
// it once per slide. The size, color and font of notes are left out, and no loss is counted for them.

import { CHARS_PER_UNIT } from '../../../core/budget';
import type { XmlElement } from '../../../core/xml';
import { P_NS } from '../../../ooxml/ooxml';
import type { SlideInheritance } from './inherit';
import { placeholderOf, spTreeOf } from './inherit';
import { cachedBy, childOf, firstChildOf } from './lookup';
import type { DeckWalk } from './package';
import { richTextOf } from './text';

export function readNotes(deck: DeckWalk, { slide, theme }: SlideInheritance): string {
    const page = deck.pkg.related(slide, 'notesSlide');
    if (!page) return '';
    // Many slides may name one notes page: it is read once, and weighs for each.
    const notes = pageNotes(page.root, null, () => {
        const tree = spTreeOf(page.root);
        const shape = tree && firstChildOf(tree, isNotesBody);
        const body = shape && childOf(shape, P_NS, 'txBody');
        if (!body) return '';
        const source = { body, inherited: [], listStyle: undefined, style: undefined, rels: page.rels };
        return withoutEndLines(richTextOf(source, theme, deck, () => {}, true)?.html ?? '');
    });
    deck.weight.charge(Math.floor(notes.length / CHARS_PER_UNIT));
    return notes;
}

const pageNotes = cachedBy<null, string>();

// The page's other placeholders hold the slide's picture, a header, a footer, the date and the slide number.
function isNotesBody(shape: XmlElement): boolean {
    return placeholderOf(shape)?.type === 'body';
}

// A paragraph of only spaces or breaks shows as an empty line too.
function withoutEndLines(html: string): string {
    let end = html.length;
    while (html.endsWith('</p>', end)) {
        const start = html.lastIndexOf('<p>', end - 1);
        if (
            html
                .slice(start, end)
                .replace(/<[^>]*>/g, '')
                .trim()
        )
            break;
        end = start;
    }
    return html.slice(0, end);
}
