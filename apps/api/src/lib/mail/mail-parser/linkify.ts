// Finds the links in plain text for whoever draws it as HTML, such as the mail parser on a plain-text body: http, https
// and mailto addresses, bare email addresses, www. hosts and Bluesky handles. It reads the text once and answers with
// positions, so the caller escapes and builds the markup itself. A bare `example.com` stays text, because guessing it
// takes a list of every top-level domain and still links words that are no address.

import { validateEmailAddress } from '@workspace/lib/validation';

type TextLink = { start: number; end: number; href: string };

// The letters of scripts that put spaces between words, combining accents included. In Chinese or Japanese text the
// letters beside an address are the sentence around it.
const LETTER = String.raw`a-z\u0300-\u036f\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}`;
const LOCAL_CHAR = String.raw`[${LETTER}\d_+\-]`;
// What else a local part may hold. With one of these inside, an address links only when it is a plain ' or &. A | or /
// may stand there too, but in text it separates one address from the next.
const LOCAL_SYMBOL = "[.!#$%&'’*=?^`{}~]";
const LOCAL_PART = `${LOCAL_CHAR}+(?:[.'&]${LOCAL_CHAR}+)*`;
const EMAIL_DOMAIN = String.raw`(?:[${LETTER}\d\-]+\.)+(?:xn--[a-z\d\-]*[a-z\d]|[${LETTER}]{2,})`;
const DOMAIN = String.raw`(?:[a-z0-9\-]+\.)+[a-z]{2,}`;

// An address is found whole or not at all, since a part of one is somebody else's, and underscores on both sides of it
// are emphasis. A URL is found by its start.
const LINK_RE = new RegExp(
    [
        String.raw`(?<url>(?<![\w@])(?:https?://|mailto:(?:${LOCAL_PART}@)?)(?=[^\s<>"']))`,
        String.raw`(?=${LOCAL_CHAR})(?<!${LOCAL_CHAR}${LOCAL_SYMBOL}*|[.@])(?<emphasis>_+(?!_))?(?<email>${LOCAL_PART}@${EMAIL_DOMAIN})\k<emphasis>(?!\.?-*[${LETTER}\d_]|\.\p{L})`,
        String.raw`(?<www>(?<![\w@./\-])www\.${DOMAIN}(?::\d+)?(?<path>[/?#])?)`,
        String.raw`(?<handle>(?<![\p{L}\p{M}\w][."]?|@)@[a-z0-9_][a-z0-9._\-]*[a-z0-9](?![${LETTER}\d_]))`,
    ].join('|'),
    'giu',
);

const URL_END = /[\s<>"']/;
const CLOSER_OF = new Map([
    ['(', ')'],
    ['[', ']'],
    ['{', '}'],
]);
const CLOSERS = new Set(CLOSER_OF.values());
const TRAILING_PUNCTUATION = new Set(['.', ',', ':', ';', '!', '?']);

export function findLinks(text: string): TextLink[] {
    const links: TextLink[] = [];
    let match: RegExpExecArray | null;
    LINK_RE.lastIndex = 0;
    while ((match = LINK_RE.exec(text)) !== null) {
        const { url, emphasis = '', email, www, path, handle } = match.groups ?? {};
        if (email && !validateEmailAddress(email)) continue;
        const start = match.index + emphasis.length;
        const end = url || path ? urlEnd(text, LINK_RE.lastIndex) : LINK_RE.lastIndex - emphasis.length;
        if (url && end <= LINK_RE.lastIndex) continue; // nothing behind the scheme
        const linked = text.slice(start, end);
        let href = linked; // http(s):// and mailto: link as written
        if (email) href = `mailto:${linked}`;
        else if (www) href = `http://${linked}`;
        else if (handle) href = `https://bsky.app/profile/${linked.slice(1)}`;
        links.push({ start, end, href });
        LINK_RE.lastIndex = end;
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
    while (TRAILING_PUNCTUATION.has(text.charAt(end - 1))) end--;
    return end;
}
