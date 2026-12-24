// The palette's recent files, from the same cached list as Drive's Recent page. The empty box lists the newest few;
// typed text keeps a few whose title matches, an exact name first, ranked above every search hit, so a file opened
// lately is the Top hit before the search answers. The open document, as the selection, is left out.

import type { CommandContext, PaletteResult } from '@workspace/lib/types/command-palette';
import { isExactName } from '@workspace/lib/types/search';
import { partition } from 'es-toolkit';
import { useMemo } from 'react';
import { useRecentPaths } from '../../drive/hooks/use-recent-paths';
import { parseQuery } from '../parse-query';
import { fileMatchQuality } from '../rank';
import { fileToResult } from './file-search';

const RECENT_LIMIT = 5;
// Leaves Files room for search hits, since a short query matches many recent titles.
const RECENT_MATCH_LIMIT = 3;

export function useRecentFileResults(ctx: CommandContext, input: string): PaletteResult[] {
    const { data } = useRecentPaths();
    const { q } = parseQuery(input);

    return useMemo(() => {
        if (!data) return [];
        const selected = new Set(ctx.selection?.items.map((item) => item.id));
        const paths = data.filter((path) => !selected.has(path.id));
        if (!q) return paths.slice(0, RECENT_LIMIT).map((path, i) => fileToResult(path, q, 'recent', -i));
        const matching = paths.filter((path) => fileMatchQuality(q, path.name));
        const [exact, others] = partition(matching, (path) => isExactName(path.name, q));
        return [...exact, ...others].slice(0, RECENT_MATCH_LIMIT).map((path) => fileToResult(path, q, 'file', 1));
    }, [data, ctx.selection, q]);
}
