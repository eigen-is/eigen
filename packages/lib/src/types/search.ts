// The search shapes the API and the apps share: what one search asks, such as its words, sources and mail filters,
// what it answers, how a name and the typed words are compared, and a hit from the help center's static index that the
// command palette also shows.

import type { DrivePath } from './drive';
import type { EmailSummary } from './mail';

export const SEARCH_SOURCES = ['mail', 'file'] as const;

export type SearchSource = (typeof SEARCH_SOURCES)[number];

// The most hits of one source a search answers.
export const SEARCH_MAX_RESULTS = 50;

// Whether a search asks for this very file. The extension may be left out, but digits alone are part of the name, as in
// "Plan 1.2".
export function isExactName(name: string, query: string): boolean {
    return isExactTitle(name, query) || isExactTitle(name.replace(/\.(?!\d+$)[^.\s]+$/, ''), query);
}

// Whether the title holds the typed words and nothing else. Case, punctuation and accents on Latin letters don't count,
// but a mark on another letter does, since it makes another word: バス is a bus and パス a pass.
export function isExactTitle(title: string, query: string): boolean {
    const wanted = foldWords(query);
    return wanted !== '' && foldWords(title) === wanted;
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
