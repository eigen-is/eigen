// The cells of a sheet its rules are on, by runs of rows and columns, as the rows' writer walks them: a cell names its
// validation, and its style holds the maps of its conditional formats, the first of which counts. Validations share no
// cell, and formats may.

import type { Rect, Span } from '@workspace/lib/sheets/ops';
import type { Lost } from '../../../document/transform/protocol';

// What a cell states beside its look, `maps` in one text.
export type CellRules = { validation?: string; maps: string };
export type RuleRow = readonly [Span, readonly (readonly [Span, CellRules])[]];

// What the cells' rules may take, in characters. A few thousand ranges that cross or stack would take a file's worth of
// text many times over.
const MAX_RULES_TEXT = 64_000_000;
// What a rule of a run of rows or of cells takes beside its text.
const PIECE_TEXT = 64;

type Piece = { rect: Rect; order: number; validation?: string; map?: string };

export function ruleRows(
    named: readonly { ranges: readonly Rect[]; name: string }[],
    mapped: readonly { ranges: readonly Rect[]; map: string }[],
    lost: Lost,
): readonly RuleRow[] {
    const validations = named.flatMap(({ ranges, name }) =>
        ranges.map((rect): Piece => ({ rect, order: 0, validation: name })),
    );
    const maps = mapped.flatMap(({ ranges, map }, order) => ranges.map((rect): Piece => ({ rect, order, map })));
    // LibreOffice reads the list of formats and not the styles, so past the bound the maps go first.
    const rows = rowsOf([...validations, ...maps]) ?? rowsOf(validations);
    if (!rows) for (const _ of named) lost('validations-dropped');
    return rows ?? [];
}

// None when the rules take more than they may.
function rowsOf(pieces: readonly Piece[]): RuleRow[] | undefined {
    let text = 0;
    const isPast = (held: readonly Piece[]) => {
        for (const { map = '' } of held) text += PIECE_TEXT + map.length;
        return text > MAX_RULES_TEXT;
    };
    const rows: RuleRow[] = [];
    for (const [span, held] of runsOf(pieces, 0)) {
        if (isPast(held)) return undefined;
        const columns: [Span, CellRules][] = [];
        for (const [stretch, open] of runsOf(held, 1)) {
            if (isPast(open)) return undefined;
            const inOrder = open.toSorted((a, b) => a.order - b.order);
            columns.push([
                stretch,
                {
                    validation: open.find(({ validation }) => validation)?.validation,
                    maps: inOrder.map(({ map = '' }) => map).join(''),
                },
            ]);
        }
        rows.push([span, columns]);
    }
    return rows;
}

// The runs of rows, or of columns, that the same pieces cover, ascending. `axis` is where a rectangle starts on it.
function* runsOf(pieces: readonly Piece[], axis: 0 | 1): Generator<readonly [Span, readonly Piece[]]> {
    const starts = pieces.toSorted((a, b) => a.rect[axis] - b.rect[axis]);
    const edges = new Set<number>();
    for (const { rect } of pieces) edges.add(rect[axis]).add(rect[axis + 2] + 1);
    const ascending = [...edges].sort((a, b) => a - b);
    let held: Piece[] = [];
    let started = 0;
    for (const [index, edge] of ascending.entries()) {
        held = held.filter(({ rect }) => rect[axis + 2] >= edge);
        while (started < starts.length && starts[started].rect[axis] === edge) held.push(starts[started++]);
        if (held.length > 0) yield [[edge, ascending[index + 1] - 1], held];
    }
}
