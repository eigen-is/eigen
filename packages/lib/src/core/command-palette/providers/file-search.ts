// The palette's file source: it searches the user's own drives and their teams' for what is typed, and a hit opens the
// file in its app or in the preview. Recent files use the same row.

import { getDriveItemUrl } from '@workspace/lib/api';
import type { CommandContext, PaletteResult, PaletteScope } from '@workspace/lib/types/command-palette';
import type { DrivePath } from '@workspace/lib/types/drive';
import { isCollabType, stripEigenExtension } from '@workspace/lib/types/drive';
import { useMemo } from 'react';
import { getFilePresentation } from '../../file-presentation';
import { useSearchQuery } from '../../search';
import { useDebouncedValue } from '../../use-debounced-value';
import { parseQuery } from '../parse-query';

// Short enough that nobody notices the wait, long enough to take a fast typing burst as one search.
const FILE_SEARCH_DEBOUNCE_MS = 150;

export function useFileSearchResults(
    ctx: CommandContext,
    input: string,
    scope: PaletteScope | undefined,
): {
    results: PaletteResult[];
    isPending: boolean;
} {
    const debouncedInput = useDebouncedValue(input, FILE_SEARCH_DEBOUNCE_MS);
    const parsed = parseQuery(debouncedInput);

    const scopeBlocks = !!scope && scope !== 'file';
    const { data, isFetching } = useSearchQuery({
        ownerId: ctx.ownerId,
        q: parsed.q,
        sources: ['file'],
        limit: 6,
        teams: '1',
        enabled: !scopeBlocks,
    });

    const results = useMemo<PaletteResult[]>(
        () => (data ? data.file.map((path, i) => fileToResult(path, parsed.q, 'file', -i)) : []),
        [data, parsed.q],
    );

    const isDebouncing = input.trim().length > 0 && input !== debouncedInput;
    return { results, isPending: !scopeBlocks && (isFetching || isDebouncing) };
}

// The URL carries the query, so the opened document's find bar lands on the matches. Only the collab editors read it.
export function fileToResult(path: DrivePath, q: string, group: 'file' | 'recent', rank: number): PaletteResult {
    const carryQ = q && isCollabType(path.type) ? encodeURIComponent(q) : '';
    return {
        kind: 'file',
        id: `file.${path.id}`,
        title: stripEigenExtension(path.name),
        icon: getFilePresentation(path.mimeType, path.type, path.name).icon,
        group,
        rank,
        payload: path,
        run: (rctx) => {
            const url = getDriveItemUrl(path);
            if (!url) {
                rctx.openPreview(path);
                return;
            }
            rctx.navigate(carryQ ? `${url}${url.includes('?') ? '&' : '?'}q=${carryQ}` : url);
        },
    };
}
