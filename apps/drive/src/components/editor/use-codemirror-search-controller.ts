// Find and replace over Drive's CodeMirror editor: the controller the find bar and the command palette drive, and the
// extension the editor creates its view with, which paints the matches and tells the controller the text changed. It
// matches the plain text with the shared buildSearchRegex, so a text file finds what a doc would, paints the matches
// with the find bar's shared classes, and marks the active one by selecting it.

import type { Extension } from '@codemirror/state';
import { EditorSelection, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import { applyPreserveCase, buildSearchRegex, matchContext, republishThrottle } from '@workspace/lib/doc-search';
import type { DocSearchController, DocSearchMatch } from '@workspace/lib/types/doc-search';
import { useEffect, useMemo, useState } from 'react';

type MatchRange = { from: number; to: number };

export function useCodeMirrorSearchController(view: EditorView | null): {
    controller: DocSearchController;
    extension: Extension;
} {
    const [docVersion, setDocVersion] = useState(0);
    const [republish] = useState(() => republishThrottle(() => setDocVersion((v) => v + 1)));
    const [extension] = useState(() => [
        matchField,
        matchDecorations,
        EditorView.updateListener.of((update) => {
            if (update.docChanged) republish.changed();
        }),
    ]);
    useEffect(() => republish.cancel, [republish]);

    const controller = useMemo<DocSearchController>(() => {
        // A new controller per republish makes the provider search again.
        void docVersion;

        return {
            search(query, opts) {
                const regex = buildSearchRegex(query, opts);
                if (!view || !regex) return [];
                return findMatches(view, regex);
            },

            highlightAll(matches) {
                if (!view) return;
                const ranges: MatchRange[] = [];
                for (const match of matches) {
                    const range = rangeOf(view, match.id);
                    if (range) ranges.push(range);
                }
                view.dispatch({ effects: setMatchesEffect.of(ranges) });
            },

            reveal(matchId) {
                const range = view && rangeOf(view, matchId);
                if (!view || !range) return;
                view.dispatch({
                    selection: EditorSelection.single(range.from, range.to),
                    effects: EditorView.scrollIntoView(range.from, { y: 'center' }),
                });
            },

            canReplace: true,

            replace(matchId, query, replacement, opts, preserveCase) {
                const regex = buildSearchRegex(query, opts);
                if (!view || !regex) return [];
                const range = findRanges(view, regex).find((r) => idOf(r) === matchId);
                if (range) view.dispatch({ changes: replacing(view, range, replacement, preserveCase) });
                return findMatches(view, regex);
            },

            // One transaction, so one undo step. CodeMirror maps the change set's ranges itself.
            replaceAll(query, replacement, opts, preserveCase) {
                const regex = buildSearchRegex(query, opts);
                if (!view || !regex) return { replaced: 0, matches: [] };
                const ranges = findRanges(view, regex);
                if (ranges.length > 0) {
                    view.dispatch({
                        changes: ranges.map((range) => replacing(view, range, replacement, preserveCase)),
                    });
                }
                return { replaced: ranges.length, matches: findMatches(view, regex) };
            },
        };
    }, [view, docVersion]);

    return { controller, extension };
}

// The active match is the painted range equal to the selection, so stepping needs only a selection change.
const setMatchesEffect = StateEffect.define<MatchRange[]>();

const matchField = StateField.define<MatchRange[]>({
    create: () => [],
    update(value, tr) {
        for (const effect of tr.effects) if (effect.is(setMatchesEffect)) return effect.value;
        if (!tr.docChanged || value.length === 0) return value;
        const mapped: MatchRange[] = [];
        for (const range of value) {
            const from = tr.changes.mapPos(range.from, 1);
            const to = tr.changes.mapPos(range.to, -1);
            if (to > from) mapped.push({ from, to });
        }
        return mapped;
    },
});

const matchDecorations = EditorView.decorations.compute([matchField, 'selection'], (state) => {
    const ranges = state.field(matchField);
    if (ranges.length === 0) return Decoration.none;
    const sel = state.selection.main;
    const builder = new RangeSetBuilder<Decoration>();
    for (const range of ranges) {
        const active = range.from === sel.from && range.to === sel.to;
        builder.add(
            range.from,
            range.to,
            Decoration.mark({ class: active ? 'eigen-search-match-active' : 'eigen-search-match' }),
        );
    }
    return builder.finish();
});

function findMatches(view: EditorView, regex: RegExp): DocSearchMatch[] {
    return findRanges(view, regex).map((range) => {
        const line = view.state.doc.lineAt(range.from);
        const start = range.from - line.from;
        return {
            id: idOf(range),
            label: view.state.sliceDoc(range.from, range.to),
            context: matchContext(line.text, start, start + range.to - range.from),
        };
    });
}

// An empty match, such as one of `a*`, is skipped, as nothing would paint it.
function findRanges(view: EditorView, regex: RegExp): MatchRange[] {
    const text = view.state.doc.toString();
    const ranges: MatchRange[] = [];
    regex.lastIndex = 0;
    for (let m = regex.exec(text); m !== null; m = regex.exec(text)) {
        if (m[0] === '') regex.lastIndex += 1;
        else ranges.push({ from: m.index, to: m.index + m[0].length });
    }
    return ranges;
}

function idOf({ from, to }: MatchRange): string {
    return `${from}:${to}`;
}

// A match id is `from:to`, and an edit since the search can leave it out of range.
function rangeOf(view: EditorView, id: string): MatchRange | null {
    const [from, to] = id.split(':').map(Number);
    if (!Number.isInteger(from) || !Number.isInteger(to)) return null;
    if (from < 0 || to <= from || to > view.state.doc.length) return null;
    return { from, to };
}

function replacing(view: EditorView, range: MatchRange, replacement: string, preserveCase: boolean | undefined) {
    const matched = view.state.sliceDoc(range.from, range.to);
    return { ...range, insert: preserveCase ? applyPreserveCase(matched, replacement) : replacement };
}
