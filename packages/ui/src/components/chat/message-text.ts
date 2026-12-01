// A chat message is stored as plain text: its lines split by \n, and a person mentioned as a mention token. The message
// box holds it as a document of one paragraph, a hard break per line and a pill per token. These two functions convert
// between the two, for a message being edited or put back and for every send. Only a token becomes a pill, so an
// address stays the text it was typed as. The document is built as JSON, never as HTML, so text such as <b> or &amp;
// stays as it was typed.

import type { JSONContent } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { RoomMember } from '@workspace/lib/types/chat';
import type { Reference } from '@workspace/lib/types/owner';
import { findMentions, formatMention } from '@workspace/lib/validation';

// The pill node's name, here so that reading a message needs no editor.
export const MENTION_PILL = 'mention';

// The label is what a copy of the pill says. A person no longer in the chat has none here.
export function mentionPill(ref: Reference, members: readonly RoomMember[]): JSONContent {
    return { type: MENTION_PILL, attrs: { ref, label: members.find((m) => m.ref === ref)?.displayName ?? '' } };
}

export function messageToDoc(text: string, members: readonly RoomMember[]): JSONContent {
    const content: JSONContent[] = [];
    for (const [index, line] of text.split('\n').entries()) {
        if (index > 0) content.push({ type: 'hardBreak' });
        let end = 0;
        for (const mention of findMentions(line)) {
            if (mention.start > end) content.push({ type: 'text', text: line.slice(end, mention.start) });
            content.push(mentionPill(mention.ref, members));
            end = mention.end;
        }
        if (end < line.length) content.push({ type: 'text', text: line.slice(end) });
    }
    return { type: 'doc', content: [{ type: 'paragraph', content }] };
}

// The text as it is stored, untrimmed. A token has its own edges, so text typed against a pill stays as it is.
export function docToMessage(doc: ProseMirrorNode): string {
    let text = '';
    doc.forEach((paragraph, _offset, index) => {
        if (index > 0) text += '\n';
        paragraph.forEach((node) => {
            if (node.type.name === MENTION_PILL) text += formatMention(node.attrs.ref);
            else text += node.isText ? node.textContent : '\n';
        });
    });
    return text;
}
