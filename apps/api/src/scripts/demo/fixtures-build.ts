// Builds the stickies board Y.Doc structure for the committed fixture container. Kept separate from
// the authoring script so the exact Yjs shapes (which the shipped editors and readers depend on) live
// in one place. The frontend readers require `taskIds`/`columnOrder` to be real Y.Array instances.

import { getIdArrayRoot, getItemMapRoot } from '@workspace/lib/collab/yjs-utils';
import * as Y from 'yjs';
import type { CardSpec } from './content';

// A creator is a bare persona key here. The seeder turns it into the persona's id after placing the fixture, so
// the board names its people in every seeded world.
export function buildStickiesDoc(doc: Y.Doc, columns: string[], cards: CardSpec[], boardAuthor: string): void {
    const columnsMap = getItemMapRoot(doc, 'columns');
    const tasksMap = getItemMapRoot(doc, 'tasks');
    const columnOrder = getIdArrayRoot(doc, 'columnOrder');
    doc.transact(() => {
        const now = Date.now();
        const taskIdsByTitle = new Map<string, Y.Array<string>>();
        for (const [i, title] of columns.entries()) {
            const colId = `col-${i + 1}`;
            const taskIds = new Y.Array<string>();
            taskIdsByTitle.set(title, taskIds);
            const col = new Y.Map<unknown>();
            col.set('id', colId);
            col.set('title', title);
            col.set('taskIds', taskIds);
            col.set('creator', boardAuthor);
            columnsMap.set(colId, col);
            columnOrder.push([colId]);
        }
        for (const [i, card] of cards.entries()) {
            const cardId = `card-${i + 1}`;
            const taskIds = taskIdsByTitle.get(card.column);
            if (!taskIds) throw new Error(`Card "${card.title}" references unknown column "${card.column}"`);
            const task = new Y.Map<unknown>();
            task.set('id', cardId);
            task.set('title', card.title);
            task.set('description', card.description);
            task.set('creator', card.creator);
            task.set('createdAt', now);
            tasksMap.set(cardId, task);
            taskIds.push([cardId]);
        }
    });
}
