// A person mentioned in a message, drawn in the message box as one unit that shows their name. It stands for their
// bare address, which is what the stored text holds where the pill sits. Only the message box imports this module,
// so a page that only reads messages never loads the editor.

import type { NodeViewProps } from '@tiptap/react';
import { mergeAttributes, Node, NodeViewWrapper, ReactNodeViewRenderer } from '@tiptap/react';
import { UserNameCard } from '../user/user-name-card';

export const MENTION_PILL = 'mention';

export const MentionPill = Node.create({
    name: MENTION_PILL,

    group: 'inline',

    inline: true,

    atom: true,

    addAttributes() {
        return {
            email: {
                default: '',
                parseHTML: (element: HTMLElement) => element.getAttribute('data-email') ?? '',
                renderHTML: (attributes: Record<string, unknown>) => ({ 'data-email': attributes['email'] }),
            },
        };
    },

    // TipTap's stock mention, pasted from another app, has the same type but no address, so it stays text.
    parseHTML() {
        return [{ tag: 'span[data-type="mention"][data-email]' }];
    },

    renderHTML({ node, HTMLAttributes }) {
        return ['span', mergeAttributes({ 'data-type': 'mention' }, HTMLAttributes), node.attrs.email];
    },

    // A copy out of the box carries the address, as a send does.
    renderText({ node }) {
        return node.attrs.email;
    },

    addNodeView() {
        return ReactNodeViewRenderer(MentionPillView);
    },
});

function MentionPillView({ node }: NodeViewProps) {
    const email: string = node.attrs.email;
    return (
        <NodeViewWrapper as="span" aria-label={email} className="rounded bg-primary/10 px-0.5 text-primary">
            <UserNameCard email={email} className="font-medium" />
        </NodeViewWrapper>
    );
}
