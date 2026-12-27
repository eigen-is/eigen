// The comment mark: the schema half of a Docs comment anchor, which holds the ids of the cards on a run of text. A node
// the Yjs binding keeps no mark on, such as an image or an equation, holds them in an attribute instead. Comments may
// overlap, so either value is a list of ids parted by spaces. The code that finds and writes anchors, in the editor and
// in a reader without one such as the server's, takes the attribute names and the list's reader and writer from here.

import { Mark } from '@tiptap/core';

// The attribute the comment mark keeps its cards in.
export const COMMENT_MARK_CARD_ATTRIBUTE = 'cardId';
// The attribute a node that takes no mark keeps its cards in.
export const COMMENT_CARD_ATTRIBUTE = 'commentCardId';

// A peer can store any value here.
export function readCommentCardIds(value: unknown): string[] {
    return typeof value === 'string' ? [...new Set(value.split(' ').filter(Boolean))] : [];
}

export function writeCommentCardIds(ids: readonly string[]): string | null {
    return [...new Set(ids)].join(' ') || null;
}

export const CommentMarkSchema = Mark.create({
    name: 'comment',
    // A card's anchor, not formatting: Clear formatting (`unsetAllMarks`) keeps it.
    clearable: false,

    addAttributes() {
        return {
            [COMMENT_MARK_CARD_ATTRIBUTE]: {
                default: null,
                parseHTML: (element: HTMLElement) => element.getAttribute('data-comment-id'),
                renderHTML: (attributes: Record<string, unknown>) => {
                    const cardId = attributes[COMMENT_MARK_CARD_ATTRIBUTE];
                    return cardId ? { 'data-comment-id': cardId } : {};
                },
            },
        };
    },

    parseHTML() {
        return [{ tag: 'span[data-comment-id]' }];
    },

    renderHTML({ HTMLAttributes }) {
        return ['span', HTMLAttributes, 0];
    },
});
