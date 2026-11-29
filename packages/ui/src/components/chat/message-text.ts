// A chat message is stored as plain text: its lines split by \n, and a person mentioned as their bare address. The
// message box holds it as a document of one paragraph, a hard break per line and a pill per person. These two
// functions convert between the two, for a message being edited or put back and for every send. The document is
// built as JSON, never as HTML, so text such as <b> or &amp; stays as it was typed.

import type { JSONContent } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { RoomMember } from '@workspace/lib/types/chat';
import { EMAIL_FIND_REGEX } from '@workspace/lib/validation';

// The pill node's name, here so that reading a message needs no editor.
export const MENTION_PILL = 'mention';

// Only a member's address becomes a pill. Any other address stays text, as it was typed.
export function messageToDoc(text: string, members: readonly RoomMember[]): JSONContent {
    const memberEmails = new Set(members.map((m) => m.email.toLowerCase()));
    const content: JSONContent[] = [];
    for (const [index, line] of text.split('\n').entries()) {
        if (index > 0) content.push({ type: 'hardBreak' });
        let end = 0;
        for (const match of line.matchAll(EMAIL_FIND_REGEX)) {
            if (!memberEmails.has(match[0].toLowerCase())) continue;
            if (match.index > end) content.push({ type: 'text', text: line.slice(end, match.index) });
            content.push({ type: MENTION_PILL, attrs: { email: match[0] } });
            end = match.index + match[0].length;
        }
        if (end < line.length) content.push({ type: 'text', text: line.slice(end) });
    }
    return { type: 'doc', content: [{ type: 'paragraph', content }] };
}

// The text as it is stored, untrimmed. Text typed against a pill would join its address into another one, so a space
// goes between them exactly where the address pattern would read the neighbour as part of it.
export function docToMessage(doc: ProseMirrorNode): string {
    const parts: { text: string; pill: boolean }[] = [];
    doc.forEach((paragraph, _offset, index) => {
        if (index > 0) parts.push({ text: '\n', pill: false });
        paragraph.forEach((node) => {
            const pill = node.type.name === MENTION_PILL;
            parts.push({ text: pill ? node.attrs.email : node.isText ? node.textContent : '\n', pill });
        });
    });
    let text = '';
    for (const [index, { text: part, pill }] of parts.entries()) {
        if (!pill) {
            text += part;
            continue;
        }
        if (!readsAlone(text.slice(-1) + part, part)) text += ' ';
        text += part;
        const after = wordFrom(parts, index + 1);
        if (after && !readsAlone(part + after, part)) text += ' ';
    }
    return text;
}

// An address holds no whitespace, so the text up to the next one is all the pattern can join to a pill.
function wordFrom(parts: readonly { text: string }[], start: number): string {
    let word = '';
    for (let index = start; index < parts.length; index++) {
        const end = parts[index].text.search(/\s/);
        if (end !== -1) return word + parts[index].text.slice(0, end);
        word += parts[index].text;
    }
    return word;
}

// The first address the pattern reads in the text is the pill's own, and no longer.
function readsAlone(text: string, email: string): boolean {
    return text.match(EMAIL_FIND_REGEX)?.[0] === email;
}
