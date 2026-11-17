// Where a sheet's comment cards sit, on any sheet of the workbook. The editor asks two things of them: which cards are
// anchored and where, for the comments pane and its counts, and how a delete takes a card off its cells. Both read every
// sheet, because a card on a tab that is not open is still in use.

import type { ActiveComments } from '@workspace/lib/types/comments';
import type { SearchHighlight, WorkbookInstance } from '@workspace/sheet';
import type { Sheet } from '@workspace/sheet/engine';

type AnchoredComments = ActiveComments & {
    titlePrefixes: ReadonlyMap<string, string>;
    firstCells: ReadonlyMap<string, SearchHighlight>;
};

// The book's sheets, in tab order. A card sits on one cell of the book, so a prefix names the sheet a jump goes to.
export function anchoredComments(sheets: readonly Sheet[], currentSheetId: string): AnchoredComments {
    const ids = new Set<string>();
    const titlePrefixes = new Map<string, string>();
    const firstCells = new Map<string, SearchHighlight>();
    for (const sheet of sheets) {
        for (const [cardId, { row, column }] of sheet.records('comment')) {
            ids.add(cardId);
            firstCells.set(cardId, { sheetId: sheet.id, r: row, c: column });
            if (sheet.id !== currentSheetId) titlePrefixes.set(cardId, sheet.fields.name);
        }
    }
    return { ids, titlePrefixes, firstCells };
}

// The delete is one undo step, so one ⌘Z puts the card back on every cell it was on. A write that throws still ends
// the step, or every later edit would join it. It reads the old cells it writes, since a card an old paste left on
// several cells is on each of them there.
export function stripCommentCard(workbook: WorkbookInstance, cardId: string): void {
    const release = workbook.beginGesture();
    try {
        for (const sheet of workbook.getAllSheets()) {
            for (const [r, row] of (sheet.data ?? []).entries()) {
                for (const [c, cell] of (row ?? []).entries()) {
                    const ids = cell?.commentCardIds;
                    if (!ids?.includes(cardId)) continue;
                    const kept = ids.filter((id) => id !== cardId);
                    workbook.setCellFormat(r, c, 'commentCardIds', kept, { id: sheet.id });
                }
            }
        }
    } finally {
        release();
    }
}
