// Find in a doc, as the editor paints it: SearchHighlight, which the doc editor installs, owns prosemirror-search's
// query and match decorations. The find controller beside it turns the bar's options into a query here.

import { Extension } from '@tiptap/core';
import type { DocSearchOptions } from '@workspace/lib/types/doc-search';
import { SearchQuery, search } from 'prosemirror-search';

// The library matches within one textblock only, which is why the bar has no multiline toggle.
export function buildDocSearchQuery(query: string, opts: DocSearchOptions): SearchQuery {
    return new SearchQuery({
        search: query,
        caseSensitive: opts.matchCase,
        regexp: opts.regex,
        wholeWord: opts.wholeWord,
        literal: !opts.regex,
    });
}

export const SearchHighlight = Extension.create({
    name: 'searchHighlight',

    // It paints every match and the active one itself, so a second plugin painting them would darken each twice.
    addProseMirrorPlugins: () => [search()],
});
