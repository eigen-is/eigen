// How well a command palette result fits the typed text. The engine picks the Top hit by how its title matches, recent
// files keep only the titles that match, and the catalog commands are listed by the boost their title and keywords give.

import { stripEigenExtension } from '@workspace/lib/types/drive';
import { exactNameMatch, isExactTitle } from '@workspace/lib/types/search';

type MatchQuality = 'exact' | 'exact-stem' | 'title-prefix' | 'all-tokens-in-title';

export function structuralMatchQuality(query: string, title: string): MatchQuality | null {
    const q = query.trim().toLowerCase();
    if (q.length === 0) return null;
    if (isExactTitle(title, q)) return 'exact';

    const t = title.toLowerCase();
    if (t.startsWith(q)) return 'title-prefix';

    const tokens = q.split(/\s+/);
    return tokens.every((tok) => t.includes(tok)) ? 'all-tokens-in-title' : null;
}

// Judged by the stored name: what follows a dot in the title a document shows is part of its name, not an extension.
export function fileMatchQuality(query: string, name: string): MatchQuality | null {
    return exactNameMatch(name, query) ?? structuralMatchQuality(query, stripEigenExtension(name));
}

export function actionBoosts(query: string, action: { title: string; keywords?: readonly string[] }): number {
    const q = query.trim().toLowerCase();
    if (q.length === 0) return 0;

    const title = action.title.toLowerCase();
    if (title.startsWith(q)) return 100;
    if (title.includes(q)) return 40;
    if (action.keywords?.some((kw) => kw.toLowerCase().includes(q))) return 15;
    return 0;
}
