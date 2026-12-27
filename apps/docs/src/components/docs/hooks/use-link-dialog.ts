// The link dialog's state and what its Apply writes, for the editor component, which opens it from the toolbar, Insert,
// the link card and a link's right-click menu. The dialog is always about the selection, which stays on its text through a peer's
// edit, so Apply writes where the selection is by then, and refuses when its text or its link is gone.

import type { Editor } from '@tiptap/react';
import type { DocLink } from '@workspace/lib/docs/eigendoc';
import { linkAt } from '@workspace/lib/docs/eigendoc';
import { useState } from 'react';
import { toast } from 'sonner';
import type { LinkDialogProps } from '../link-dialog';

// What the dialog opened on, with no positions, as a peer's edit moves them.
type OpenedLink = { editor: Editor; href: string; atCaret: boolean; text: string; open: boolean };

type LinkDialogState = {
    openLinkDialog: () => void;
    // Null until the first open.
    linkDialog: Omit<LinkDialogProps, 'onCloseAutoFocus'> | null;
};

export function useLinkDialog(activeEditor: Editor): LinkDialogState {
    const [opened, setOpened] = useState<OpenedLink | null>(null);
    const openLinkDialog = () => {
        const { from, to, href } = linkDialogTarget(activeEditor);
        const text = activeEditor.state.doc.textBetween(from, to, ' ');
        setOpened({ editor: activeEditor, href, atCaret: from === to, text, open: true });
    };
    if (!opened) return { openLinkDialog, linkDialog: null };

    const { editor, href, atCaret, text, open } = opened;
    const onApply = (address: string, typed: string) => {
        const { from, to, href: current } = linkDialogTarget(editor);
        // An open note a peer deleted, or a band that closed, no longer takes the link.
        if (editor !== activeEditor || current !== href || (from === to) !== atCaret) {
            toast.error('This link or its text is gone or changed. Copy your link, then close this dialog.');
            return false;
        }
        // The caret ends after the link, as a selection left on it would be replaced by the next key.
        if (atCaret) {
            const link = { type: 'link', attrs: { href: address } };
            editor
                .chain()
                .focus()
                .insertContentAt(from, { type: 'text', text: typed || address, marks: [link] })
                .run();
        } else {
            editor.chain().focus().setTextSelection({ from, to }).setLink({ href: address }).setTextSelection(to).run();
        }
    };
    const onOpenChange = (next: boolean) => setOpened({ ...opened, open: next });
    return { openLinkDialog, linkDialog: { href, atCaret, text, open, onOpenChange, onApply } };
}

// The whole link the selection lies in, so the dialog edits all of it, else the selection itself, its href empty when
// it holds no link.
export function linkDialogTarget(editor: Editor): DocLink {
    const { from, to } = editor.state.selection;
    const link = linkAt(editor.state, from);
    if (link && link.to >= to) return link;
    const { href = '' } = editor.getAttributes('link');
    return { from, to, href };
}
