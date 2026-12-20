// Finds a search's matches on a Stickies board: the column titles and each card's title and description, in reading
// order. The board's find bar calls it through its search hook. Each match's id starts with what it names, a column or
// a card, so the hook knows which to highlight and scroll to.

import { stripTagsServer } from '@workspace/lib/html';
import type { CommentCard } from '@workspace/lib/types/comments';
import type { DocSearchMatch } from '@workspace/lib/types/doc-search';
import type { BoardData } from '@workspace/lib/types/stickies';

export function searchBoard(board: BoardData, cards: Record<string, CommentCard>, regex: RegExp): DocSearchMatch[] {
    const matches: DocSearchMatch[] = [];
    for (const columnId of board.columnOrder) {
        const column = board.columns[columnId];
        if ((column.title.match(regex) ?? []).length > 0) {
            matches.push({ id: `column:${columnId}`, label: column.title, context: 'Column' });
        }
        for (const taskId of column.taskIds) {
            const card = cards[taskId];
            if (!card) continue;
            const haystack = `${card.title}\n${stripTagsServer(card.description)}`;
            if ((haystack.match(regex) ?? []).length > 0) {
                matches.push({ id: `card:${card.id}`, label: card.title || 'Untitled', context: column.title });
            }
        }
    }
    return matches;
}
