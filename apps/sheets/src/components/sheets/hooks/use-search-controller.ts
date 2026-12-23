// The sheets editor's side of in-document search: it turns the Workbook's search, reveal and replace into the
// shared search controller that callers such as the find bar and the command palette drive. A match id names its
// cell, so every call works from the id alone.

import type { DocSearchController, DocSearchMatch } from '@workspace/lib/types/doc-search';
import type { SearchResult, WorkbookInstance } from '@workspace/sheet';
import type { Book } from '@workspace/sheet/engine';
import type { RefObject } from 'react';
import { useMemo } from 'react';

// The controller keeps no state, since the command palette searches between the find bar's calls: an id names its cell
// and replace is handed the query. Each change gives a new book and so a new controller, and an open search runs again.
export function useSheetSearchController(
    workbookRef: RefObject<WorkbookInstance | null>,
    book: Book | null,
    canWrite: boolean,
): DocSearchController {
    // The React Compiler drops the book, which only the memo's list names, and so never searches again.
    'use no memo';

    return useMemo<DocSearchController>(() => {
        // A new controller per book makes the provider search again.
        void book;
        const toMatches = (results: readonly SearchResult[]): DocSearchMatch[] => results.map(toDocMatch);

        return {
            search(query, opts) {
                return toMatches(workbookRef.current?.searchAll(query, opts) ?? []);
            },
            highlightAll(found) {
                const cells = found.flatMap((m) => cellOf(m.id) ?? []);
                workbookRef.current?.setSearchHighlights(cells);
            },
            reveal(id) {
                const m = cellOf(id);
                if (m) workbookRef.current?.revealSearchMatch(m);
            },

            canReplace: canWrite,

            // Each returns the matches the edit leaves, which the find bar takes as they are. The Workbook checks the
            // cell against the query again and writes only where the person may edit, so a stale id writes nothing.
            replace(matchId, query, replacement, opts, preserveCase) {
                const workbook = workbookRef.current;
                if (!workbook) return [];
                const cell = cellOf(matchId);
                if (!cell) return toMatches(workbook.searchAll(query, opts));
                return toMatches(workbook.replace(cell, query, replacement, opts, preserveCase));
            },
            replaceAll(query, replacement, opts, preserveCase) {
                const workbook = workbookRef.current;
                if (!workbook) return { replaced: 0, matches: [] };
                const { replaced, matches } = workbook.replaceAll(query, replacement, opts, preserveCase);
                return { replaced, matches: toMatches(matches) };
            },
        };
    }, [workbookRef, book, canWrite]);
}

function toDocMatch(m: SearchResult): DocSearchMatch {
    return { id: `${m.sheetId}:${m.r}:${m.c}`, label: m.value, context: `${m.sheetName} · ${m.cellPosition}` };
}

// The cell an id names. It parses from the right, because a sheet id may itself hold a ':'. A malformed id gives null,
// since the search contract asks every call to tolerate a bad id and never throw. An id of a cell that changed since
// is well formed, and the Workbook then does nothing with it.
function cellOf(id: string): { sheetId: string; r: number; c: number } | null {
    const parts = id.split(':');
    if (parts.length < 3) return null;
    const c = Number(parts.pop());
    const r = Number(parts.pop());
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0) return null;
    return { sheetId: parts.join(':'), r, c };
}
