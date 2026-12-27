// The right-click rows of a link in the Docs body, which the editor's selection menu shows in MenuSections' groups: open,
// copy, edit and remove, as the sheet's link card offers them. A right-click on a link opens the menu even with no
// selection, which would otherwise leave the browser's own menu.

import type { Editor } from '@tiptap/react';
import { copyToClipboard } from '@workspace/lib/clipboard';
import { webLinkHref } from '@workspace/lib/validation';
import type { MenuSectionsProps } from '@workspace/ui/components/context-menu';
import { DropdownMenuItem } from '@workspace/ui/components/dropdown-menu';
import { Copy, ExternalLink, Pencil, Unlink } from 'lucide-react';
import type { DocLink } from './link-at';
import { linkAt } from './link-at';

// The address of the link under the pointer, with the selection put on that link. One that holds the pointer, `held`,
// stays if the menu's rows find the link in it. A caret goes inside the link, as one at its start would leave it when a
// peer types there.
export function selectPressedLink(editor: Editor, event: MouseEvent, held: boolean): string | null {
    const anchor = event.target instanceof Element && event.target.closest('a');
    const link = anchor && linkAt(editor, editor.view.posAtDOM(anchor, 0));
    if (!link) return null;
    if (!held || editor.state.selection.empty || selectedLink(editor, link.href)?.from !== link.from) {
        editor.commands.setTextSelection(link.from + 1);
    }
    return link.href;
}

// The link to `href` the caret is on, or the first one in a wider selection.
function selectedLink(editor: Editor, href: string): DocLink | null {
    const { from, to } = editor.state.selection;
    let link = linkAt(editor, from);
    editor.state.doc.nodesBetween(from, to, (node, pos) => {
        if (link?.href !== href && node.isText) link = linkAt(editor, pos);
    });
    return link?.href === href ? link : null;
}

// The menu opens with the pressed link in the selection, which stays on it through a peer's edit, so a row looks there
// when it is picked. Edit link puts the caret inside the link, where the dialog finds it.
export function linkMenuSections(editor: Editor, href: string, onEdit: () => void): MenuSectionsProps {
    const opens = webLinkHref(href);
    const edit = () => {
        const link = selectedLink(editor, href);
        if (!link) return;
        editor.commands.setTextSelection(link.from + 1);
        onEdit();
    };
    const remove = () => {
        const link = selectedLink(editor, href);
        if (link) editor.chain().focus().setTextSelection(link).unsetLink().run();
    };
    return {
        open: opens && (
            <DropdownMenuItem onClick={() => window.open(opens, '_blank', 'noopener,noreferrer')}>
                <ExternalLink className="h-4 w-4" /> Open link
            </DropdownMenuItem>
        ),
        clipboard: (
            <DropdownMenuItem onClick={() => copyToClipboard(href, 'Link copied to clipboard')}>
                <Copy className="h-4 w-4" /> Copy link
            </DropdownMenuItem>
        ),
        organize: (
            <>
                <DropdownMenuItem onClick={edit}>
                    <Pencil className="h-4 w-4" /> Edit link
                </DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onClick={remove}>
                    <Unlink className="h-4 w-4" /> Remove link
                </DropdownMenuItem>
            </>
        ),
    };
}
