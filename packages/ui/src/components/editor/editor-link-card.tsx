// The link card of a rich-text editor, such as Docs' or the light editor's, under the link a click put the caret in.
// The link mark's own plugin says when it shows, and this draws it, opens, copies and removes the link, and leaves
// editing it to the host.

import type { Editor } from '@tiptap/react';
import { useEditorState } from '@tiptap/react';
import { copyToClipboard } from '@workspace/lib/clipboard';
import type { DocLink } from '@workspace/lib/docs/eigendoc';
import { closeLinkCard, linkAt, linkCardAnchor, openLink } from '@workspace/lib/docs/eigendoc';
import { webLinkHref } from '@workspace/lib/validation';
import { LinkCard } from '../link-card';
import { PopoverAnchor } from '../popover';

type EditorLinkCardProps = { editor: Editor; onEdit: (link: DocLink) => void };

export function EditorLinkCard({ editor, onEdit }: EditorLinkCardProps) {
    const anchor = useEditorState({
        editor,
        // Not the snapshot's editor, which is the one before until a switched-in editor's first transaction.
        selector: () => linkCardAnchor(editor.state, editor.view),
        equalityFn: Object.is,
    });
    if (!anchor) return null;

    // The link as it is when a button is pressed, which a peer may have changed since the card opened.
    const closing = (act: (link: DocLink) => void) => () => {
        const link = linkAt(editor.state, editor.state.selection.from);
        closeLinkCard(editor.view);
        if (link) act(link);
    };
    const opens = webLinkHref(anchor.getAttribute('href') ?? '') !== null;

    return (
        <LinkCard
            anchor={<PopoverAnchor virtualRef={{ current: anchor }} />}
            open={opens ? { label: 'Open link', onOpen: closing(({ href }) => openLink(href)) } : undefined}
            edit={{
                onCopy: closing(({ href }) => copyToClipboard(href, 'Link copied to clipboard')),
                onEdit: closing(onEdit),
                onRemove: () => editor.chain().focus().unsetLink().run(),
            }}
            onClose={() => closeLinkCard(editor.view)}
            // A press on the card would take the focus from the text, and the card goes with it.
            onMouseDown={(event) => event.preventDefault()}
        />
    );
}
