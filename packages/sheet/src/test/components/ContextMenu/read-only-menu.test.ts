// A read-only grid opens the same right-click menu as a grid that edits, on a cell, a row header, a column header and
// the corner, by right click or long press, with only the rows that write nothing: Copy, and a comment card's View.
// The click selects what it lands on first, as it does when the grid edits.

import { describe, expect, mock, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => ({ user: { id: 'ada'.padEnd(32, '0'), email: 'ada@example.com' } }),
}));

const { act, createElement, Fragment, useContext } = await import('react');
const { renderSheetDialog } = await import('../sheet-dialog');
const { WorkbookContext } = await import('../../../context');
const { useSheetContextMenu } = await import('../../../components/ContextMenu/useSheetContextMenu');
const { workbookOf } = await import('../../book');
const { bookParams } = await import('../readers/book-params');
type SheetMenuArea = import('../../../components/ContextMenu/useSheetContextMenu').SheetMenuArea;

const lifecycle = {
    setOpenCardId: () => {},
    openCardForEdit: () => {},
    updateCard: () => {},
    resolveComment: { mutate: () => {} },
    assignComment: { mutate: () => {} },
    members: [],
    isCardDeleted: () => false,
};

let openAtPoint: ((x: number, y: number) => void) | undefined;

// One area's menu over a stand-in for the cell area, with the host's comment hooks and a card on C3.
function AreaMenu({ area }: { area: SheetMenuArea }) {
    const { refs } = useContext(WorkbookContext);
    refs.hooks.current = {
        commentLifecycle: lifecycle as never,
        onAddComment: () => {},
        getCommentInfo: () => ({ card: { id: 'c1', title: 'A card' }, entry: undefined }) as never,
    };
    const menu = useSheetContextMenu(area);
    openAtPoint = menu.openAtPoint;
    return createElement(Fragment, null, createElement('div', { ref: refs.cellArea }), menu.anchor);
}

// The menu's rows by label, without the shortcut beside a clipboard row. The press lands on C3: the cell area sits at
// the page's corner, its rows 20 px and its columns 30 px.
async function openMenu(area: SheetMenuArea, allowEdit: boolean) {
    const dialog = await renderSheetDialog(
        () => {},
        {
            ...bookParams(workbookOf({ records: { comment: { c1: { row: 2, column: 2 } } } })),
            selections: [{ row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 }],
            visibledatarow: [20, 40, 60, 80],
            visibledatacolumn: [30, 60, 90, 120],
            allowEdit,
        },
        () => createElement(AreaMenu, { area }),
    );
    await act(async () => openAtPoint?.(70, 50));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    const menu = [...document.querySelectorAll('[role="menu"]')].at(-1);
    const rows = [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])].map((row) =>
        row.textContent?.replace(/(⇧?⌘|Ctrl\+).*$/, '').trim(),
    );
    const last = dialog.context().selections?.at(-1);
    return { rows, selected: [last?.row, last?.column] };
}

describe('a read-only grid', () => {
    test('a cell opens Copy and the card’s View, and the press selects the cell', async () => {
        const { rows, selected } = await openMenu('cell', false);
        expect(rows).toEqual(['Copy', 'View comment']);
        expect(selected).toEqual([
            [2, 2],
            [2, 2],
        ]);
    });

    test('a row header opens Copy alone, and selects the row', async () => {
        const { rows, selected } = await openMenu('row', false);
        expect(rows).toEqual(['Copy']);
        expect(selected[0]).toEqual([2, 2]);
    });

    test('a column header opens Copy alone, and selects the column', async () => {
        const { rows, selected } = await openMenu('column', false);
        expect(rows).toEqual(['Copy']);
        expect(selected[1]).toEqual([2, 2]);
    });
    test('the corner opens Copy alone, and selects the whole sheet', async () => {
        const { rows, selected } = await openMenu('corner', false);
        expect(rows).toEqual(['Copy']);
        expect(selected).toEqual([
            [0, 3],
            [0, 3],
        ]);
    });
});

describe('a grid that edits', () => {
    test('the corner opens the clipboard rows alone', async () => {
        const { rows } = await openMenu('corner', true);
        expect(rows).toEqual(['Cut', 'Copy', 'Paste', 'Paste values only']);
    });

    test('a cell opens the clipboard, the inserts, the deletes and the card', async () => {
        const { rows } = await openMenu('cell', true);
        expect(rows).toEqual([
            'Cut',
            'Copy',
            'Paste',
            'Paste values only',
            'Insert 1 row above',
            'Insert 1 column to the left',
            'Insert link',
            'Tick box',
            'Clear contents',
            'Create a filter',
            'Sort range A → Z',
            'Sort range Z → A',
            'View comment',
            'Edit comment',
            'Comment color',
            'Assign to',
            'Resolve comment',
            'Delete row',
            'Delete column',
        ]);
    });

    test('a column header opens its writing rows too', async () => {
        const { rows } = await openMenu('column', true);
        expect(rows).toEqual(expect.arrayContaining(['Cut', 'Copy', 'Paste', 'Hide column', 'Delete column']));
    });
});
