// The search shapes the API and the apps share: what one search asks, such as its words, sources and mail filters,
// what it answers and a hit from the help center's static index that the command palette also shows. Also how typed
// words are compared with a name: whether they are the whole name of a file, or part of the name of a person or a team.

import type { DrivePath } from './drive';
import { stripEigenExtension } from './drive';
import type { EmailSummary } from './mail';

export const SEARCH_SOURCES = ['mail', 'file'] as const;

export type SearchSource = (typeof SEARCH_SOURCES)[number];

// The most hits of one source a search answers.
export const SEARCH_MAX_RESULTS = 50;

// Whether a search asks for this very file: by its whole name, as stored or as a document shows it, or by its name
// without the extension. Digits alone are no extension, as in "Plan 1.2".
export function exactNameMatch(name: string, query: string): 'exact' | 'exact-stem' | null {
    if (isExactTitle(name, query) || isExactTitle(stripEigenExtension(name), query)) return 'exact';
    return isExactTitle(name.replace(/\.(?!\d+$)[^.\s]+$/, ''), query) ? 'exact-stem' : null;
}

// Whether the title holds the typed words and nothing else. Case, punctuation and accents on Latin letters don't count,
// but a mark on another letter does, since it makes another word: バス is a bus and パス a pass.
export function isExactTitle(title: string, query: string): boolean {
    const wanted = foldWords(query);
    return wanted !== '' && foldWords(title) === wanted;
}

// Whether any of the texts holds the typed one, blind to case and accents, as every list that finds a person or a team
// as you type asks. Unlike in an exact title, an accent on a Greek or Cyrillic letter doesn't count either, since people
// leave those out too, such as Петр for Пётр.
export function textMatcher(typed: string): (...texts: readonly string[]) => boolean {
    const wanted = withoutAccents(typed.trim());
    return (...texts) => texts.some((text) => withoutAccents(text).includes(wanted));
}

// The range holds the accents of European scripts only, so バ and パ stay two letters.
function withoutAccents(text: string): string {
    return text
        .normalize('NFD')
        .replace(/[\u0300-\u036f]+/gu, '')
        .normalize('NFC')
        .toLowerCase();
}

function foldWords(text: string): string {
    return text
        .normalize('NFD')
        .replace(/(\p{Script=Latin})[\u0300-\u036f]+/gu, '$1')
        .normalize('NFC')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
        .trim();
}

export type SearchResponse = {
    mail: EmailSummary[];
    file: DrivePath[];
};

// `excerpt` is trusted build-time HTML with <mark> match highlights; `url` is an absolute /support path.
export type HelpSearchDoc = {
    url: string;
    excerpt: string;
    meta: { title?: string; section?: string };
};

// What narrows a mail search beside its words. The times are Unix seconds: `after` is the first one that matches,
// `before` the first one that no longer does.
export type SearchFilters = {
    from?: string;
    to?: string;
    after?: number;
    before?: number;
    hasAttachment?: boolean;
};

export type SearchQuery = SearchFilters & {
    ownerId: string;
    q: string;
    sources?: SearchSource[];
    mailbox?: string;
    limit?: number;
    // '1' fans the file source out over the caller's team drives server-side.
    teams?: string;
};
