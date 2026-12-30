// A person mentioned in a chat message is a token in its text: `<@` and their reference and `>`, such as a member's
// id or a guest's address. The message box's pill writes one, and every reader of message text finds them here, such
// as the server's mention notices, the search text and the browser's previews, so none of them takes an address in
// the text for a person. It names nobody itself: a caller that shows a token as text hands in the names.

import type { Reference } from '../types/owner';
import { parseReference } from '../types/owner';
import { truncateText } from './text';

// An address may hold < and >, so the inside of a token holds neither, nor a space, or a guest's token would read
// two ways.
const TOKEN_PATTERN = /<@([^\s<>]+)>/g;

// A member's token is 35 characters, so three would fill a notification with nothing a person reads. A cut can't
// count the name without a lookup, so it counts every token as this many.
const TOKEN_WEIGHT = 10;

type Mention = { start: number; end: number; ref: Reference };

export function formatMention(ref: Reference): string {
    return `<@${ref}>`;
}

// A token of no reference at all stays text. Which references a message may name is the server's to check.
export function findMentions(text: string): Mention[] {
    const mentions: Mention[] = [];
    for (const match of text.matchAll(TOKEN_PATTERN)) {
        const parsed = parseReference(match[1]);
        if (parsed) mentions.push({ start: match.index, end: match.index + match[0].length, ref: parsed.ref });
    }
    return mentions;
}

// The person a text names when it is one token and nothing else, such as the target of a whisper.
export function readMention(text: string): Reference | null {
    const [mention] = findMentions(text);
    return mention?.start === 0 && mention.end === text.length ? mention.ref : null;
}

export function mentionsAsText(text: string, nameOf: (ref: Reference) => string): string {
    let out = '';
    let at = 0;
    for (const mention of findMentions(text)) {
        out += `${text.slice(at, mention.start)}@${nameOf(mention.ref)}`;
        at = mention.end;
    }
    return out + text.slice(at);
}

// At most max characters of the text, a token counted as TOKEN_WEIGHT and kept whole or left out, and … after a cut.
export function cutOnTokenEdge(text: string, max: number): string {
    let length = 0;
    let at = 0;
    for (const mention of findMentions(text)) {
        const plain = mention.start - at;
        if (length + plain >= max) break;
        length += plain;
        if (length + TOKEN_WEIGHT > max) return `${text.slice(0, mention.start)}…`;
        length += TOKEN_WEIGHT;
        at = mention.end;
    }
    const cut = truncateText(text, at + max - length);
    return cut === text ? text : `${cut}…`;
}
