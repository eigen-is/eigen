// PowerPoint's vocabulary, one source for the pptx writer that writes it and the pptx reader that recognises it: the
// content types of PresentationML's parts, the range a slide size may take, and the sizes an on-screen show names.
// The OOXML every format shares sits in its own module.

import { MAX_SLIDE_SIDE, MIN_SLIDE_SIDE } from '@workspace/lib/vector';
import { EMU_PER_POINT } from './ooxml';

// The prefix of PresentationML's content types.
export const PML = 'application/vnd.openxmlformats-officedocument.presentationml';
export const PRESENTATION_TYPE = `${PML}.presentation.main+xml`;
export const SLIDE_TYPE = `${PML}.slide+xml`;
export const SLIDE_LAYOUT_TYPE = `${PML}.slideLayout+xml`;
export const SLIDE_MASTER_TYPE = `${PML}.slideMaster+xml`;
export const NOTES_SLIDE_TYPE = `${PML}.notesSlide+xml`;
export const NOTES_MASTER_TYPE = `${PML}.notesMaster+xml`;

// ST_SlideSizeCoordinate's range in EMU, 1 to 56 inches. ST_TextMargin stops at the same 56 inches.
export const MIN_SLIDE_EMU = MIN_SLIDE_SIDE * EMU_PER_POINT;
export const MAX_SLIDE_EMU = MAX_SLIDE_SIDE * EMU_PER_POINT;

// The on-screen shows ST_SlideSizeType names, in EMU. Any other size, such as a new deck's 13.33 by 7.5 in, is custom,
// the attribute's default, which the writer leaves out.
export const SCREEN_SLIDES = [
    { type: 'screen16x9', cx: 9_144_000, cy: 5_143_500 },
    { type: 'screen4x3', cx: 9_144_000, cy: 6_858_000 },
];
