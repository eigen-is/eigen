// Reads the mail filters out of what someone typed into a search, such as `from:anna after:2026-12-01 invoice`, and
// leaves the words to look for. Mail's own search box and the command palette both read their text with it, so a
// filter works the same in both. What isn't a complete filter, such as `from:` alone, stays a word.

import type { SearchFilters } from '@workspace/lib/types/search';
import { isCalendarDay } from '../date';

const FILTER_RE = /(?<!\S)(from|to|after|before|has):(\S+)/giu;

export function parseSearchFilters(input: string): SearchFilters & { q: string } {
    const filters: SearchFilters = {};
    const words = input.replace(FILTER_RE, (typed: string, name: string, value: string) => {
        switch (name.toLowerCase()) {
            case 'from':
                filters.from = value;
                return '';
            case 'to':
                filters.to = value;
                return '';
            case 'has':
                if (value.toLowerCase() !== 'attachment') return typed;
                filters.hasAttachment = true;
                return '';
        }
        const start = startOfDay(value);
        if (start === undefined) return typed;
        if (name.toLowerCase() === 'after') filters.after = start;
        else filters.before = start;
        return '';
    });
    return { ...filters, q: words.trim().replace(/\s+/g, ' ') };
}

// Year first only, since 04/05/2026 is April to some readers and May to others.
function startOfDay(value: string): number | undefined {
    const day = value.replace(/^(\d{4})\/(\d{2})\/(\d{2})$/, '$1-$2-$3');
    if (!isCalendarDay(day)) return undefined;
    // A time without a zone is the reader's own.
    return new Date(`${day}T00:00`).getTime() / 1000;
}
