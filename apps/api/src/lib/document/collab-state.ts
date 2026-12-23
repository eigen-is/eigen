// A document's state as one Yjs update for a reader without a socket, such as a visitor on a public link. A deleted
// comment keeps its card in the stored document, so an undo or a restore can bring it back, and this leaves the cards
// the document doesn't show out of the bytes. It asks each kind which cards it shows by the rule its editor asks. The
// transform process runs it on a copy of its own, which it changes and which must never sync back to the document.

import { boardCardIds, getItemMapRoot } from '@workspace/lib/collab/yjs-utils';
import { isCommentCard, readCard } from '@workspace/lib/comments/read-card';
import { commentCardIdsIn } from '@workspace/lib/docs/eigendoc';
import type { CommentCard } from '@workspace/lib/types/comments';
import { commentMapName } from '@workspace/lib/types/comments';
import type { DriveCollabType } from '@workspace/lib/types/drive';
import { activeCommentCardIds, readVectorFromDoc } from '@workspace/lib/vector';
import * as Y from 'yjs';
import { docFragments } from './references';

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
    switch (type) {
        case 'doc':
            return commentCardIdsIn(docFragments(doc));
        case 'slides':
        case 'vector': {
            // Only the ids are used, so the description needs no sanitizer.
            const read = [...cards].flatMap(([id, card]): [string, CommentCard][] =>
                isCommentCard(card) ? [[id, readCard(id, card, () => '')]] : [],
            );
            return activeCommentCardIds(readVectorFromDoc(doc).elements, Object.fromEntries(read));
        }
        case 'sheets': {
            // Loaded here, so no other kind loads the sheet engine.
            const { openBook } = await import('./sheets');
            const book = openBook(doc);
            // A book that is refused opens for no reader, so it shows no comment.
            if (typeof book === 'string') return new Set();
            return new Set([...book.sheets.keys()].flatMap((id) => [...book.records.records(id, 'comment').keys()]));
        }
        case 'stickies':
            return boardCardIds(doc);
    }
}
