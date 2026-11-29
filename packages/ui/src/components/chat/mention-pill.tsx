// A person mentioned in a message, drawn in the message box as one unit that shows their name. It holds their
// reference, and the stored text holds a mention token for it where the pill sits. It is a module of its own because it
// loads TipTap, and the text helpers a page that only reads messages uses must not.

import type { NodeViewProps } from '@tiptap/react';
import { mergeAttributes, Node, NodeViewWrapper, ReactNodeViewRenderer } from '@tiptap/react';
import { formatMention } from '@workspace/lib/validation';
import { UserNameCard } from '../user/user-name-card';
import { MENTION_PILL } from './message-text';

export const MentionPill = Node.create({
    name: MENTION_PILL,

    group: 'inline',

    inline: true,

    atom: true,

    addAttributes() {
        return {
            ref: {
                default: '',
                parseHTML: (element: HTMLElement) => element.getAttribute('data-ref') ?? '',
                renderHTML: (attributes: Record<string, unknown>) => ({ 'data-ref': attributes['ref'] }),
            },
            label: {
                default: '',
                parseHTML: (element: HTMLElement) => element.textContent ?? '',
                renderHTML: () => ({}),
            },
        };
    },

    // TipTap's stock mention, pasted from another app, has the same type but no reference, so it stays text.
    parseHTML() {
        return [{ tag: 'span[data-type="mention"][data-ref]' }];
    },

    renderHTML({ node, HTMLAttributes }) {
        return ['span', mergeAttributes({ 'data-type': 'mention' }, HTMLAttributes), node.attrs.label];
    },

    // A copy out of the box says who it names, and one with no name keeps the token, so a paste brings the pill back.
    renderText({ node }) {
        return node.attrs.label ? `@${node.attrs.label}` : formatMention(node.attrs.ref);
    },

    addNodeView() {
        return ReactNodeViewRenderer(MentionPillView);
    },
});

function MentionPillView({ node }: NodeViewProps) {
    return (
        <NodeViewWrapper as="span" className="rounded bg-primary/10 px-0.5 text-primary">
            <UserNameCard reference={node.attrs.ref} className="font-medium" />
        </NodeViewWrapper>
    );
}
