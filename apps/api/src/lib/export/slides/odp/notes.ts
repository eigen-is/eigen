// The odp writer's speaker notes: the notes page inside each slide that has them, the slide's picture above and the text
// below, as PowerPoint lays one out. The slide writer puts it after the slide's own drawings.

import type { VectorFrame } from '@workspace/lib/vector';
import { boxAttributes } from '../../../odf/drawing';
import { notesTextBox, paragraphsOf } from '../text';
import type { Deck } from './package';
import { graphicStyle, NO_FILL, NO_STROKE } from './shapes';
import { textBody } from './text';

// PowerPoint's notes page, 7.5 by 10 in, and the two boxes on it, in points.
const PAGE_WIDTH = 540;
const PICTURE = { y: 90, height: 243 };
const TEXT = { x: 54, y: 346.5, width: 432, height: 283.5, angle: 0 };

// `number` is the slide's, counted from 1.
export function notesXml(frame: VectorFrame, number: number, deck: Deck): string {
    if (!frame.notes) return '';
    const width = (PICTURE.height * frame.width) / frame.height;
    const picture = boxAttributes({ ...PICTURE, x: (PAGE_WIDTH - width) / 2, width, angle: 0 });
    const text = textBody(paragraphsOf(frame.notes), notesTextBox(deck.slideWidth), deck);
    const style = graphicStyle({ fill: NO_FILL, stroke: NO_STROKE, text }, deck);
    return `<presentation:notes><draw:page-thumbnail draw:page-number="${number}" presentation:class="page"${picture}/><draw:frame draw:style-name="${style}" presentation:class="notes"${boxAttributes(TEXT)}><draw:text-box>${text.xml}</draw:text-box></draw:frame></presentation:notes>`;
}
