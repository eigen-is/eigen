import { describe, expect, test } from 'bun:test';
import type { FormulaNode, LineEdit, SheetEdit } from '../../text';
import {
    GRID_COLUMNS,
    GRID_ROWS,
    hostClasses,
    NodeKind,
    parseStored,
    printStored,
    RefFlag,
    RefKind,
    sheetEdit,
    transformLines,
} from '../../text';
import { ShapeTable } from '../../text/shapes';
import { NO_SHEET } from '../text/support';
import { CONTEXTS, deleteRows, insertRows, random, reread, tree } from './support';

type End = { absolute: boolean; value: number };

// One reference in stored terms. `ends` are its one or two indexes or offsets on the edited axis, none for a whole
// column under a row edit. `sheet` is null for the host's own sheet.
type Reference = { prefix: string; sheet: string | null; whole: boolean; ends: End[] };

const PREFIXES: [string, string | null][] = [
    ['', null],
    ['', null],
    ['[s1]!', 's1'],
    ['[s2]!', 's2'],
    ["'Later'!", 'later'],
];

// The stored text of a reference: its ends on the edited axis, and on the other axis a fixed line and an offset.
function storedText(rows: boolean, base: number, { prefix, whole, ends }: Reference): string {
    const index = ({ absolute, value }: End) => (absolute ? String(value + base + 1) : value === 0 ? '' : `[${value}]`);
    const [along, across] = rows ? ['R', 'C'] : ['C', 'R'];
    if (ends.length === 0) return `${prefix}${across}1:${across}[2]`;
    if (whole) return `${prefix}${along}${index(ends[0])}:${along}${index(ends[1])}`;
    const corner = (end: End, other: string) => (rows ? `R${index(end)}C${other}` : `R${other}C${index(end)}`);
    return prefix + (ends.length === 1 ? corner(ends[0], '2') : `${corner(ends[0], '2')}:${corner(ends[1], '[1]')}`);
}

// The lines the slow version counts in: the 64 at one edge of the grid, numbered from 0, of which the first is line
// `base` of the grid. Only the grid's own edge is ever reached, as hosts and ends keep to the 6 to 13 lines there.
const MODEL_LINES = 64;
type ModelEdit = LineEdit & { lines: number };

// The axis after the edit as a list: every line that is left, by the number it had, and null for a new line. The
// spans go one by one: deleted from the last, or inserted from the first.
function axisAfter(edit: ModelEdit): (number | null)[] {
    const axis: (number | null)[] = Array.from({ length: edit.lines }, (_, line) => line);
    for (const [first, last] of edit.insert ? edit.spans : edit.spans.toReversed()) {
        if (edit.insert) axis.splice(first, 0, ...Array.from({ length: last - first + 1 }, () => null));
        else axis.splice(first, last - first + 1);
    }
    return axis.slice(0, edit.lines);
}

// The line each inserted span pushes on, counted before the edit.
function pushedOn(edit: ModelEdit): number[] {
    let before = 0;
    return edit.spans.map(([first, last]) => {
        before += last - first + 1;
        return first - before + (last - first + 1);
    });
}

type Expected = {
    gone: boolean;
    first: number;
    second: number;
    lost: boolean;
    cut: boolean;
    resized: boolean;
};

// What a reference names after the edit, from a host on line `host` before it.
function slow(
    edit: ModelEdit,
    axis: (number | null)[],
    hostSheet: string,
    reference: Reference,
    host: number,
): Expected {
    const [first, second = first] = reference.ends.map((end) => (end.absolute ? end.value : host + end.value));
    const low = Math.min(first, second);
    const high = Math.max(first, second);
    const same = { gone: false, first, second, lost: false, cut: false, resized: false };
    if ((reference.sheet ?? hostSheet) !== edit.sheet || low < 0 || high >= edit.lines) return same;
    // A new line joins the range when the lines on both sides of it belonged to it.
    const joins = pushedOn(edit).map((at) => low < at && at <= high);
    const held: number[] = [];
    axis.forEach((line, position) => {
        const span = edit.spans.findIndex(([first, last]) => position >= first && position <= last);
        if (line === null ? joins[span] : line >= low && line <= high) held.push(position);
    });
    let lost = false;
    for (let line = low; line <= high; line += 1) if (!axis.includes(line)) lost = true;
    if (held.length === 0) return { ...same, gone: true, lost: true, cut: true };
    const [start, end] = [held[0], held[held.length - 1]];
    return {
        gone: false,
        first: first <= second ? start : end,
        second: first <= second ? end : start,
        lost,
        cut: !axis.includes(low) || !axis.includes(high),
        resized: end - start !== high - low,
    };
}

// `edit` is in the model's lines and `real` in the grid's. The hosts are on the model's lines `first` to `last`.
type Sample = {
    edit: ModelEdit;
    real: LineEdit;
    base: number;
    first: number;
    last: number;
    hostSheet: string;
    references: Reference[];
    tree: FormulaNode;
};

function anywhere(pick: (below: number) => number): (texts: string[]) => string {
    return (texts) => CONTEXTS[pick(CONTEXTS.length)](texts[0], texts[1 % texts.length], texts[2 % texts.length]);
}

// The leaves of a tree in the order they were written.
function leaves(node: FormulaNode, into: FormulaNode[] = []): FormulaNode[] {
    if (node.children.length === 0) into.push(node);
    for (const child of node.children) leaves(child, into);
    return into;
}

// A formula of one to three references and an edit, on the first or the last 6 to 13 lines of the grid, with targets
// on and off it.
function sample(pick: (below: number) => number, write: (texts: string[]) => string): Sample {
    const rows = pick(2) === 0;
    const lines = 6 + pick(8);
    const atEnd = pick(2) === 0;
    const first = atEnd ? MODEL_LINES - lines : 0;
    const base = atEnd ? (rows ? GRID_ROWS : GRID_COLUMNS) - MODEL_LINES : 0;
    const insert = pick(2) === 0;
    // One span, or up to four that never touch, each on the model's lines.
    const spans: [number, number][] = [];
    const most = pick(2) === 0 ? 1 : 2 + pick(3);
    for (let at = first + pick(lines); spans.length < most && at < MODEL_LINES; ) {
        const room = MODEL_LINES - at;
        const wide = spans.length === 0 && most === 1;
        const count = 1 + pick(Math.min(room, wide ? (insert ? (pick(4) === 0 ? lines + 2 : 3) : lines) : 3));
        spans.push([at, at + count - 1]);
        at += count + 1 + pick(4);
    }
    const real: LineEdit = {
        insert,
        spans: spans.map(([from, to]) => [base + from, base + to]),
        sheet: ['s1', 's1', 's2', 's3'][pick(4)],
        rows,
    };
    const end = (): End => {
        const absolute = pick(2) === 0;
        return { absolute, value: absolute ? first + pick(lines) : pick(lines + 4) - (lines >> 1) - 2 };
    };
    const references: Reference[] = [];
    for (let n = 1 + pick(3); n > 0; n -= 1) {
        const [prefix, sheet] = PREFIXES[pick(PREFIXES.length)];
        const kind = pick(10);
        const ends = kind === 9 ? [] : kind < 3 ? [end()] : [end(), end()];
        references.push({ prefix, sheet, whole: kind === 8, ends });
    }
    const text = write(references.map((reference) => storedText(rows, base, reference)));
    const parsed = parseStored(text);
    if ('reason' in parsed) throw new Error(`${text}: ${parsed.reason}`);
    return {
        edit: { ...real, spans, lines: MODEL_LINES },
        real,
        base,
        first,
        last: first + lines - 1,
        hostSheet: ['s1', 's1', 's2'][pick(3)],
        references,
        tree: parsed,
    };
}

// The two lines a reference leaf names on the edited axis at a host, read from its fields.
function named(rows: boolean, leaf: FormulaNode, host: number): [number, number] {
    const absolute = leaf.flags & (rows ? RefFlag.RowAbsolute : RefFlag.ColumnAbsolute);
    const absolute2 = leaf.flags & (rows ? RefFlag.Row2Absolute : RefFlag.Column2Absolute);
    const first = (rows ? leaf.row : leaf.column) + (absolute ? 0 : host);
    return [first, leaf.op === RefKind.Cell ? first : (rows ? leaf.row2 : leaf.column2) + (absolute2 ? 0 : host)];
}

describe('the fast path against the slow version', () => {
    test('the transform: the cells it names, its flags and the edit that takes it back', () => {
        const pick = random(20261111);
        const seen = { changed: 0, gone: 0, lossy: 0, recompute: 0, resized: 0, offGrid: 0, undone: 0 };
        for (let run = 0; run < 20000; run += 1) {
            const asArguments = (texts: string[]) => `=SUM(${texts.join(',')})`;
            const { edit, real, base, first, last, hostSheet, references, tree: before } = sample(pick, asArguments);
            const { rows } = edit;
            const axis = axisAfter(edit);
            const text = printStored(before);
            const written = leaves(before);
            for (let host = first; host <= last; host += 1) {
                const hostAfter = hostSheet === edit.sheet ? axis.indexOf(host) : host;
                if (hostAfter === -1) continue;
                const where = `${text} on ${hostSheet} at line ${base + host}, ${JSON.stringify(real)}`;
                const result = transformLines(before, sheetEdit(real), hostSheet, base + host);
                const stored = printStored(result.tree);
                expect(`${where}: ${result.tree === before}`).toBe(`${where}: ${stored === text}`);
                expect([where, reread(result.tree)]).toEqual([where, result.tree]);
                const flags = { lossy: false, recompute: false, resized: false, slid: false };
                const mapped = leaves(result.tree);
                references.forEach((reference, i) => {
                    const leaf = mapped[i];
                    const was = written[i];
                    if (reference.ends.length === 0) {
                        if ((reference.sheet ?? hostSheet) === edit.sheet) flags.slid = true;
                        expect(leaf).toBe(was);
                        return;
                    }
                    const expected = slow(edit, axis, hostSheet, reference, host);
                    if (expected.lost) flags.recompute = true;
                    if (expected.cut) flags.lossy = true;
                    if (expected.resized) flags.resized = true;
                    if (expected.gone) {
                        seen.gone += 1;
                        expect(`${where}: ${leaf.kind}`).toBe(`${where}: ${NodeKind.Error}`);
                        expect([leaf.sheetKind, leaf.sheet]).toEqual([was.sheetKind, was.sheet]);
                        return;
                    }
                    if (Math.min(expected.first, expected.second) < 0) seen.offGrid += 1;
                    expect(`${where}: ${leaf.kind} ${named(rows, leaf, base + hostAfter)}`).toBe(
                        `${where}: ${NodeKind.Ref} ${[base + expected.first, base + expected.second]}`,
                    );
                    expect([leaf.op, leaf.flags, leaf.sheetKind, leaf.sheet]).toEqual([
                        was.op,
                        was.flags,
                        was.sheetKind,
                        was.sheet,
                    ]);
                    expect(rows ? [leaf.column, leaf.column2] : [leaf.row, leaf.row2]).toEqual(
                        rows ? [was.column, was.column2] : [was.row, was.row2],
                    );
                });
                const { lossy, recompute, resized, slid } = result;
                expect(`${where}: ${JSON.stringify({ lossy, recompute, resized, slid })}`).toBe(
                    `${where}: ${JSON.stringify(flags)}`,
                );
                if (result.tree !== before) seen.changed += 1;
                if (lossy) seen.lossy += 1;
                if (recompute) seen.recompute += 1;
                if (resized) seen.resized += 1;
                // The edit that takes this one back gives every formula that lost nothing its stored text again.
                const back = { ...edit, insert: !edit.insert };
                const returns = hostSheet !== edit.sheet || axisAfter(back).indexOf(hostAfter) === host;
                if (lossy || !returns) continue;
                seen.undone += 1;
                const undone = transformLines(
                    result.tree,
                    sheetEdit({ ...real, insert: !real.insert }),
                    hostSheet,
                    base + hostAfter,
                );
                expect(`${where}: ${printStored(undone.tree)}`).toBe(`${where}: ${text}`);
            }
        }
        expect(seen.changed).toBeGreaterThan(30000);
        expect(seen.gone).toBeGreaterThan(5000);
        expect(seen.lossy).toBeGreaterThan(10000);
        expect(seen.recompute).toBeGreaterThan(15000);
        expect(seen.resized).toBeGreaterThan(10000);
        expect(seen.offGrid).toBeGreaterThan(5000);
        expect(seen.undone).toBeGreaterThan(40000);
    });

    test('wherever a reference stands, what comes out is stored text that reads back as the same tree', () => {
        const pick = random(5);
        const seen = { broken: 0, spill: 0, intersection: 0, union: 0 };
        for (let run = 0; run < 12000; run += 1) {
            const { edit, real, base, first, last, hostSheet, tree: before } = sample(pick, anywhere(pick));
            const axis = axisAfter(edit);
            for (let host = first; host <= last; host += 1) {
                if (hostSheet === edit.sheet && !axis.includes(host)) continue;
                const result = transformLines(before, sheetEdit(real), hostSheet, base + host);
                const where = `${printStored(before)} on ${hostSheet} at line ${base + host}, ${JSON.stringify(real)}`;
                expect([where, reread(result.tree)]).toEqual([where, result.tree]);
                const stored = printStored(result.tree);
                if (!stored.includes('#REF!')) continue;
                seen.broken += 1;
                if (stored.includes('#REF!#')) seen.spill += 1;
                if (stored.includes('#REF! ') || stored.includes(' #REF!')) seen.intersection += 1;
                if (stored.includes('(#REF!,') || stored.includes(',#REF!)')) seen.union += 1;
            }
        }
        expect(seen.broken).toBeGreaterThan(3000);
        expect(seen.spill).toBeGreaterThan(500);
        expect(seen.intersection).toBeGreaterThan(500);
        expect(seen.union).toBeGreaterThan(500);
    });

    test('the classes give every host of a run, or of stretches of it, what the transform gives it', () => {
        const pick = random(7);
        const table = new ShapeTable();
        let split = 0;
        let single = 0;
        let stretches = 0;
        let gapped = 0;
        for (let run = 0; run < 12000; run += 1) {
            const { edit, real, base, first, last, hostSheet, tree: parsed } = sample(pick, anywhere(pick));
            const axis = axisAfter(edit);
            const shape = table.shape(table.internTree(parsed));
            if (shape.tree === null) throw new Error(shape.text);
            const from = base + first + (pick(3) === 0 ? pick(last - first + 1) : 0);
            const to = pick(3) === 0 ? from + pick(base + last + 1 - from) : base + last;
            const { tree } = shape;
            const shaped = (next: FormulaNode) => `${printStored(next)} ${next === tree}`;
            // Now and then the run is cut into stretches, as an inserted row cuts a filled column into blocks.
            const hosts = [from, to];
            for (let cuts = pick(4) === 0 ? 1 + pick(3) : 0; cuts > 0; cuts -= 1) {
                const at = hosts.length - 1;
                const gapFrom = hosts[at - 1] + 1 + pick(3);
                const gapTo = gapFrom + pick(3);
                if (gapTo >= to) break;
                hosts.splice(at, 0, gapFrom - 1, gapTo + 1);
            }
            if (hosts.length > 2) gapped += 1;
            const inGap = (host: number) => {
                for (let at = 0; at < hosts.length; at += 2)
                    if (host >= hosts[at] && host <= hosts[at + 1]) return false;
                return true;
            };
            const classes = hostClasses(tree, shape.refs, sheetEdit(real), hostSheet, hosts, shaped);
            if (classes.length > 1) split += 1;
            const where = `${shape.text} on ${hostSheet} over ${hosts}, ${JSON.stringify(real)}`;
            let next = 0;
            for (let host = from; host <= to; host += 1) {
                while (next < classes.length && classes[next].end < host) next += 1;
                const found = next < classes.length && classes[next].start <= host ? classes[next] : undefined;
                // A class may reach over deleted lines and the lines between stretches, and never starts or ends on one.
                if ((hostSheet === edit.sheet && !axis.includes(host - base)) || inGap(host)) {
                    const edge = found !== undefined && (found.start === host || found.end === host);
                    expect(`${where}: line ${host} ${edge}`).toBe(`${where}: line ${host} false`);
                    continue;
                }
                if (found === undefined) throw new Error(`${where}: no class for the host on line ${host}`);
                const direct = transformLines(shape.tree, sheetEdit(real), hostSheet, host);
                const flags = [found.lossy, found.recompute, found.resized, found.slid];
                expect(`${where}: line ${host} ${found.shape} ${flags}`).toBe(
                    `${where}: line ${host} ${shaped(direct.tree)} ${[direct.lossy, direct.recompute, direct.resized, direct.slid]}`,
                );
            }
            classes.forEach(({ start, end, shape: text, lossy, recompute, resized, slid }, i) => {
                expect(Object.is(start, -0)).toBe(false);
                expect(start >= from && start <= end && end <= to).toBe(true);
                if (i > 0) {
                    // Two classes side by side differ, or they would be one.
                    const before = classes[i - 1];
                    expect(start).toBeGreaterThan(before.end);
                    expect([text, lossy, recompute, resized, slid]).not.toEqual([
                        before.shape,
                        before.lossy,
                        before.recompute,
                        before.resized,
                        before.slid,
                    ]);
                }
                if (start === end) single += 1;
                else stretches += 1;
            });
        }
        expect(split).toBeGreaterThan(2500);
        expect(single).toBeGreaterThan(2000);
        expect(stretches).toBeGreaterThan(8000);
        expect(gapped).toBeGreaterThan(1500);
    });
});

describe('a column filled down splits into few classes, not one per cell', () => {
    const classesOf = (text: string, host: string, edit: SheetEdit, from: number, to: number) => {
        const table = new ShapeTable();
        const shape = table.shape(table.internTree(tree(text, host)));
        if (shape.tree === null) throw new Error('unparsed');
        const classes = hostClasses(shape.tree, shape.refs, edit, 's1', [from, to], printStored);
        // The whole run for a short one, and for a long one both ends of every class.
        for (const { start, end, shape: mapped, lossy, recompute, resized } of classes) {
            const step = Math.max(1, end - start);
            for (let line = start; line <= end; line += to - from > 200000 ? step : 1) {
                const direct = transformLines(shape.tree, edit, 's1', line);
                expect([line, mapped, lossy, recompute, resized]).toEqual([
                    line,
                    printStored(direct.tree),
                    direct.lossy,
                    direct.recompute,
                    direct.resized,
                ]);
            }
        }
        return classes.map(({ start, end, shape: mapped }) => [start, end, mapped]);
    };

    test('a row inserted above a mix of references', () => {
        expect(classesOf('=A1+$B$9+SUM(C$1:C5)+Sheet2!A5', 'D5', insertRows(3), 4, 10003)).toEqual([
            [4, 5, '=R[-5]C[-3]+R10C2+SUM(R1C[-1]:RC[-1])+[s2]!R[-1]C[-3]'],
            [6, 10003, '=R[-4]C[-3]+R10C2+SUM(R1C[-1]:RC[-1])+[s2]!R[-1]C[-3]'],
        ]);
    });

    test('a reference to another sheet splits the run only where the host crosses the line', () => {
        expect(classesOf('=Sheet2!A1', 'D5', insertRows(3), 0, 999)).toEqual([
            [0, 1, '=[s2]!R[-4]C[-3]'],
            [2, 999, '=[s2]!R[-5]C[-3]'],
        ]);
    });

    test('a running total whose fixed end is deleted is one class', () => {
        expect(classesOf('=SUM(A$2:A2)', 'B2', deleteRows(2), 1, 99999)).toEqual([[2, 99999, '=SUM(R2C[-1]:RC[-1])']]);
    });

    test('only the hosts whose own end falls in the deleted rows get a class each', () => {
        expect(classesOf('=SUM(A$1:A2)', 'B5', deleteRows(5, 7), 3, GRID_ROWS - 1)).toEqual([
            [3, 3, '=SUM(R1C[-1]:R[-3]C[-1])'],
            [7, 7, '=SUM(R1C[-1]:R[-1]C[-1])'],
            [8, 8, '=SUM(R1C[-1]:R[-2]C[-1])'],
            [9, 9, '=SUM(R1C[-1]:R[-3]C[-1])'],
            [10, GRID_ROWS - 1, '=SUM(R1C[-1]:R[-3]C[-1])'],
        ]);
    });

    test('a broken reference splits nothing, as it reads no cell', () => {
        const table = new ShapeTable();
        const shape = table.shape(table.intern('=[s1]!#REF!+SUM([s1]!#REF!:[s1]!#REF!)+[s1]!#REF!#', NO_SHEET));
        if (shape.tree === null) throw new Error('unparsed');
        expect(hostClasses(shape.tree, shape.refs, insertRows(50), 's2', [0, 99], (next) => next)).toEqual([
            { start: 0, end: 99, shape: shape.tree, lossy: false, recompute: false, resized: false, slid: false },
        ]);
    });

    test('a class that starts on the first line starts on 0', () => {
        const [[start]] = classesOf('=A1', 'B1', insertRows(50), 0, 99);
        expect(Object.is(start, 0)).toBe(true);
    });
});
