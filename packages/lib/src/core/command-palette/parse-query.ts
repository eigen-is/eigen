// Reads what is typed into the command palette: a prefix such as `mail:` or `@` names the one source to search, and the
// rest is the search text with its filters.

import type { PaletteScope } from '@workspace/lib/types/command-palette';
import type { SearchFilters } from '@workspace/lib/types/search';
import { parseSearchFilters } from '../search';

const SCOPE_PREFIXES: { prefix: string; scope: PaletteScope }[] = [
    { prefix: 'mail:', scope: 'mail' },
    { prefix: 'file:', scope: 'file' },
    { prefix: 'doc:', scope: 'doc' },
    { prefix: '>', scope: 'actions' },
    { prefix: '@', scope: 'contacts' },
    { prefix: '?', scope: 'help' },
];

export function parseQuery(input: string): SearchFilters & { q: string; scope?: PaletteScope } {
    const typed = input.trimStart();
    const match = SCOPE_PREFIXES.find(({ prefix }) => typed.toLowerCase().startsWith(prefix));
    if (!match) return parseSearchFilters(typed);
    return { scope: match.scope, ...parseSearchFilters(typed.slice(match.prefix.length)) };
}
