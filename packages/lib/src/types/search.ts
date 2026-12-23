// The search shapes the API and the apps share: what one search asks, such as its words, sources and mail filters,
// what it answers, and a hit from the help center's static index that the command palette also shows.

import type { DrivePath } from './drive';
import type { EmailSummary } from './mail';

export const SEARCH_SOURCES = ['mail', 'file'] as const;

export type SearchSource = (typeof SEARCH_SOURCES)[number];

// The most hits of one source a search answers.
export const SEARCH_MAX_RESULTS = 50;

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
