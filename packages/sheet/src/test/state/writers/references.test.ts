// What a sheet names beside its formulas, a drop-down's source and a cell's link, through the edits a formula follows:
// the named sheet renamed, rows inserted above the named cells, and the cells moved to another sheet. Each case reads a
// formula over the same cells too, which has to agree.

import { describe, expect, test } from 'bun:test';
import type { Context } from '../../../state/context';
import { dropdownItems, getCellDataValidation } from '../../../state/modules/data-validation';
import { goToLink } from '../../../state/modules/hyperlink';
import { newValidationDraft, validationRule } from '../../../state/modules/validation-draft';
import type { Apply } from '../../../state/session';
import { moveCells } from '../../../state/writers/cells';
import { renameSheet } from '../../../state/writers/layout';
import { saveLink } from '../../../state/writers/looks';
import { saveValidation } from '../../../state/writers/rules';
import { writerGrid } from '../factories/writer-grid';

const EDITS: [string, (ctx: Context, apply: Apply) => unknown, where: [sheet: string, row: number]][] = [
    ['stays when nothing happens', () => undefined, ['s2', 1]],
    ['follows a rename of its sheet', (ctx, apply) => renameSheet(ctx, apply, 's2', 'Fruit'), ['s2', 1]],
    [
        'follows rows inserted above its cells',
        (_, apply) => apply([{ kind: 'lines', sheet: 's2', rows: true, insert: true, spans: [[0, 1]] }]),
        ['s2', 3],
    ],
    [
        'follows its cells to another sheet',
        (ctx, apply) => {
            ctx.currentSheetId = 's3';
            moveCells(ctx, apply, 's2', [1, 0, 3, 0], 5, 0);
            ctx.currentSheetId = 's1';
        },
        ['s3', 5],
    ],
];

function grid() {
    return writerGrid(
        { name: 'Main', cells: { D1: '=TEXTJOIN(",",TRUE,Data!A2:A4)' } },
        { name: 'Data', cells: { A1: 'Name', A2: 'apple', A3: 'pear', A4: 'plum' } },
        { name: 'Other' },
    );
}

describe("a drop-down's source", () => {
    test.each(EDITS)('%s', (_, edit) => {
        const { ctx, apply, sheet } = grid();
        const draft = { ...newValidationDraft(ctx, 'B1:B9'), type: 'range', value1: 'Data!A2:A4' };
        const made = validationRule(ctx, draft);
        if ('message' in made) throw new Error(made.message);
        saveValidation(ctx, apply, 's1', 'v1', made.ranges, made.rule);

        edit(ctx, apply);

        expect(sheet('s1').value(0, 3)).toBe('apple,pear,plum');
        const rule = getCellDataValidation(ctx, 0, 1);
        expect(rule && [...dropdownItems(ctx, rule).options.keys()]).toEqual(['apple', 'pear', 'plum']);
    });
});

// A link to a range does not follow lines and moves yet.
const FOLLOWED_BY_A_LINK = EDITS.slice(0, 2);
const NOT_YET_FOLLOWED = EDITS.slice(2).map(([name]) => name);

describe('a link to a range', () => {
    test.each(FOLLOWED_BY_A_LINK)('%s', (_, edit, [target, row]) => {
        const { ctx, apply, sheet } = grid();
        saveLink(ctx, apply, { sheetId: 's1', r: 0, c: 0, originAddress: '' }, 'Fruit list', 'range', 'Data!A2:A4');

        edit(ctx, apply);
        goToLink(ctx, 0, 0);

        expect(sheet('s1').value(0, 3)).toBe('apple,pear,plum');
        expect(ctx.currentSheetId).toBe(target);
        expect(ctx.selections?.map(({ row, column }) => [row, column])).toEqual([
            [
                [row, row + 2],
                [0, 0],
            ],
        ]);
    });

    for (const name of NOT_YET_FOLLOWED)
        test.todo(`${name}: SHEETS-TODO, A link to a range follows inserted lines and moves`);
});

test('a link to a sheet follows its rename', () => {
    const { ctx, apply } = grid();
    saveLink(ctx, apply, { sheetId: 's1', r: 0, c: 0, originAddress: '' }, 'The data', 'sheet', 'Data');
    renameSheet(ctx, apply, 's2', 'Fruit');
    goToLink(ctx, 0, 0);
    expect(ctx.currentSheetId).toBe('s2');
});
