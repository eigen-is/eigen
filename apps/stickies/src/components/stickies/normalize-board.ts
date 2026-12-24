// Repairs a board after a concurrent merge left a card in two columns or in none, with the shared parent-to-child
// repair on the board's own roots. The board runs it on the first sync with write, where ⌘Z can't undo it, and a drop
// runs it inside its own transaction, where it joins that drop's undo step.

import { normalizeParentChildRefs } from '@workspace/lib/collab';
import type * as Y from 'yjs';

export function normalizeBoard(yjsDoc: Y.Doc) {
    normalizeParentChildRefs(yjsDoc, 'columns', 'tasks', 'taskIds', 'columnOrder');
}
