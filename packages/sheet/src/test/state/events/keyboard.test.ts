import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import type { Op } from '@workspace/lib/sheets/ops';
import { LOOK_KEYS } from '@workspace/lib/sheets/ops';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import type { Context } from '../../../state/context';
import { handleGlobalKeyDown } from '../../../state/events/keyboard';
import type { Cell, DataValidationRule } from '../../../state/types';
import type { SheetsContext } from '../factories/context';
import { contextFactory, loaded, selectionFactory } from '../factories/context';
import { listRule, validationsByCell } from '../factories/validations';

const win = installHappyDom();

const anchor = win.document.createElement('div');
anchor.id = 'sheet-validation-list-anchor';
win.document.body.appendChild(anchor);

const LIST: DataValidationRule = listRule(['Red', 'Green', 'Blue']);

function listContext(rule: DataValidationRule | null = LIST) {
    const ctx = contextFactory() as SheetsContext;
    ctx.sheetFocused = true;
    ctx.editingCellPosition = [];
    ctx.selections = [{ row: [1, 1], column: [1, 1], row_focus: 1, column_focus: 1 }];
    if (rule) ctx.sheets[0].dataValidations = validationsByCell({ '1_1': rule });
    return loaded(ctx);
}

// The shortcut modifier: ⌘ on a Mac, Ctrl elsewhere, as the hotkey matcher reads the platform.
const isMac = /mac/i.test(`${navigator.platform} ${navigator.userAgent}`);

type KeyOptions = {
    altKey?: boolean;
    ctrlKey?: boolean;
    mod?: boolean;
    shiftKey?: boolean;
    code?: string;
    keyCode?: number;
    cellInput?: HTMLDivElement;
    target?: EventTarget;
    apply?: (ops: Op[]) => boolean;
};

function keyDown(
    ctx: Context,
    key: string,
    { altKey, ctrlKey, mod, shiftKey, code, keyCode, cellInput, target, apply = () => true }: KeyOptions = {},
) {
    let prevented = false;
    const input = cellInput ?? (win.document.createElement('div') as unknown as HTMLDivElement);
    const e = {
        target: target ?? input,
        key,
        code: code ?? (/^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key),
        keyCode: keyCode ?? (key === 'ArrowDown' ? 40 : 70),
        altKey: altKey ?? false,
        ctrlKey: (ctrlKey ?? false) || (mod === true && !isMac),
        metaKey: mod === true && isMac,
        shiftKey: shiftKey ?? false,
        preventDefault() {
            prevented = true;
        },
        stopPropagation() {},
    } as unknown as KeyboardEvent;
    handleGlobalKeyDown(ctx, apply, input, e, ctx.allowEdit);
    return prevented;
}

describe('handleGlobalKeyDown — Alt+Down over a list cell', () => {
    test('opens the list', () => {
        const ctx = listContext();
        expect(keyDown(ctx, 'ArrowDown', { altKey: true })).toBe(true);
        expect(ctx.validationListOpen).toBe(true);
    });

    test('positions the anchor on the cell', () => {
        const ctx = listContext();
        keyDown(ctx, 'ArrowDown', { altKey: true });
        // B2 spans x 74..148, y 20..40 in contextFactory's visibledata*.
        expect(anchor.style.display).toBe('block');
        expect(anchor.style.left).toBe('128px');
    });

    test('a plain Down still moves the selection', () => {
        const ctx = listContext();
        keyDown(ctx, 'ArrowDown');
        expect(ctx.validationListOpen).toBeUndefined();
    });

    test('a cell with no list rule falls through to the normal arrow handling', () => {
        const ctx = listContext(null);
        keyDown(ctx, 'ArrowDown', { altKey: true });
        expect(ctx.validationListOpen).toBeUndefined();
    });

    test('a read-only viewer gets no list', () => {
        // Same as the mousedown path, which also refuses: placeListAnchor itself bails.
        const ctx = listContext();
        ctx.allowEdit = false;
        keyDown(ctx, 'ArrowDown', { altKey: true });
        expect(ctx.validationListOpen).toBeUndefined();
    });
});

// Ctrl+Shift+F toggles focus into the sheet. The handler is already handed the
// cell input of the workbook that owns the keydown, so a document-wide lookup
// picked the first workbook on the page instead of the one being typed in.
describe('handleGlobalKeyDown — Ctrl+Shift+F focus toggle', () => {
    function addCellInput() {
        const el = win.document.createElement('div');
        win.document.body.appendChild(el);
        return el;
    }

    test('focuses the workbook it was handed, not the first one in the document', () => {
        const first = addCellInput();
        const second = addCellInput();
        const ctx = listContext();
        ctx.sheetFocused = false;

        keyDown(ctx, 'F', { ctrlKey: true, shiftKey: true, cellInput: second as unknown as HTMLDivElement });

        expect(ctx.sheetFocused).toBe(true);
        expect(win.document.activeElement).toBe(second);
        expect(first.getAttribute('tabindex')).toBe(null);
    });

    test('releasing the lock moves no focus, and the lock can be taken back', () => {
        const input = addCellInput();
        const ctx = listContext();
        ctx.sheetFocused = true;

        keyDown(ctx, 'F', { ctrlKey: true, shiftKey: true, cellInput: input as unknown as HTMLDivElement });
        expect(ctx.sheetFocused).toBe(false);
        expect(win.document.activeElement).not.toBe(input);

        keyDown(ctx, 'F', { ctrlKey: true, shiftKey: true, cellInput: input as unknown as HTMLDivElement });
        expect(ctx.sheetFocused).toBe(true);
        expect(win.document.activeElement).toBe(input);
    });
});

// Ctrl+Arrow stops on a rich-text cell, which keeps its text in its runs with no `v`.
describe('handleGlobalKeyDown — Ctrl+Arrow over rich text', () => {
    test('Ctrl+Down stops on a rich cell below a gap', () => {
        const rich: Cell = { ct: { fa: 'General', t: 'inlineStr', s: [{ v: 'Note' }] } };
        const data: (Cell | null)[][] = [[{ v: 'a', m: 'a' }], [null], [rich], [null], [null]];
        const ctx = contextFactory({
            // No `row` or `column`: a loaded sheet has neither until a row or column is inserted.
            sheets: [{ name: 'Sheet1', id: 'id_1', order: 0, data }],
            selections: [{ row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 }],
        }) as SheetsContext;
        ctx.sheetFocused = true;
        ctx.editingCellPosition = [];
        keyDown(ctx, 'ArrowDown', { mod: true });
        expect(ctx.selections?.[0]?.row_focus).toBe(2);
    });
});

// Ctrl+Arrow jumps to the filled cell at the edge of the gap, and Shift with it extends the selection there.
describe('handleGlobalKeyDown — Ctrl+Arrow in each direction', () => {
    function centered() {
        const x: Cell = { v: 'x', m: 'x' };
        const data: (Cell | null)[][] = [
            [null, null, x, null, null],
            [null, null, null, null, null],
            [x, null, x, null, x],
            [null, null, null, null, null],
            [null, null, x, null, null],
        ];
        const ctx = contextFactory({
            sheets: [{ name: 'Sheet1', id: 'id_1', order: 0, data }],
            selections: [{ row: [2, 2], column: [2, 2], row_focus: 2, column_focus: 2 }],
        }) as SheetsContext;
        ctx.sheetFocused = true;
        ctx.editingCellPosition = [];
        return ctx;
    }

    test('each arrow moves the focus to the edge of the gap', () => {
        const focusAfter = (key: string) => {
            const ctx = centered();
            keyDown(ctx, key, { mod: true });
            return [ctx.selections?.[0]?.row_focus, ctx.selections?.[0]?.column_focus];
        };
        expect(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].map(focusAfter)).toEqual([
            [0, 2],
            [4, 2],
            [2, 0],
            [2, 4],
        ]);
    });

    test('Shift extends the selection to the edge', () => {
        const rangeAfter = (key: string) => {
            const ctx = centered();
            keyDown(ctx, key, { mod: true, shiftKey: true });
            return [ctx.selections?.[0]?.row, ctx.selections?.[0]?.column];
        };
        expect(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].map(rangeAfter)).toEqual([
            [
                [0, 2],
                [2, 2],
            ],
            [
                [2, 4],
                [2, 2],
            ],
            [
                [2, 2],
                [0, 2],
            ],
            [
                [2, 2],
                [2, 4],
            ],
        ]);
    });
});

// Tab while editing commits the cell and moves right, Shift+Tab left, as Enter commits and moves
// down: Google's behavior. The keydown returned early and the edit stayed open.
describe('handleGlobalKeyDown — Tab while editing', () => {
    function editing(text: string) {
        const ctx = listContext(null);
        ctx.editingCellPosition = [1, 1];
        const cellInput = win.document.createElement('div') as unknown as HTMLDivElement;
        cellInput.innerText = text;
        ctx.getRefs().cellInput.current = cellInput;
        const applied: Op[][] = [];
        return { ctx, cellInput, applied, apply: (ops: Op[]) => applied.push(ops) > 0 };
    }

    test('Tab types the edit into its cell, ends it and moves right', () => {
        const { ctx, cellInput, applied, apply } = editing('42');
        expect(keyDown(ctx, 'Tab', { cellInput, apply })).toBe(true);
        expect(applied).toEqual([[{ kind: 'input', sheet: ctx.currentSheetId, cells: [[1, 1, { v: 42 }]] }]]);
        expect(ctx.warning).toBeUndefined();
        expect(ctx.editingCellPosition).toEqual([]);
        expect(ctx.selections?.[0]).toMatchObject({ row_focus: 1, column_focus: 2 });
    });

    test('Shift+Tab types the edit the same way and moves left', () => {
        const { ctx, cellInput, applied, apply } = editing('north');
        keyDown(ctx, 'Tab', { cellInput, shiftKey: true, apply });
        expect(applied).toEqual([[{ kind: 'input', sheet: ctx.currentSheetId, cells: [[1, 1, { v: 'north' }]] }]]);
        expect(ctx.selections?.[0]).toMatchObject({ row_focus: 1, column_focus: 0 });
    });

    // A reload makes the grid read-only for a moment; the edit waits for it, its text kept.
    test('a read-only grid that still holds an open edit types nothing and keeps the edit open where it is', () => {
        for (const key of ['Tab', 'Enter']) {
            const { ctx, cellInput, applied, apply } = editing('42');
            ctx.allowEdit = false;
            keyDown(ctx, key, { cellInput, apply });
            expect(applied).toEqual([]);
            expect(ctx.editingCellPosition).toEqual([1, 1]);
            expect(ctx.selections?.[0]).toMatchObject({ row_focus: 1, column_focus: 1 });
        }
    });

    test('a formula too long to store is refused with the edit kept open where it is, as in Excel', () => {
        for (const key of ['Tab', 'Enter']) {
            const { ctx, cellInput, applied, apply } = editing(`=${'1+'.repeat(5_000)}1`);
            keyDown(ctx, key, { cellInput, apply });
            expect(applied).toEqual([]);
            expect(ctx.warning).toBe('This formula is too long.');
            expect(ctx.editingCellPosition).toEqual([1, 1]);
            expect(ctx.selections?.[0]).toMatchObject({ row_focus: 1, column_focus: 1 });
        }
    });
});

// Ctrl+; puts the date into the closed editor and Ctrl+Shift+; the time, as in Excel. Nothing is written until the
// edit commits.
describe('handleGlobalKeyDown — the date and time shortcuts', () => {
    // Just after midnight in Amsterdam, where the date in UTC is still the day before.
    const originalTz = process.env.TZ;
    beforeEach(() => {
        process.env.TZ = 'Europe/Amsterdam';
        setSystemTime(new Date(2026, 0, 5, 0, 7));
    });
    // bun test runs in UTC with TZ unset, and neither deleting TZ nor assigning undefined brings UTC back.
    afterEach(() => {
        process.env.TZ = originalTz ?? 'UTC';
        setSystemTime();
    });

    function filled() {
        const ctx = listContext(null);
        const data = ctx.sheets[0].data;
        if (data) data[1][1] = { v: 'keep', m: 'keep' };
        const cellInput = win.document.createElement('div') as unknown as HTMLDivElement;
        ctx.getRefs().cellInput.current = cellInput;
        return { ctx, cellInput };
    }

    test('opens with the date and leaves the cell as it was, so Escape restores it', () => {
        const { ctx, cellInput } = filled();
        keyDown(ctx, ';', { mod: true, cellInput });
        expect(ctx.editingCellPosition).toEqual([1, 1]);
        expect(cellInput.textContent).toBe('2026-01-05');
        expect(ctx.sheets[0].data?.[1][1]?.v).toBe('keep');
    });

    test('with Shift opens with the time, whichever key the layout reports', () => {
        for (const key of [':', ';']) {
            const { ctx, cellInput } = filled();
            keyDown(ctx, key, { mod: true, shiftKey: true, cellInput });
            expect(cellInput.textContent).toBe('00:07');
        }
    });

    test('a layout that types : without Shift opens with the time too', () => {
        const { ctx, cellInput } = filled();
        keyDown(ctx, ':', { mod: true, cellInput });
        expect(cellInput.textContent).toBe('00:07');
    });

    test('a typed key opens the filled cell empty, for the key to type over, and writes nothing', () => {
        const { ctx, cellInput } = filled();
        keyDown(ctx, 'x', { cellInput });
        expect(ctx.editingCellPosition).toEqual([1, 1]);
        expect(cellInput.textContent).toBe('');
        expect(ctx.sheets[0].data?.[1][1]?.v).toBe('keep');
    });

    test('a read-only viewer opens nothing', () => {
        const { ctx, cellInput } = filled();
        ctx.allowEdit = false;
        keyDown(ctx, ':', { ctrlKey: true, shiftKey: true, cellInput });
        expect(ctx.editingCellPosition).toEqual([]);
        expect(ctx.sheets[0].data?.[1][1]?.v).toBe('keep');
    });
});

// A peer's row delete can take the selection away. A key typed then has no cell to open, so it must not pile up in the
// hidden editor, and Enter and Tab do nothing.
// A browser reports a key an IME takes as keyCode 229. Chrome sends isComposing with it, and Safari sends the Enter that
// confirms a composition after compositionend, so with isComposing false.
describe('handleGlobalKeyDown — a key during a composition', () => {
    function closedOn(cell: Cell | null) {
        const ctx = contextFactory({ selections: selectionFactory([1, 1], [1, 1], 1, 1) }) as SheetsContext;
        ctx.sheetFocused = true;
        ctx.editingCellPosition = [];
        const data = ctx.sheets[0].data;
        if (!data) throw new Error('no data');
        data[1][1] = cell;
        const cellInput = win.document.createElement('div') as unknown as HTMLDivElement;
        ctx.getRefs().cellInput.current = cellInput;
        return { ctx, cellInput, cell: () => data[1][1] };
    }

    function imeKey(ctx: Context, cellInput: HTMLDivElement, key: string, isComposing: boolean, altKey = false) {
        let prevented = false;
        const e = {
            target: cellInput,
            key,
            code: key,
            keyCode: 229,
            isComposing,
            altKey,
            ctrlKey: false,
            metaKey: false,
            shiftKey: false,
            preventDefault() {
                prevented = true;
            },
            stopPropagation() {},
        } as unknown as KeyboardEvent;
        handleGlobalKeyDown(ctx, () => true, cellInput, e, ctx.allowEdit);
        return prevented;
    }

    test('the 229 key on a closed filled cell opens it empty, for the composition to type into', () => {
        const { ctx, cellInput, cell } = closedOn({ v: 'old', m: 'old' });
        cellInput.textContent = 'stale';
        imeKey(ctx, cellInput, 'Process', false);
        expect(ctx.editingCellPosition).toEqual([1, 1]);
        expect(cellInput.textContent).toBe('');
        expect(cell()?.v).toBe('old');
    });

    test('an Android key on a closed cell opens it too', () => {
        const { ctx, cellInput } = closedOn({ v: 'old', m: 'old' });
        imeKey(ctx, cellInput, 'Unidentified', false);
        expect(ctx.editingCellPosition).toEqual([1, 1]);
    });

    test('a dead key typed with Option on a closed cell opens it too', () => {
        const { ctx, cellInput } = closedOn({ v: 'old', m: 'old' });
        imeKey(ctx, cellInput, 'Dead', false, true);
        expect(ctx.editingCellPosition).toEqual([1, 1]);
    });

    for (const key of ['Enter', 'Tab', 'ArrowDown', 'ArrowRight']) {
        test(`${key} that the IME takes leaves the cell open and the selection where it is`, () => {
            const { ctx, cellInput, cell } = closedOn({ v: 'old', m: 'old' });
            imeKey(ctx, cellInput, 'Process', false);
            cellInput.textContent = '日本語';
            expect(imeKey(ctx, cellInput, key, true)).toBe(false);
            expect(ctx.editingCellPosition).toEqual([1, 1]);
            expect(ctx.selections?.[0].row_focus).toBe(1);
            expect(ctx.selections?.[0].column_focus).toBe(1);
            expect(cellInput.textContent).toBe('日本語');
            expect(cell()?.v).toBe('old');
        });
    }

    test("Safari's confirming Enter, after compositionend, leaves the cell open too", () => {
        const { ctx, cellInput, cell } = closedOn(null);
        imeKey(ctx, cellInput, 'Process', false);
        cellInput.textContent = '日本語';
        imeKey(ctx, cellInput, 'Enter', false);
        expect(ctx.editingCellPosition).toEqual([1, 1]);
        expect(cell()).toBeNull();
    });

    test('a composing key on a closed cell does nothing', () => {
        const { ctx, cellInput } = closedOn({ v: 'old', m: 'old' });
        imeKey(ctx, cellInput, 'Enter', true);
        expect(ctx.editingCellPosition).toEqual([]);
        expect(ctx.selections?.[0].row_focus).toBe(1);
    });

    test('the real Enter after the composition ends the edit and moves down', () => {
        const { ctx, cellInput } = closedOn(null);
        imeKey(ctx, cellInput, 'Process', false);
        cellInput.textContent = '日本語';
        imeKey(ctx, cellInput, 'Enter', true);
        const applied: Op[][] = [];
        keyDown(ctx, 'Enter', { cellInput, apply: (ops) => applied.push(ops) > 0 });
        expect(ctx.editingCellPosition).toEqual([]);
        expect(applied).toEqual([[{ kind: 'input', sheet: ctx.currentSheetId, cells: [[1, 1, { v: '日本語' }]] }]]);
        expect(ctx.selections?.[0].row_focus).toBe(2);
    });
});

describe('handleGlobalKeyDown — no selection', () => {
    function unselected() {
        const ctx = listContext(null);
        ctx.selections = undefined;
        return ctx;
    }

    test('a typed key opens no cell and types nothing', () => {
        const ctx = unselected();
        expect(keyDown(ctx, 'x')).toBe(true);
        expect(ctx.editingCellPosition).toEqual([]);
    });

    test('a key typed into another field of the workbook still reaches it', () => {
        const ctx = unselected();
        const field = win.document.createElement('input') as unknown as EventTarget;
        expect(keyDown(ctx, 'x', { target: field })).toBe(false);
    });

    test('Enter and Tab do nothing and log nothing', () => {
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        const ctx = unselected();
        keyDown(ctx, 'Enter');
        keyDown(ctx, 'Tab');
        const logged = errors.mock.calls.length;
        errors.mockRestore();
        expect(logged).toBe(0);
        expect([ctx.selections, ctx.editingCellPosition]).toEqual([undefined, []]);
    });
});

// A letter shortcut matches the letter the layout types. On Dvorak c sits on the physical I key and x on the B key.
describe('handleGlobalKeyDown — letter shortcuts', () => {
    function lettersContext() {
        const ctx = contextFactory({
            sheets: [{ name: 'Sheet1', id: 'id_1', order: 0, data: [[{ v: 'Item 1', m: 'Item 1' }]] }],
            selections: [{ row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 }],
        }) as SheetsContext;
        ctx.sheetFocused = true;
        ctx.editingCellPosition = [];
        return ctx;
    }

    test('⌘B, ⌘I and ⌘U turn their style on over the selection, and ⌘\\ clears its formatting', () => {
        const written = ['b', 'i', 'u', '\\'].map((letter) => {
            const applied: Op[][] = [];
            keyDown(lettersContext(), letter, { mod: true, apply: (ops) => applied.push(ops) > 0 });
            const op = applied[0]?.[0];
            return op?.kind === 'format' && 'ranges' in op ? [op.set, op.clear?.length] : op;
        });
        expect(written).toEqual([
            [{ bl: 1 }, 0],
            [{ it: 1 }, 0],
            [{ un: 1 }, 0],
            [{}, LOOK_KEYS.length],
        ]);
    });

    // The first selected line fills the rest, a copy with no series; one line alone takes the line before it, as in Excel.
    test('⌘D fills the selection down from its first row, and ⌘R right from its first column', () => {
        const filled = (letter: string, row: number[], column: number[]) => {
            const ctx = lettersContext();
            ctx.selections = [{ row, column, row_focus: row[0], column_focus: column[0] }];
            const applied: Op[][] = [];
            keyDown(ctx, letter, { mod: true, apply: (ops) => applied.push(ops) > 0 });
            // The selection stays, and its active cell with it, as in Excel.
            expect(ctx.selections).toEqual([{ row, column, row_focus: row[0], column_focus: column[0] }]);
            const input = applied[0]?.find((op) => op.kind === 'input');
            if (!input) return undefined;
            const cells = input.cells?.map(([r, c, content]) => [[r, c, r, c], content]) ?? [];
            return [...(input.runs ?? []), ...cells];
        };
        expect(filled('d', [0, 2], [0, 0])).toEqual([[[1, 0, 2, 0], { v: 'Item 1' }]]);
        expect(filled('d', [1, 1], [0, 0])).toEqual([[[1, 0, 1, 0], { v: 'Item 1' }]]);
        expect(filled('r', [0, 0], [0, 2])).toEqual([[[0, 1, 0, 2], { v: 'Item 1' }]]);
        expect(filled('r', [0, 0], [1, 1])).toEqual([[[0, 1, 0, 1], { v: 'Item 1' }]]);
        expect(filled('d', [0, 0], [0, 0])).toBeUndefined();
        expect(filled('r', [0, 0], [0, 0])).toBeUndefined();
    });

    test('a read-only grid says nothing for the same keys and writes nothing', () => {
        for (const letter of ['b', 'i', 'u', 'd', 'r']) {
            const ctx = lettersContext();
            ctx.allowEdit = false;
            keyDown(ctx, letter, { mod: true });
            expect(ctx.warning).toBeUndefined();
        }
    });

    test('Delete empties the selection', () => {
        const batches: Op[][] = [];
        keyDown(lettersContext(), 'Delete', { apply: (ops) => batches.push(ops) > 0 });
        expect(batches).toEqual([[{ kind: 'input', sheet: 'id_1', runs: [[[0, 0, 0, 0], null]] }]]);
    });

    test('⌘V lets the browser fire its paste', () => {
        expect(keyDown(lettersContext(), 'v', { mod: true })).toBe(false);
    });

    // Chrome and Firefox paste plain text on ⇧⌘V, Safari on ⌥⇧⌘V, where Option types another character.
    test.each<[string, string, { shiftKey?: boolean; altKey?: boolean }, boolean]>([
        ['⇧⌘V', 'v', { shiftKey: true }, false],
        ['⌥⇧⌘V', isMac ? '◊' : 'v', { shiftKey: true, altKey: true }, false],
        ['⇧⌘K', 'k', { shiftKey: true }, true],
    ])('%s reaches the browser only when it is a plain paste', (_, key, modifiers, prevented) => {
        const code = `Key${key === 'k' ? 'K' : 'V'}`;
        expect(keyDown(lettersContext(), key, { mod: true, code, ...modifiers })).toBe(prevented);
    });

    test('⌘A selects the whole sheet', () => {
        const ctx = lettersContext();
        keyDown(ctx, 'a', { mod: true });
        expect(ctx.selections?.[0]).toMatchObject({ row_select: true, column_select: true });
        // The copy knows its lines are whole, so they stay whole when a peer inserts one.
        keyDown(ctx, 'c', { mod: true });
        expect(ctx.copyState?.copyRange).toMatchObject([{ row_select: true, column_select: true }]);
    });

    test('⌘C on Dvorak copies, and lets the browser fire its copy event', () => {
        const ctx = lettersContext();
        expect(keyDown(ctx, 'c', { mod: true, code: 'KeyI' })).toBe(false);
        expect(ctx.copyState?.copyRange).toEqual([{ row: [0, 0], column: [0, 0] }]);
    });

    test('⌘X on Dvorak cuts, and does not bold', () => {
        const ctx = lettersContext();
        keyDown(ctx, 'x', { mod: true, code: 'KeyB' });
        expect([ctx.copyState?.cut, ctx.warning]).toEqual([true, undefined]);
    });

    // The key sits where a US keyboard has the letter of a shortcut, and types another letter or one from another script.
    test.each<[string, string, string, object | undefined]>([
        ['Dvorak ⌘P', 'p', 'KeyR', undefined],
        ['Dvorak ⌘G', 'g', 'KeyU', undefined],
        ['Colemak ⌘S', 's', 'KeyD', undefined],
        ['Colemak ⌘U', 'u', 'KeyI', { un: 1 }],
        ['Russian ⌘И', 'и', 'KeyB', { bl: 1 }],
    ])('%s goes by the letter it types, and by its place where that is no Latin letter', (_, letter, code, set) => {
        const applied: Op[][] = [];
        const ctx = lettersContext();
        ctx.selections = [{ row: [0, 2], column: [0, 2], row_focus: 0, column_focus: 0 }];
        keyDown(ctx, letter, { mod: true, code, apply: (ops) => applied.push(ops) > 0 });
        const op = applied[0]?.[0];
        expect(op?.kind === 'format' && 'ranges' in op ? op.set : op).toEqual(set);
    });
});

describe('handleGlobalKeyDown — a key on a closed cell', () => {
    test.each([
        ['a letter the browser gives no code', 'é', { keyCode: 0 }],
        ['a € typed with AltGr', '€', { keyCode: 69 }],
        ['a dead key', 'Dead', { keyCode: 222 }],
    ])('%s opens it', (_, key, init) => {
        const ctx = listContext(null);
        keyDown(ctx, key, init);
        expect(ctx.editingCellPosition).toEqual([1, 1]);
    });

    test.each([
        ['the Menu key', 'ContextMenu', { keyCode: 93 }],
        ['a volume key', 'AudioVolumeUp', { keyCode: 175 }],
        ['a key the browser does not know', 'Unidentified', { keyCode: 0 }],
        ['a letter held with Alt', 'f', { altKey: true }],
    ])("%s types nothing, so it opens nothing and stays the browser's", (_, key, init) => {
        const ctx = listContext(null);
        expect(keyDown(ctx, key, init)).toBe(false);
        expect(ctx.editingCellPosition).toEqual([]);
    });

    test.each([
        ['stays on a selected chart, which shows its own menu', true],
        ['goes from a pressed header to the grid, which shows the cell menu', false],
    ])('on the Menu key the focus %s', (_, stays) => {
        const ctx = listContext(null);
        const [pressed, cellInput] = [document.createElement('div'), document.createElement('div')];
        for (const element of [pressed, cellInput]) element.tabIndex = 0;
        document.body.append(pressed, cellInput);
        if (stays) ctx.activeObject = { kind: 'chart', id: 'c1' };
        pressed.focus();
        keyDown(ctx, 'ContextMenu', { keyCode: 93, cellInput });
        expect(document.activeElement === pressed).toBe(stays);
        pressed.remove();
        cellInput.remove();
    });
});
