// Find and replace over Drive's CodeMirror editor: the controller the find bar and the command palette drive. It
// matches the plain text with the shared buildSearchRegex, so a text file finds what a doc would, paints the matches
// with the find bar's shared classes, and marks the active one by selecting it.

import { EditorSelection, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import { applyPreserveCase, buildSearchRegex } from '@workspace/lib/doc-search';
import type { DocSearchController, DocSearchMatch } from '@workspace/lib/types/doc-search';
import { useEffect, useMemo, useState } from 'react';

const REPUBLISH_INTERVAL_MS = 300;
const SNIPPET = 24;

type MatchRange = { from: number; to: number };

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

// A match id is `from:to`, and an edit since the search can leave it out of range.
function rangeOf(view: EditorView, id: string): MatchRange | null {
    const [from, to] = id.split(':').map(Number);
    if (!Number.isInteger(from) || !Number.isInteger(to)) return null;
    if (from < 0 || to <= from || to > view.state.doc.length) return null;
    return { from, to };
}

function findMatches(view: EditorView, regex: RegExp): DocSearchMatch[] {
    const text = view.state.doc.toString();
    const out: DocSearchMatch[] = [];
    regex.lastIndex = 0;
    for (let m = regex.exec(text); m !== null; m = regex.exec(text)) {
        if (m[0] === '') {
            regex.lastIndex += 1;
            continue;
        }
        const from = m.index;
        const to = from + m[0].length;
        const line = view.state.doc.lineAt(from);
        const start = from - line.from;
        const end = Math.min(to - line.from, line.length);
        const context =
            (start > SNIPPET ? '…' : '') +
            line.text.slice(Math.max(0, start - SNIPPET), Math.min(line.length, end + SNIPPET)) +
            (end + SNIPPET < line.length ? '…' : '');
        out.push({ id: `${from}:${to}`, label: m[0], context: context.trim() });
    }
    return out;
}

export function useCodeMirrorSearchController(view: EditorView | null, canWrite: boolean): DocSearchController {
    const [docVersion, setDocVersion] = useState(0);

    // Appended, because the editor creates the view before this hook sees it.
    useEffect(() => {
        if (!view) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let dirty = false;
        const tick = () => {
            if (!dirty) {
                timer = undefined;
                return;
            }
            dirty = false;
            setDocVersion((v) => v + 1);
            timer = setTimeout(tick, REPUBLISH_INTERVAL_MS);
        };
        const listener = EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            dirty = true;
            timer ??= setTimeout(tick, REPUBLISH_INTERVAL_MS);
        });
        view.dispatch({ effects: StateEffect.appendConfig.of([matchField, matchDecorations, listener]) });
        return () => clearTimeout(timer);
    }, [view]);

    return useMemo<DocSearchController>(() => {
        // A new controller per republish makes the provider search again.
        void docVersion;

        return {
            search(query, opts) {
                if (!view || query === '') return [];
                const regex = buildSearchRegex(query, opts);
                if (!regex) return [];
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
                if (!view) return;
                const range = rangeOf(view, matchId);
                if (!range) return;
                view.dispatch({
                    selection: EditorSelection.single(range.from, range.to),
                    effects: EditorView.scrollIntoView(range.from, { y: 'center' }),
                });
            },

            canReplace: canWrite,

            replace(matchId, query, replacement, opts, preserveCase) {
                if (!view || query === '') return [];
                const regex = buildSearchRegex(query, opts);
                if (!regex) return [];
                const before = findMatches(view, regex);
                if (!canWrite || !before.some((m) => m.id === matchId)) return before;
                const [from, to] = matchId.split(':').map(Number);
                const matched = view.state.doc.sliceString(from, to);
                view.dispatch({
                    changes: { from, to, insert: preserveCase ? applyPreserveCase(matched, replacement) : replacement },
                });
                return findMatches(view, regex);
            },

            // One transaction, so one undo step. CodeMirror maps the change set's ranges itself.
            replaceAll(query, replacement, opts, preserveCase) {
                if (!view || query === '') return { replaced: 0, matches: [] };
                const regex = buildSearchRegex(query, opts);
                if (!regex) return { replaced: 0, matches: [] };
                const before = findMatches(view, regex);
                if (!canWrite || before.length === 0) return { replaced: 0, matches: before };
                const changes = before.map((m) => {
                    const [from, to] = m.id.split(':').map(Number);
                    const matched = view.state.doc.sliceString(from, to);
                    return { from, to, insert: preserveCase ? applyPreserveCase(matched, replacement) : replacement };
                });
                view.dispatch({ changes });
                return { replaced: before.length, matches: findMatches(view, regex) };
            },
        };
    }, [view, canWrite, docVersion]);
}
