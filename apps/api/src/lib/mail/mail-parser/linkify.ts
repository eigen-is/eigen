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
// What else a local part may hold. With one of these inside, an address links only when it is a plain ' or &.
const LOCAL_SYMBOL = "[.!#$%&'’*/=?^`{|}~]";
const LOCAL_PART = `${LOCAL_CHAR}+(?:[.'&]${LOCAL_CHAR}+)*`;
const EMAIL_DOMAIN = String.raw`(?:[${LETTER}\d\-]+\.)+(?:xn--[a-z\d\-]*[a-z\d]|[${LETTER}]{2,})`;
const URL_CHARS = String.raw`[^\s<>"']`;
const DOMAIN = String.raw`(?:[a-z0-9\-]+\.)+[a-z]{2,}`;

// An address is found whole or not at all, since a part of one is somebody else's.
const LINK_RE = new RegExp(
    [
        String.raw`(?<url>(?<![\w@])(?:https?://|mailto:(?:${LOCAL_PART}@)?)${URL_CHARS}+)`,
        String.raw`(?<email>(?=${LOCAL_CHAR})(?<!${LOCAL_CHAR}${LOCAL_SYMBOL}*|[.@])${LOCAL_PART}@${EMAIL_DOMAIN}(?!\.?-*[${LETTER}\d_]|\.\p{L}))`,
        String.raw`(?<www>(?<![\w@./\-])www\.${DOMAIN}(?::\d+)?(?:[/?#]${URL_CHARS}*)?)`,
        String.raw`(?<handle>(?<![\p{L}\p{M}\w@])@[a-z0-9_][a-z0-9._\-]*[a-z0-9](?![${LETTER}\d_]))`,
    ].join('|'),
    'giu',
);

const TRAILING_PUNCTUATION = new Set(['.', ',', ':', ';', '!', '?']);
const BRACKETS = ['()', '[]', '{}'];

export function findLinks(text: string): TextLink[] {
    const links: TextLink[] = [];
    for (const match of text.matchAll(LINK_RE)) {
        const { email, www, handle } = match.groups ?? {};
        if (email && !validateEmailAddress(email)) continue;
        const linked = trimTrailing(match[0]);
        let href = linked; // http(s):// and mailto: link as written
        if (email) href = `mailto:${linked}`;
        else if (www) href = `http://${linked}`;
        else if (handle) href = `https://bsky.app/profile/${linked.slice(1)}`;
        links.push({ start: match.index, end: match.index + linked.length, href });
    }
    return links;
}

// Sentence punctuation after a URL is not part of it, nor is a closing bracket that has no opener inside it.
function trimTrailing(text: string): string {
    // Per closing bracket, how many have no opener. Only closers and punctuation are dropped, so one count is enough.
    const unopened = new Map(
        BRACKETS.map(([opener = '', closer = '']) => [closer, count(text, closer) - count(text, opener)]),
    );
    let end = text.length;
    while (end > 0) {
        const last = text[end - 1] ?? '';
        const surplus = unopened.get(last);
        if (surplus !== undefined) {
            if (surplus <= 0) break;
            unopened.set(last, surplus - 1);
        } else if (!TRAILING_PUNCTUATION.has(last)) break;
        end--;
    }
    return text.slice(0, end);
}

function count(text: string, char: string): number {
    return text.split(char).length - 1;
}
