// The odp reader's speaker notes: the text of the notes page inside a slide's own, as LightEditor HTML. readSlide calls
// it once per slide. The size, color and font of notes are left out, and no loss is counted for them.

import { CHARS_PER_UNIT } from '../../../core/budget';
import type { XmlElement } from '../../../core/xml';
import { odfAttr, odfChild, odfChildren } from '../../../odf/odf';
import { withoutEndLines } from '../text';
import type { DeckWalk } from './package';
import type { TextSource } from './text';
import { richTextOf } from './text';

export function readNotes(deck: DeckWalk, page: XmlElement, fields: TextSource['fields']): string {
    const { styles } = deck.pkg;
    const notesPage = odfChild(page, 'presentation:notes');
    const frame = notesPage && odfChildren(notesPage, 'draw:frame').find(isNotesBody);
    const holder = frame && odfChild(frame, 'draw:text-box');
    if (!holder) return '';
    const source = {
        holder,
        styles,
        chain: styles.chain('presentation', odfAttr(frame, 'presentation:style-name')),
        paragraphStyle: odfAttr(frame, 'draw:text-style-name'),
        ground: '#ffffff',
        fields,
    };
    const notes = withoutEndLines(richTextOf(source, deck, () => {}, true)?.text.html ?? '');
    deck.weight.charge(Math.floor(notes.length / CHARS_PER_UNIT));
    return notes;
}

// The page's other frames hold a header, a footer, the date and the slide number.
function isNotesBody(frame: XmlElement): boolean {
    return odfAttr(frame, 'presentation:class') === 'notes';
}
