// One comment card out of a document's Y.Doc as a plain CommentCard. The hooks read every card of an open document
// through it, and the API the cards a board's preview shows, so it loads no React and no DOM. A collaborator can write
// any value into the doc, so this read is the boundary: a field of the wrong type, or a color that is no #rrggbb, reads
// as empty or absent, and the caller hands in the sanitizer for the description, which everyone renders as HTML.

import * as Y from 'yjs';
import { readHexColor } from '../../constants/colors';
import type { ChatAttachment } from '../../types/chat';
import type { CommentCard } from '../../types/comments';
import { parseReference } from '../../types/owner';

// A card's map with its thread's name. Its own get comes first, so it wins the overload.
type YCommentCard = { get(key: 'chatName'): string } & Y.Map<unknown>;

// A card is a comment card, so an entry without a thread is no card.
export function isCommentCard(value: unknown): value is YCommentCard {
    return value instanceof Y.Map && typeof value.get('chatName') === 'string';
}

export function readCard(id: string, yCard: YCommentCard, sanitize: (html: string) => string): CommentCard {
    const title = yCard.get('title');
    const description = yCard.get('description');
    const color = yCard.get('color');
    const creator = yCard.get('creator');
    const createdAt = yCard.get('createdAt');
    const attachments = yCard.get('attachments');
    const deletedAt = yCard.get('deletedAt');
    return {
        id,
        title: typeof title === 'string' ? title : '',
        description: typeof description === 'string' ? sanitize(description) : '',
        color: readHexColor(color) ?? undefined,
        chatName: yCard.get('chatName'),
        creator: typeof creator === 'string' ? parseReference(creator)?.ref : undefined,
        createdAt: typeof createdAt === 'number' ? createdAt : undefined,
        // Every reader takes an entry as a file name or a reference, so anything else would crash the render.
        attachments: Array.isArray(attachments)
            ? attachments.filter(
                  (a): a is ChatAttachment =>
                      typeof a === 'string' ||
                      (a?.type === 'reference' && typeof a.name === 'string' && typeof a.mimeType === 'string'),
              )
            : undefined,
        deletedAt: typeof deletedAt === 'number' ? deletedAt : undefined,
    };
}
