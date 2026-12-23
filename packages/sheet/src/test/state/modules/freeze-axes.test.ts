// Which axes each frozen-pane type freezes, as the grid reads it: the bare 'row', 'column' and 'both' freeze the same
// axes as their range forms, so the panes the grid builds and the freeze handles the headers place agree for both.

import { describe, expect, test } from 'bun:test';
import type { Sheet } from '@workspace/lib/sheets';
import type { Context } from '../../../state/context';
import { defaultContext } from '../../../state/context';
import { freezeOf, getFrozenHandleLeft, getFrozenHandleTop } from '../../../state/modules/freeze';
import type { GlobalCache } from '../../../state/types';
import { bookOf } from '../factories/old-book';

type FrozenType = NonNullable<Sheet['frozen']>['type'];

const AXES: [FrozenType, { rows: boolean; columns: boolean }][] = [
    ['row', { rows: true, columns: false }],
    ['column', { rows: false, columns: true }],
    ['both', { rows: true, columns: true }],
    ['rangeRow', { rows: true, columns: false }],
    ['rangeColumn', { rows: false, columns: true }],
    ['rangeBoth', { rows: true, columns: true }],
];

function frozenContext(frozen: Sheet['frozen']): { ctx: Context; cache: GlobalCache } {
    const cache: GlobalCache = {
        scrollLeft: 0,
        scrollTop: 0,
        scrollListeners: new Set(),
        linkCardHeld: { current: false },
    };
    const ref = <T>(): { current: T | null } => ({ current: null });
    const sheets: Sheet[] = [{ id: 's1', name: 'One', order: 0, config: {}, frozen }];
    const ctx: Context = {
        ...defaultContext({
            globalCache: cache,
            cellInput: ref(),
            fxInput: ref(),
            canvas: ref(),
            cellArea: ref(),
            workbookContainer: ref(),
            hooks: { current: {} },
        }),
        book: bookOf(sheets),
        currentSheetId: 's1',
        visibledatarow: [20, 40, 60, 80],
        visibledatacolumn: [70, 140, 210, 280],
        scrollTop: 5,
        scrollLeft: 7,
    };
    return { ctx, cache };
}

describe('the axes a frozen pane freezes', () => {
    for (const [type, { rows, columns }] of AXES) {
        test(`'${type}' freezes ${rows ? 'rows' : 'no rows'} and ${columns ? 'columns' : 'no columns'}`, () => {
            const { ctx } = frozenContext({ type, range: { row_focus: 1, column_focus: 2 } });
            expect(freezeOf(ctx)?.rows !== undefined).toBe(rows);
            expect(freezeOf(ctx)?.columns !== undefined).toBe(columns);
            // A handle sits after the last frozen row or column, and at the header's edge on an axis that isn't frozen,
            // wherever the grid is scrolled.
            expect(getFrozenHandleTop(freezeOf(ctx))).toBe(rows ? 40 : 0);
            expect(getFrozenHandleLeft(freezeOf(ctx))).toBe(columns ? 210 - 2 : 0);
        });
    }

    test('a sheet without a frozen pane freezes neither axis', () => {
        const { ctx } = frozenContext(undefined);
        expect(freezeOf(ctx)).toBeUndefined();
        expect(getFrozenHandleTop(freezeOf(ctx))).toBe(0);
        expect(getFrozenHandleLeft(freezeOf(ctx))).toBe(0);
    });
});
