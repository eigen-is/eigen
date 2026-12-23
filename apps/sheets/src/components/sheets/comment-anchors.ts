// Where a sheet's comment cards sit, on any sheet of the workbook. The editor asks which cards are anchored
// and where, for the comments pane and its counts, which reads every sheet because a card on a tab that is not open is
// still in use, whether an edit moved any of them, and how a delete takes a card off its cells, which the workbook does.

import type { ActiveComments } from '@workspace/lib/types/comments';
import type { SearchHighlight, WorkbookInstance } from '@workspace/sheet';
import type { Sheet } from '@workspace/sheet/engine';

export type AnchoredComments = ActiveComments & {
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

// Whether every card sits where it did, on a tab of the same name.
export function sameAnchors(a: AnchoredComments, b: AnchoredComments): boolean {
    if (a.firstCells.size !== b.firstCells.size) return false;
    for (const [cardId, { sheetId, r, c }] of a.firstCells) {
        const cell = b.firstCells.get(cardId);
        if (cell?.sheetId !== sheetId || cell.r !== r || cell.c !== c) return false;
        if (a.titlePrefixes.get(cardId) !== b.titlePrefixes.get(cardId)) return false;
    }
    return true;
}

// A deleted card leaves every cell it was on.
export function stripCommentCard(workbook: WorkbookInstance, cardId: string): void {
    workbook.unanchorComment(cardId);
}
