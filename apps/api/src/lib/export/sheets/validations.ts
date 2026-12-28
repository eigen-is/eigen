// A sheet's validations with no cell under two of them, as spreadsheet files hold them: Eigen lets rules overlap, and
// the last in order has the cell. The ranges go in order of their top-left cells and the rules in order of their first
// range, so one workbook always writes the same file.

import type { DataValidationRule, SingleRange } from '@workspace/lib/sheets';
import {
    coalescedRanges,
    MAX_RULE_RANGES,
    REFERENCE_COLUMN_COUNT,
    REFERENCE_ROW_COUNT,
    rangesOverlap,
} from '@workspace/lib/sheets';
import type { Rect, ValidationRecord } from '@workspace/lib/sheets/ops';
import { rangeWithout } from '@workspace/sheet/engine';
import type { Lost } from '../../document/transform/protocol';

type Validation = { ranges: SingleRange[]; rule: DataValidationRule };

export function apartValidations(rules: readonly [string, Readonly<ValidationRecord>][], lost: Lost): Validation[] {
    const topLeft = (a: SingleRange, b: SingleRange) => a.row[0] - b.row[0] || a.column[0] - b.column[0];
    return withoutOverlaps(rules, lost)
        .map(({ ranges, rule }) => ({ ranges: [...ranges].sort(topLeft), rule }))
        .sort((a, b) => topLeft(a.ranges[0], b.ranges[0]));
}

// Each rule loses the cells a later rule holds. A rule the cuts leave with more ranges than a rule may hold is dropped
// and counted.
function withoutOverlaps(rules: readonly [string, Readonly<ValidationRecord>][], lost: Lost): Validation[] {
    const kept: Validation[] = [];
    // The rules from the last down. The index holds the ranges of the rules already walked, the later ones.
    const above = rangeIndex();
    const aboveBounds: SingleRange[] = [];
    for (const [, { ranges: rects, rule }] of rules.toReversed()) {
        const ranges = rects.map(rangeOf);
        const bounds = boundsOf(ranges);
        let cut = ranges;
        // A rule whose bounds meet no later rule's bounds loses no cell, and asks the index nothing.
        if (aboveBounds.some((later) => rangesOverlap(later, bounds))) {
            let cuts = false;
            const pieces = ranges.flatMap((range) => {
                const overlapping = above.overlapping(range);
                if (overlapping.length === 0) return [range];
                cuts = true;
                return cutOut(range, overlapping);
            });
            if (cuts) cut = coalescedRanges(pieces);
        }
        aboveBounds.push(bounds);
        for (const range of ranges) above.add(range);
        if (cut.length > MAX_RULE_RANGES) lost('validations-dropped');
        else if (cut.length > 0) kept.push({ ranges: cut, rule });
    }
    return kept;
}

// The range a rectangle names, as the cuts and the index take one.
function rangeOf([top, left, bottom, right]: Rect): SingleRange {
    return { row: [top, bottom], column: [left, right] };
}

// The smallest range around a rule's ranges. A spread would overflow the stack on a rule of many ranges.
function boundsOf(ranges: readonly SingleRange[]): SingleRange {
    const bounds = { row: [...ranges[0].row], column: [...ranges[0].column] };
    for (const { row, column } of ranges) {
        bounds.row = [Math.min(bounds.row[0], row[0]), Math.max(bounds.row[1], row[1])];
        bounds.column = [Math.min(bounds.column[0], column[0]), Math.max(bounds.column[1], column[1])];
    }
    return bounds;
}

// The index keeps a range in the first of three grids where it covers at most MAX_TILES tiles: square tiles of this
// size, bands this tall across the sheet for a wide range, and bands this wide down the sheet for a tall one.
const TILE = 64;
const MAX_TILES = 16;

// The ranges added so far, which a range asks for the ones it overlaps: it checks only the tiles it covers of each
// grid. A range too large for every grid, such as the whole sheet, is rare and kept in a list every lookup checks.
function rangeIndex() {
    const grids = [tileGrid(TILE, TILE), tileGrid(TILE, REFERENCE_COLUMN_COUNT), tileGrid(REFERENCE_ROW_COUNT, TILE)];
    const large: SingleRange[] = [];
    return {
        add(range: SingleRange): void {
            const grid = grids.find((candidate) => candidate.tileCount(range) <= MAX_TILES);
            if (grid) grid.add(range);
            else large.push(range);
        },
        overlapping(range: SingleRange): SingleRange[] {
            // A range over several tiles is in each of them, and is found once.
            const hits = new Set(large.filter((other) => rangesOverlap(other, range)));
            for (const grid of grids) {
                for (const tile of grid.tilesNear(range)) {
                    for (const other of tile) if (rangesOverlap(other, range)) hits.add(other);
                }
            }
            return [...hits];
        },
    };
}

// Ranges kept in every tile of `rows` by `columns` cells they cover.
function tileGrid(rows: number, columns: number) {
    const tiles = new Map<number, SingleRange[]>();
    const across = Math.ceil(REFERENCE_COLUMN_COUNT / columns);
    // A range past the sheet's last column is kept in the last tile across, so no two tiles share a key.
    const spanOf = ({ row, column }: SingleRange) => ({
        top: Math.floor(row[0] / rows),
        bottom: Math.floor(row[1] / rows),
        left: Math.min(across - 1, Math.floor(column[0] / columns)),
        right: Math.min(across - 1, Math.floor(column[1] / columns)),
    });
    type Span = ReturnType<typeof spanOf>;
    const tileCount = ({ top, bottom, left, right }: Span) => (bottom - top + 1) * (right - left + 1);
    const keysOf = ({ top, bottom, left, right }: Span) => {
        const keys: number[] = [];
        for (let r = top; r <= bottom; r += 1) for (let c = left; c <= right; c += 1) keys.push(r * across + c);
        return keys;
    };
    return {
        tileCount: (range: SingleRange): number => tileCount(spanOf(range)),
        add(range: SingleRange): void {
            for (const key of keysOf(spanOf(range))) {
                const tile = tiles.get(key);
                if (tile) tile.push(range);
                else tiles.set(key, [range]);
            }
        },
        // The tiles a range covers that hold a range. A range over more tiles than the grid holds walks the grid's
        // tiles instead, so a whole row asks a grid of a few small ranges only those.
        tilesNear(range: SingleRange): SingleRange[][] {
            const span = spanOf(range);
            const near: SingleRange[][] = [];
            if (tileCount(span) <= tiles.size) {
                for (const key of keysOf(span)) {
                    const tile = tiles.get(key);
                    if (tile) near.push(tile);
                }
                return near;
            }
            for (const [key, tile] of tiles) {
                const r = Math.floor(key / across);
                const c = key % across;
                if (r >= span.top && r <= span.bottom && c >= span.left && c <= span.right) near.push(tile);
            }
            return near;
        },
    };
}

// A range without the cells of the ranges above it that overlap it.
function cutOut(range: SingleRange, above: readonly SingleRange[]): SingleRange[] {
    let pieces = [range];
    for (const higher of above) {
        pieces = pieces.flatMap((piece) => rangeWithout(piece, higher));
    }
    return pieces;
}
