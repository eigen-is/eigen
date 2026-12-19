// Find in a doc, as the editor paints it: SearchHighlight, which the doc editor installs, owns prosemirror-search's
// query and match decorations, plus a one-shot flash on a match the command palette jumps to while the find bar is
// closed. The find controller beside it turns the bar's options into a query here.

import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { DocSearchOptions } from '@workspace/lib/types/doc-search';
import { SearchQuery, search } from 'prosemirror-search';

type FlashRange = { from: number; to: number } | null;

// With the bar closed no query is installed and an unfocused editor hides its selection, so a reveal needs its own mark.
export const searchFlashKey = new PluginKey<FlashRange>('searchFlash');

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

    addProseMirrorPlugins() {
        return [
            // It paints every match and the active one itself, so a second plugin painting them would darken each twice.
            search(),
            new Plugin<FlashRange>({
                key: searchFlashKey,
                state: {
                    init: () => null,
                    apply: (tr, value) => {
                        const meta: FlashRange | undefined = tr.getMeta(searchFlashKey);
                        if (meta !== undefined) return meta;
                        if (!value) return value;
                        return { from: tr.mapping.map(value.from), to: tr.mapping.map(value.to) };
                    },
                },
                props: {
                    decorations: (state) => {
                        const flash = searchFlashKey.getState(state);
                        if (!flash || flash.from === flash.to) return DecorationSet.empty;
                        return DecorationSet.create(state.doc, [
                            Decoration.inline(flash.from, flash.to, { class: 'search-flash-match' }),
                        ]);
                    },
                },
            }),
        ];
    },
});
