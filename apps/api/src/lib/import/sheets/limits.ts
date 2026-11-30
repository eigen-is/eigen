// The caps on what the xlsx reader emits from one file, in cells and in text, and on the work it does to write a
// workbook's defined names into its formulas. The reader charges a file against them as it reads it in the transform
// process, so a file past them is refused before the workbook it would make is built. The workbook's own limits, such
// as its value slots, are weighed when the book loads.

// A cell costs about 480 B as the reader builds it, and the book and the snapshot copy it.
export const MAX_CELLS = 4_000_000;

// The snapshot spells a cell's text out per cell: its value, its formula and a rich string's runs.
export const MAX_TEXT = 250_000_000;
// A formula that uses a defined name is walked, and the name's text written in, before it is weighed.
export const MAX_INLINED_TEXT = 16_000_000;
