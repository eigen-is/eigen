// A document's state as one Yjs update for a reader without a socket, such as a visitor on a public link. A deleted
// comment keeps its card in the stored document, so an undo or a restore can bring it back. This leaves such cards
// out, by the rule each editor uses to show its comments. A board keeps every card, as its delete removes the card. The
// transform process runs it on a copy of its own, which it changes and which must never sync back to the document.

import { getItemMapRoot } from '@workspace/lib/collab/yjs-utils';
import { isCommentCard, readCard } from '@workspace/lib/comments/read-card';
import type { CommentCard } from '@workspace/lib/types/comments';
import { commentMapName } from '@workspace/lib/types/comments';
import type { DriveCollabType } from '@workspace/lib/types/drive';
import * as Y from 'yjs';

export async function encodeCollabState(type: DriveCollabType, doc: Y.Doc): Promise<Uint8Array> {
    // After a skipped blob, Yjs holds the updates it could not place and would send them as they are.
    doc.store.pendingStructs = null;
    const cards = getItemMapRoot(doc, commentMapName(type));
    if (cards.size > 0) {
        const shown = await shownCardIds(type, doc, cards);
        doc.transact(() => {
            for (const id of [...cards.keys()]) if (!shown.has(id)) cards.delete(id);
        });
    }
    return Y.encodeStateAsUpdate(doc);
}

async function shownCardIds(type: DriveCollabType, doc: Y.Doc, cards: Y.Map<unknown>): Promise<ReadonlySet<string>> {
    // Each kind loads its own modules, since the document schema, the canvas and the sheet engine are slow to load.
    switch (type) {
        case 'doc': {
            const { commentCardIdsIn } = await import('@workspace/lib/docs/eigendoc');
            const { docFragments } = await import('./references');
            return commentCardIdsIn(docFragments(doc));
        }
        case 'slides':
        case 'vector': {
            const { activeCommentCardIds, readVectorFromDoc } = await import('@workspace/lib/vector');
            // Without a prototype, a card id such as `__proto__` stays a card of its own.
            const read: Record<string, CommentCard> = Object.create(null);
            for (const [id, card] of cards) {
                // Only the ids are used, so the description needs no sanitizer.
                if (isCommentCard(card)) read[id] = readCard(id, card, () => '');
            }
            return activeCommentCardIds(readVectorFromDoc(doc).elements, read);
        }
        case 'sheets': {
            const { openBook } = await import('./sheets');
            const book = openBook(doc);
            // A book that is refused opens for no reader, so it shows no comment.
            if (typeof book === 'string') return new Set();
            return new Set([...book.sheets.keys()].flatMap((id) => [...book.records.records(id, 'comment').keys()]));
        }
        case 'stickies':
            // A card no column lists is one a race left behind, which the next writer's open puts back in a column.
            return new Set(cards.keys());
    }
}
