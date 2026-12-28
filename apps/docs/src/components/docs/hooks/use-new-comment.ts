// A new comment on the Docs body's selection, for the editor component's Add comment dialog: the text it quotes, and the
// save that makes the thread and anchors its card. The selection stays on its text through a peer's edit, so the card
// goes where the selection is by the save. When its text is gone by then the doc gets no card, and only a text that goes
// while its thread is made leaves that thread behind, empty.

import type { Editor } from '@tiptap/react';
import type { useCreateCommentCard } from '@workspace/lib/comments';
import { truncateText } from '@workspace/lib/validation';
import type { CardFormDialog } from '@workspace/ui/components/cards';
import type { ComponentProps } from 'react';
import { useState } from 'react';
import { toast } from 'sonner';
import { addCommentAnchor, canAnchorComment, commentAnchorText } from '../extensions/comment-mark';

type NewComment = {
    // Null while the dialog is closed.
    quote: string | null;
    start: () => void;
    close: () => void;
    // Resolves false when the text is gone, so the dialog stays open with what was typed.
    save: ComponentProps<typeof CardFormDialog>['onSave'];
};

export function useNewComment(editor: Editor, createCard: ReturnType<typeof useCreateCommentCard>): NewComment {
    const [quote, setQuote] = useState<string | null>(null);
    return {
        quote,
        start: () => {
            const { doc, selection } = editor.state;
            // Of several selected cells, the one the drag ended in comes first.
            const ranges = selection.ranges.toSorted((a, b) => a.$from.pos - b.$from.pos);
            const texts = ranges.map(({ $from, $to }) => commentAnchorText(doc, $from.pos, $to.pos));
            setQuote(truncateText(texts.filter(Boolean).join(' '), 100));
        },
        close: () => setQuote(null),
        save: async (patch, attachments, assignee) => {
            // Asked before the thread is made, and again as the card anchors, as the text can go in between.
            const card =
                canAnchorComment(editor.state) &&
                (await createCard({ ...patch, attachments, assignee }, ({ id }) => addCommentAnchor(editor, id)));
            if (card) return;
            toast.error('What this comment is about is gone. Copy your text, then close this dialog.');
            return false;
        },
    };
}
