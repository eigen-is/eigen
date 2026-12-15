// Finds the links in plain text and answers with their positions, so each caller builds its own markup. A plain-text
// mail takes all of them: http, https and mailto addresses, www. hosts, bare email addresses and Bluesky handles.
// Other text, such as a chat message or an event's description, takes web addresses alone. A bare `example.com` stays
// text, because guessing it takes a list of every top-level domain and still links plain words.

import { validateEmailAddress } from './email';

type TextLink = { start: number; end: number; href: string };

const WEB_START_RE = /https?:\/\//gi;
// A www. inside a host or an email address starts nothing.
const LINK_START_RE = /https?:\/\/|mailto:|(?<![\w@.-])www\./gi;
const URL_END = /[\s<>"']/;
const CLOSER_OF = new Map([
    ['(', ')'],
    ['[', ']'],
    ['{', '}'],
]);
const CLOSERS = new Set(CLOSER_OF.values());
const TRAILING_PUNCTUATION = new Set(['.', ',', ':', ';', '!', '?']);

// The letters of scripts that put spaces between words, combining accents included. In Chinese or Japanese text the
// letters beside an address are the sentence around it.
const LETTER = String.raw`\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{M}`;
// What a local part may hold. A / | = or ? may stand there too, but in text it separates one address from the next.
const LOCAL_CHAR = `${LETTER}\\d.!#$%&'*+^_\`~\\-`;
// Text is read in words of these and of quotes, since a part of an address is somebody else's mailbox.
const WORD_RE = new RegExp(`[${LOCAL_CHAR}@’"]+`, 'gu');
const WORD_EDGE = new Set('.!\'’"*`');
// A handle is an address without its local part.
const ADDRESS_RE = new RegExp(
    String.raw`^([${LOCAL_CHAR}]+)?@(?:[${LETTER}\d-]+\.)+(?:xn--[a-z\d-]+|[${LETTER}]{2,})$`,
    'iu',
);

export function findLinks(text: string): TextLink[] {
    const links: TextLink[] = [];
    let at = 0;
    for (const url of urls(text, LINK_START_RE)) {
        addAddresses(links, text, at, url.start);
        links.push(url);
        at = url.end;
    }
    addAddresses(links, text, at, text.length);
    return links;
}

// The text of each link is its href.
export function findWebLinks(text: string): TextLink[] {
    return urls(text, WEB_START_RE);
}

function urls(text: string, starts: RegExp): TextLink[] {
    const links: TextLink[] = [];
    let end = 0;
    for (const { index: start, 0: scheme } of text.matchAll(starts)) {
        if (start < end) continue; // inside the address before it
        const from = start + scheme.length;
        end = urlEnd(text, from);
        if (end === from) continue;
        const written = text.slice(start, end);
        const kind = scheme.toLowerCase();
        if (kind === 'mailto:' && !validateEmailAddress(text.slice(from, end).replace(/\?.*/s, ''))) continue;
        links.push({ start, end, href: kind === 'www.' ? `http://${written}` : written });
    }
    return links;
}

// A URL ends before a closing bracket it did not open, and sentence punctuation at its end is not part of it.
function urlEnd(text: string, from: number): number {
    const unclosed = new Map<string, number>();
    let end = from;
    for (; end < text.length; end++) {
        const char = text.charAt(end);
        if (URL_END.test(char)) break;
        const closer = CLOSER_OF.get(char);
        if (closer) unclosed.set(closer, (unclosed.get(closer) ?? 0) + 1);
        else if (CLOSERS.has(char)) {
            const open = unclosed.get(char) ?? 0;
            if (open === 0) break;
            unclosed.set(char, open - 1);
        }
    }
    while (end > from && TRAILING_PUNCTUATION.has(text.charAt(end - 1))) end--;
    return end;
}

// An email address or a handle links only as a whole word, without the quotes, emphasis or full stop around it.
function addAddresses(links: TextLink[], text: string, from: number, to: number) {
    for (const { index, 0: word } of text.slice(from, to).matchAll(WORD_RE)) {
        let start = 0;
        let end = word.length;
        while (WORD_EDGE.has(word.charAt(start))) start++;
        while (end > start && WORD_EDGE.has(word.charAt(end - 1))) end--;
        const address = word.slice(start, end);
        const match = ADDRESS_RE.exec(address);
        if (!match || (match[1] && !validateEmailAddress(address))) continue;
        const href = match[1] ? `mailto:${address}` : `https://bsky.app/profile/${address.slice(1)}`;
        links.push({ start: from + index + start, end: from + index + end, href });
    }
}
