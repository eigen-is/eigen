// A document's comment cards as React reads them: the Y.Map that holds them as plain CommentCard objects, each
// description sanitized on the way, kept live as the doc changes. Every host reads its cards through here, such as the
// comment lifecycle bundle and a canvas's active set.

import { useEffect, useState } from 'react';
import type * as Y from 'yjs';
import type { ChatAttachment } from '../../../types/chat';
import type { CommentCard, CommentMapName } from '../../../types/comments';
import { getItemMapRoot } from '../../collab/yjs-utils';
import { sanitizeCommentCardHtml } from '../../html-dom';
import { isCommentCard, readCard } from '../read-card';

export function useCommentCards(doc: Y.Doc | null, mapName: CommentMapName = 'comments'): Record<string, CommentCard> {
    // The first render reads the cards at once. A host that mounts after the Yjs sync, such as docs, must see its
    // cards right away, or for one render a ?chat= landing finds no card and reads as deleted or closes.
    const [cards, setCards] = useState<Record<string, CommentCard>>(() =>
        doc ? readCards(getItemMapRoot(doc, mapName)) : {},
    );

    useEffect(() => {
        if (!doc) {
            setCards({});
            return;
        }
        const map = getItemMapRoot(doc, mapName);
        // A card whose fields are unchanged keeps its previous object, so a memoized card component skips the
        // render when an edit elsewhere rebuilds the map.
        const refresh = () =>
            setCards((prev) => {
                const next = readCards(map);
                for (const id in next) {
                    if (prev[id] && sameCard(prev[id], next[id])) next[id] = prev[id];
                }
                return next;
            });
        refresh();
        map.observeDeep(refresh);
        return () => map.unobserveDeep(refresh);
    }, [doc, mapName]);

    return cards;
}

function readCards(map: Y.Map<unknown>): Record<string, CommentCard> {
    const out: Record<string, CommentCard> = {};
    for (const [id, yCard] of map) {
        if (isCommentCard(yCard)) out[id] = readCard(id, yCard, sanitizeCommentCardHtml);
    }
    return out;
}

function sameCard(a: CommentCard, b: CommentCard): boolean {
    return (
        a.title === b.title &&
        a.description === b.description &&
        a.color === b.color &&
        a.chatName === b.chatName &&
        a.creator === b.creator &&
        a.createdAt === b.createdAt &&
        a.deletedAt === b.deletedAt &&
        sameAttachments(a.attachments, b.attachments)
    );
}

function sameAttachments(a?: readonly ChatAttachment[], b?: readonly ChatAttachment[]): boolean {
    if (a === b) return true;
    if (!a || !b || a.length !== b.length) return false;
    return a.every((x, i) => {
        const y = b[i];
        if (typeof x === 'string' || typeof y === 'string') return x === y;
        return x.id === y.id && x.name === y.name;
    });
}
