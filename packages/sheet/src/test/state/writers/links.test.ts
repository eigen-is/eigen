import { describe, expect, test } from 'bun:test';
import type { CellContent } from '@workspace/lib/sheets/ops';
import { showLinkCard } from '../../../state/modules/hyperlink';
import { removeLink, saveLink } from '../../../state/writers/links';
import type { SheetSpec } from '../../book';
import { inputOp } from '../../book';
import { writerGrid } from '../factories/writer-grid';

const LINK = { type: 'webpage', address: 'https://eigen.is' } as const;
// What the dialog opened with on a cell without a link.
const opened = (originText = '') => ({ originText, originType: 'webpage' as const, originAddress: '' });

// A grid whose link dialog is open on A1, or on `row` once `openOn` moves it there.
function linkGrid(...specs: SheetSpec[]) {
    const grid = writerGrid(...specs);
    const openOn = (row: number) => {
        grid.ctx.linkTarget = { sheetId: 'S', range: { row: [row, row], column: [0, 0] } };
    };
    openOn(0);
    return { ...grid, openOn };
}

test('a web address is saved without the spaces around it, blue and underlined, and the card closes', () => {
    const { ctx, apply, batches, sheet } = linkGrid({ id: 'S', cells: { A1: 'a' } });
    const position = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    ctx.linkCard = {
        ...opened('a'),
        sheetId: 'S',
        r: 0,
        c: 0,
        position,
        isEditing: true,
    };
    saveLink(ctx, apply, opened('a'), 'a', 'webpage', '  eigen.is  ');
    expect(sheet().content(0, 0)).toEqual({ v: 'a', link: { type: 'webpage', address: 'eigen.is' } });
    expect(sheet().look(0, 0)).toEqual({ fc: '#0000ff', un: 1 });
    expect(ctx.linkCard).toBeUndefined();
    expect(batches).toHaveLength(1);
});

test('text unchanged keeps a number and a rich cell, and new text writes over them plain', () => {
    const { ctx, apply, sheet, openOn } = linkGrid({ id: 'S', cells: { A1: 42, A2: { s: [{ v: 'x', bl: 1 }] } } });
    saveLink(ctx, apply, opened('42'), '42', LINK.type, LINK.address);
    openOn(1);
    saveLink(ctx, apply, opened('x'), 'x', LINK.type, LINK.address);
    expect([sheet().value(0, 0), sheet().content(1, 0)?.s]).toEqual([42, [{ v: 'x', bl: 1, fc: '#0000ff', un: 1 }]]);
    saveLink(ctx, apply, opened('x'), 'new', LINK.type, LINK.address);
    expect(sheet().content(1, 0)).toEqual({ v: 'new', link: LINK });
});

// Typed again, a name would find "Data" for "Data ", or the sheet a peer named "Old" after the card opened.
test.each([
    ['beside a sheet whose name differs by a space', 'Data ', 'Data', 'Data '],
    ['after a peer renamed it', 'New', 'Old', 'Old'],
])('new text keeps the stored link to a sheet %s', (_, name, other, shownAtOpen) => {
    const { ctx, apply, sheet } = linkGrid({ id: 'S', cells: { A1: 'a' } }, { id: 'T', name }, { name: other });
    const originLink = { type: 'sheet', sheet: 'T' } as const;
    const linked = { originText: 'a', originType: 'sheet' as const, originAddress: shownAtOpen, originLink };
    saveLink(ctx, apply, linked, 'b', 'sheet', shownAtOpen);
    expect(sheet().content(0, 0)).toEqual({ v: 'b', link: { type: 'sheet', sheet: 'T' } });
});

test('a formula that shows no text keeps it under a new link', () => {
    const { ctx, apply, sheet } = linkGrid({ id: 'S', cells: { A1: '=IF(1=1,"","x")' } });
    saveLink(ctx, apply, opened(), '', LINK.type, LINK.address);
    expect([sheet().formula(0, 0), sheet().content(0, 0)?.link]).toEqual(['=IF(1=1,"","x")', LINK]);
});

test('an empty address saves nothing', () => {
    const { ctx, apply, batches } = linkGrid({ id: 'S' });
    expect(saveLink(ctx, apply, opened('a'), 'a', 'webpage', '   ')).toBe(false);
    expect(batches).toEqual([]);
});

test('a save says whether the workbook took it', () => {
    const { ctx, apply } = linkGrid({ id: 'S' });
    expect(saveLink(ctx, () => false, opened('a'), 'a', LINK.type, LINK.address)).toBe(false);
    expect(saveLink(ctx, apply, opened('a'), 'a', LINK.type, LINK.address)).toBe(true);
});

test('a removal takes only the link and its look', () => {
    const { ctx, apply, batches, sheet } = linkGrid({
        id: 'S',
        cells: { A1: { v: 'a', link: LINK } },
        looks: [['A1', { fc: '#0000ff', un: 1, bl: 1 }]],
    });
    showLinkCard(ctx, 0, 0);
    removeLink(ctx, apply);
    expect([sheet().content(0, 0), sheet().look(0, 0)]).toEqual([{ v: 'a' }, { bl: 1 }]);
    expect(batches).toEqual([[{ kind: 'format', sheet: 'S', ranges: [[0, 0, 0, 0]], clear: ['link', 'fc', 'un'] }]]);
});

const LINKED = { A1: { v: 'a', link: LINK }, A2: { v: 'b', link: LINK }, A3: 'c' };

test('the link card shown again on its cell is the card it was', () => {
    const { ctx } = writerGrid({ id: 'S', cells: LINKED });
    showLinkCard(ctx, 0, 0);
    const card = ctx.linkCard;
    showLinkCard(ctx, 0, 0);
    expect(ctx.linkCard).toBe(card);
    expect(card?.originText).toBe('a');
});

test('a request to edit a link outlasts the pointer moving on, and a press takes it away', () => {
    const { ctx } = writerGrid({ id: 'S', cells: LINKED });
    showLinkCard(ctx, 0, 0, true);
    showLinkCard(ctx, 1, 0);
    expect([ctx.linkCard?.r, ctx.linkCard?.isEditing]).toEqual([0, true]);
    showLinkCard(ctx, 1, 0, false, true);
    expect([ctx.linkCard?.r, ctx.linkCard?.isEditing]).toEqual([1, false]);
});

test('the link card goes on a cell without a link', () => {
    const { ctx } = writerGrid({ id: 'S', cells: LINKED });
    showLinkCard(ctx, 0, 0);
    showLinkCard(ctx, 2, 0);
    expect(ctx.linkCard).toBeUndefined();
});

// A1 links to B2 as the dialog opens on it; what a peer then writes there is in the book as Apply is pressed.
describe('Apply after a peer changed the cell under the dialog', () => {
    const TO_B2 = { type: 'range', ref: { sheet: 'S', rect: [1, 1, 1, 1] } } as const;
    const TO_B3 = { type: 'range', ref: { sheet: 'S', rect: [2, 1, 2, 1] } } as const;
    function dialogOn(a1: CellContent, theirs: CellContent | null) {
        const grid = writerGrid({ id: 'S', cells: { A1: a1 } });
        showLinkCard(grid.ctx, 0, 0, true);
        const { linkCard } = grid.ctx;
        if (!linkCard) throw new Error('no link card');
        grid.apply([inputOp('S', { cells: [[0, 0, theirs]] })]);
        const save = (text = linkCard.originText, type = linkCard.originType, address = linkCard.originAddress) => {
            saveLink(grid.ctx, grid.apply, linkCard, text, type, address);
            return grid.sheet().content(0, 0);
        };
        return { save };
    }

    test('new text keeps the range the link names now', () => {
        const { save } = dialogOn({ v: 'a', link: TO_B2 }, { v: 'a', link: TO_B3 });
        expect(save('b')).toEqual({ v: 'b', link: TO_B3 });
    });

    test('new text brings back the link once the cell holds none', () => {
        expect(dialogOn({ v: 'a', link: TO_B2 }, { v: 'a' }).save('b')).toEqual({ v: 'b', link: TO_B2 });
    });

    test('a new address leaves the text or the formula the cell holds now', () => {
        const held = { v: 'a', link: TO_B2 };
        expect(dialogOn(held, { v: 'theirs' }).save('a', LINK.type, LINK.address)).toEqual({ v: 'theirs', link: LINK });
        const formula = dialogOn(held, { f: '=1+1' }).save('a', LINK.type, LINK.address);
        expect(formula).toMatchObject({ f: '=1+1', link: LINK });
    });

    test('a new address on a cell that was emptied writes the text too, or no link would show', () => {
        const { save } = dialogOn({ v: 'a', link: TO_B2 }, null);
        expect(save('a', LINK.type, LINK.address)).toEqual({ v: 'a', link: LINK });
    });
});
