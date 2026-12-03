import { describe, expect, test } from 'bun:test';
import { mapLeaves, mapReferences } from '../../edit/leaves';
import type { Edit, FormulaNode, LineEdit } from '../../text';
import {
    editOf,
    firstPushed,
    GONE,
    GRID_ROWS,
    keptFrom,
    keptSpans,
    mapIndex,
    mapSpan,
    NodeKind,
    parseStored,
    printStored,
    referencesOf,
    sheetEdit,
    transformLines,
} from '../../text';
import { leaf } from '../../text/tree';
import { random, shapes, tree } from './support';

const LINES = 40;

// Up to five spans on forty lines, ascending, no two touching.
function spansOf(pick: (below: number) => number, lines = LINES): [number, number][] {
    const spans: [number, number][] = [];
    for (let first = pick(6); spans.length < 1 + pick(5) && first < lines; ) {
        const last = Math.min(lines - 1, first + pick(4));
        spans.push([first, last]);
        first = last + 2 + pick(5);
    }
    return spans;
}

// The axis after the spans went one by one, deleted from the last or inserted from the first: every line that is
// left by the number it had, and null for a new line.
function axisAfter(insert: boolean, spans: readonly (readonly [number, number])[], lines = LINES): (number | null)[] {
    const axis: (number | null)[] = Array.from({ length: lines }, (_, line) => line);
    for (const [first, last] of insert ? spans : spans.toReversed()) {
        if (insert) axis.splice(first, 0, ...Array.from({ length: last - first + 1 }, () => null));
        else axis.splice(first, last - first + 1);
    }
    return axis.slice(0, lines);
}

function spanAfter(edit: Edit, start: number, end: number): [number, number] | null {
    const into = { start: -5, end: -5 };
    return mapSpan(edit, start, end, into) ? [into.start, into.end] : null;
}

describe('an edit of many spans maps a line as its spans one by one do', () => {
    test('a delete of rows 4 to 6 and row 10: row 11 moves by four, a range over a span shrinks, one inside is gone', () => {
        const edit = editOf(
            false,
            [
                [3, 5],
                [9, 9],
            ],
            GRID_ROWS,
        );
        expect(mapIndex(edit, 10)).toBe(6);
        expect(mapIndex(edit, 2)).toBe(2);
        expect(mapIndex(edit, 4)).toBe(GONE);
        expect(mapIndex(edit, 9)).toBe(GONE);
        expect(mapIndex(edit, 6)).toBe(3);
        expect(spanAfter(edit, 4, 12)).toEqual([3, 8]);
        expect(spanAfter(edit, 2, 9)).toEqual([2, 5]);
        expect(spanAfter(edit, 3, 5)).toBeNull();
        expect(spanAfter(edit, 5, 9)).toEqual([3, 5]);
    });

    test('an insert of rows 4 to 6 and row 10: the spans are the new rows', () => {
        const edit = editOf(
            true,
            [
                [3, 5],
                [9, 9],
            ],
            GRID_ROWS,
        );
        expect([edit.at, edit.before]).toEqual([
            [3, 6],
            [0, 3, 4],
        ]);
        expect(mapIndex(edit, 2)).toBe(2);
        expect(mapIndex(edit, 3)).toBe(6);
        expect(mapIndex(edit, 5)).toBe(8);
        expect(mapIndex(edit, 6)).toBe(10);
        expect(spanAfter(edit, 2, 6)).toEqual([2, 10]);
        expect(spanAfter(edit, 3, 5)).toEqual([6, 8]);
    });

    test.each([20261123, 7, 99])('both maps against the lines spliced one span at a time, seed %d', (seed) => {
        const pick = random(seed);
        let gone = 0;
        let pushed = 0;
        for (let run = 0; run < 1500; run += 1) {
            const insert = pick(2) === 0;
            const spans = spansOf(pick);
            const edit = editOf(insert, spans, LINES);
            const axis = axisAfter(insert, spans);
            const where = `${insert ? 'insert' : 'delete'} ${JSON.stringify(spans)}`;
            const places = (line: number) => axis.indexOf(line);
            for (let line = 0; line < LINES; line += 1) {
                expect(`${where}: ${line} ${mapIndex(edit, line)}`).toBe(`${where}: ${line} ${places(line)}`);
                if (places(line) < 0) gone += 1;
            }
            const first = axis.findIndex((line, place) => line === null && place >= 0);
            const off = Array.from({ length: LINES }, (_, line) => line).find((line) => places(line) < 0);
            if (insert) {
                expect(`${where}: ${firstPushed(edit)}`).toBe(`${where}: ${off ?? LINES}`);
                if (off !== undefined) pushed += 1;
                expect(first).toBeGreaterThanOrEqual(0);
            }
            for (let check = 0; check < 30; check += 1) {
                const start = pick(LINES);
                const end = start + pick(LINES - start);
                // A new line joins the span when the lines on both sides of it belong to it.
                const held: number[] = [];
                axis.forEach((line, place) => {
                    if (line !== null) {
                        if (line >= start && line <= end) held.push(place);
                        return;
                    }
                    const before = axis.slice(0, place).findLast((other) => other !== null);
                    const next = edit.at[spans.findIndex(([from, to]) => place >= from && place <= to)];
                    if (before !== undefined && before !== null && before >= start && next <= end) held.push(place);
                });
                const expected = held.length > 0 ? [held[0], held[held.length - 1]] : null;
                expect(`${where}: ${start}-${end} ${JSON.stringify(spanAfter(edit, start, end))}`).toBe(
                    `${where}: ${start}-${end} ${JSON.stringify(expected)}`,
                );
                // The kept lines side by side: each part is a run of places that held lines of the span.
                const parts = keptSpans(edit, start, end);
                const kept = axis.flatMap((line, place) =>
                    line !== null && line >= start && line <= end ? [place] : [],
                );
                expect(
                    parts.flatMap(([from, to]) => Array.from({ length: to - from + 1 }, (_, i) => from + i)),
                ).toEqual(kept);
                for (const [at, [from]] of parts.entries())
                    if (at > 0) expect(from).toBeGreaterThan(parts[at - 1][1] + 1);
                expect(keptFrom(edit, start) > end || places(keptFrom(edit, start)) >= 0).toBe(true);
            }
        }
        expect(gone).toBeGreaterThan(3000);
        expect(pushed).toBeGreaterThan(300);
    });
});

// One stored reference through the spans one at a time, each as an edit of one span, the host moving along.
function oneByOne(before: FormulaNode, edit: LineEdit, hostSheet: string, host: number): string | null {
    let node = before;
    let line = host;
    for (const span of edit.insert ? edit.spans : edit.spans.toReversed()) {
        const one = sheetEdit({ ...edit, spans: [span] });
        node = transformLines(node, one, hostSheet, line).tree;
        if (hostSheet === edit.sheet) line = mapIndex(one.axis, line);
        if (line === GONE) return null;
    }
    return printStored(node);
}

describe('a formula goes through many spans at once as through its spans one by one', () => {
    const through = (text: string, host: string, edit: LineEdit, hostSheet = 's1') => {
        const before = tree(text, host);
        const row = Number(host.slice(1)) - 1;
        const result = transformLines(before, sheetEdit(edit), hostSheet, row);
        expect(printStored(result.tree)).toBe(oneByOne(before, edit, hostSheet, row) ?? '');
        return printStored(result.tree);
    };
    const rows = (insert: boolean, ...spans: [number, number][]): LineEdit => ({
        insert,
        spans,
        sheet: 's1',
        rows: true,
    });

    test('a reference past two deleted spans moves by both, one between them by the first', () => {
        // Rows 4 to 6 and row 10 deleted, the host on row 20.
        const edit = rows(false, [3, 5], [9, 9]);
        expect(through('=$A$11+$A$8+$A$2', 'C20', edit)).toBe('=R7C1+R5C1+R2C1');
        expect(through('=A11+A8+A2', 'C20', edit)).toBe('=R[-9]C[-2]+R[-11]C[-2]+R[-14]C[-2]');
    });

    test('a range that straddles one span and ends in another shrinks to the rows that stay', () => {
        const edit = rows(false, [3, 5], [9, 9]);
        expect(through('=SUM($A$2:$A$12)', 'C20', edit)).toBe('=SUM(R2C1:R8C1)');
        expect(through('=SUM($A$5:$A$10)', 'C20', edit)).toBe('=SUM(R4C1:R6C1)');
        expect(through('=SUM($A$4:$A$6)+$A$10', 'C20', edit)).toBe('=SUM(#REF!)+#REF!');
    });

    test('rows inserted as two spans push a reference by the spans before it and grow a range around them', () => {
        const edit = rows(true, [3, 5], [9, 9]);
        expect(through('=$A$3+$A$4+$A$7+$A$8', 'C30', edit)).toBe('=R3C1+R7C1+R11C1+R12C1');
        expect(through('=SUM($A$2:$A$9)', 'C30', edit)).toBe('=SUM(R2C1:R13C1)');
    });

    test('a reference off the grid at its host keeps naming the place off the grid, so it never comes back', () => {
        // Three rows above the sheet's top from row 6: the host moves six rows down and the place stays.
        const before = parseStored('=R[-8]C+SUM(R1C:R[-8]C)');
        if ('reason' in before) throw new Error(before.reason);
        const edit = rows(true, [0, 3], [5, 6]);
        const result = printStored(transformLines(before, sheetEdit(edit), 's1', 5).tree);
        expect(result).toBe('=R[-14]C+SUM(R1C:R[-14]C)');
        expect(result).toBe(oneByOne(before, edit, 's1', 5) ?? '');
    });

    test.each([3, 17, 2026])('random formulas, hosts and spans: seed %d', (seed) => {
        const pick = random(seed);
        const write = shapes(pick);
        let changed = 0;
        let broken = 0;
        for (let run = 0; run < 4000; run += 1) {
            const text = write();
            const before = (() => {
                try {
                    return tree(text, 'D12');
                } catch {
                    return null;
                }
            })();
            if (before === null) continue;
            const edit: LineEdit = {
                insert: pick(2) === 0,
                spans: spansOf(pick, 30),
                sheet: ['s1', 's1', 's2'][pick(3)],
                rows: pick(2) === 0,
            };
            const hostSheet = ['s1', 's1', 's2'][pick(3)];
            const host = edit.rows ? 11 : 3;
            const lined = sheetEdit(edit);
            if (hostSheet === edit.sheet && mapIndex(lined.axis, host) === GONE) continue;
            const expected = oneByOne(before, edit, hostSheet, host);
            const result = printStored(transformLines(before, lined, hostSheet, host).tree);
            expect(`${text} on ${hostSheet}, ${JSON.stringify(edit)}: ${result}`).toBe(
                `${text} on ${hostSheet}, ${JSON.stringify(edit)}: ${expected}`,
            );
            if (result !== printStored(before)) changed += 1;
            if (result.includes('#REF!') && !printStored(before).includes('#REF!')) broken += 1;
        }
        expect(changed).toBeGreaterThan(1000);
        expect(broken).toBeGreaterThan(50);
    });
});

describe('a transform that asks a shape its references changes what a walk of the tree changes', () => {
    test('random trees: the listed references are the reference leaves in walk order, and both maps agree', () => {
        const pick = random(11);
        const write = shapes(pick);
        let references = 0;
        let rewritten = 0;
        for (let run = 0; run < 6000; run += 1) {
            const text = write();
            const parsed = (() => {
                try {
                    return tree(text, 'D12');
                } catch {
                    return null;
                }
            })();
            if (parsed === null) continue;
            const leaves: FormulaNode[] = [];
            mapLeaves(parsed, (node) => {
                leaves.push(node);
                return node;
            });
            const listed = referencesOf(parsed);
            expect(listed).toEqual(leaves.filter((node) => node.kind === NodeKind.Ref));
            const met = leaves.filter((node) => node.kind === NodeKind.Ref);
            for (const [at, reference] of listed.entries()) expect(reference).toBe(met[at]);
            references += listed.length;
            // A map that rewrites some references, each to a leaf of its own, and leaves every other leaf.
            const picked = new Set(listed.filter(() => pick(3) === 0));
            const map = (node: FormulaNode) =>
                picked.has(node)
                    ? leaf(NodeKind.Error, 0, `#${listed.indexOf(node)}`, node.space, node.sheetKind, node.sheet)
                    : node;
            const walked = mapLeaves(parsed, map);
            const asked = mapReferences(parsed, listed, map);
            expect(asked === parsed).toBe(walked === parsed);
            expect(asked).toEqual(walked);
            if (walked !== parsed) rewritten += 1;
            // A map of a leaf that is no reference is not this door's: a walk changes the tree, the references stay.
            const others = mapLeaves(parsed, (node) =>
                node.kind === NodeKind.Ref
                    ? node
                    : leaf(node.kind, node.value, `${node.text} `, node.space, node.sheetKind, node.sheet),
            );
            if (leaves.some((node) => node.kind !== NodeKind.Ref)) expect(others).not.toBe(parsed);
        }
        expect(references).toBeGreaterThan(8000);
        expect(rewritten).toBeGreaterThan(2000);
    });
});
