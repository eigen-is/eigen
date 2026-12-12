// The menu bar's state reads the book: the toolbar shows the anchor cell's look, Format checks its format and
// alignment, Insert and the cell menu offer View comment on a cell the book anchors a card on, Data offers Clear filter
// on a sheet the book holds a filter for, and View lists the book's hidden sheets by name.

import { expect, mock, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { checkRows, openSubmenu } from '@workspace/ui/test/menu-rows';

installHappyDom();

const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => ({ user: { id: 'ada'.padEnd(32, '0'), email: 'ada@example.com' } }),
}));

const { act, createElement, Fragment, useContext } = await import('react');
const { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } = await import(
    '@workspace/ui/components/dropdown-menu'
);
const { renderSheetDialog } = await import('../sheet-dialog');
const { WorkbookContext } = await import('../../../context');
const { FormatToolbar } = await import('../../../components/MenuBar/format-toolbar');
const { FormatMenu } = await import('../../../components/MenuBar/format-menu');
const { InsertMenu } = await import('../../../components/MenuBar/insert-menu');
const { DataMenu } = await import('../../../components/MenuBar/data-menu');
const { ViewMenu } = await import('../../../components/MenuBar/view-menu');
const { useSheetContextMenu } = await import('../../../components/ContextMenu/useSheetContextMenu');
const { workbookOf } = await import('../../book');
const { bookParams } = await import('./book-params');
type SheetSpec = import('../../book').SheetSpec;
type ReactNode = import('react').ReactNode;

const B3 = { row: [2, 2], column: [1, 1], row_focus: 2, column_focus: 1 };
const lifecycle = {
    setOpenCardId: () => {},
    openCardForEdit: () => {},
    updateCard: () => {},
    resolveComment: { mutate: () => {} },
    assignComment: { mutate: () => {} },
    members: [],
    isCardDeleted: () => false,
};

// The host's comment hooks, as the editor gives them, set as the grid renders.
function WithHooks({ children }: { children: ReactNode }) {
    const { refs } = useContext(WorkbookContext);
    refs.hooks.current = {
        commentLifecycle: lifecycle as never,
        onAddComment: () => {},
        getCommentInfo: () => ({ card: { id: 'c1', title: 'A card' }, entry: undefined }) as never,
    };
    return children;
}

// `rows` open in a menu, over a book of these sheets with B3 selected.
const openMenu = (rows: ReactNode, ...specs: SheetSpec[]) =>
    renderSheetDialog(
        () => {},
        { ...bookParams(workbookOf(...specs)), selections: [B3], allowEdit: true },
        () =>
            createElement(
                WithHooks,
                null,
                createElement(
                    DropdownMenu,
                    { open: true },
                    createElement(DropdownMenuTrigger, null, 'Menu'),
                    createElement(DropdownMenuContent, null, rows),
                ),
            ),
    );

const rows = () =>
    [...([...document.querySelectorAll('[role="menu"]')].at(-1)?.querySelectorAll('[role="menuitem"]') ?? [])].map(
        (row) => row.textContent?.trim(),
    );
const checked = () => checkRows().filter(([, state]) => state === 'true');
const button = (label: string) => document.querySelector<HTMLElement>(`button[aria-label="${label}"]`);

test("the toolbar shows the anchor cell's font, size, weight, colors and alignment", async () => {
    const look = { ff: 'Source Serif 4', fs: 18, bl: 1 as const, fc: '#00ff00', bg: '#ff0000', ht: 2 };
    await renderSheetDialog(
        () => {},
        { ...bookParams(workbookOf({ looks: [['B3', look]] })), selections: [B3], allowEdit: true },
        () => createElement(FormatToolbar, { caret: null }),
    );
    expect(document.body.textContent).toContain('Source Serif 4');
    expect(document.querySelector<HTMLInputElement>('input')?.value).toBe('18');
    expect(button('Bold')?.dataset.variant).toBe('secondary');
    expect(button('Italic')?.dataset.variant).toBe('ghost');
    expect(button('Align right')?.dataset.variant).toBe('secondary');
    expect(button('Fill color')?.querySelector<HTMLElement>('[style]')?.style.backgroundColor).toBe('#ff0000');
    expect(button('Text color')?.querySelector<HTMLElement>('[style]')?.style.backgroundColor).toBe('#00ff00');
});

test('with several ranges selected, the toolbar shows the focus cell of the last one', async () => {
    const A1 = { row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 };
    await renderSheetDialog(
        () => {},
        { ...bookParams(workbookOf({ looks: [['B3', { bl: 1 }]] })), selections: [A1, B3], allowEdit: true },
        () => createElement(FormatToolbar, { caret: null }),
    );
    expect(button('Bold')?.dataset.variant).toBe('secondary');
});

test("Format checks the anchor cell's number format and alignment", async () => {
    await openMenu(createElement(FormatMenu), { looks: [['B3', { fa: '0.00%' }]] });
    await openSubmenu('Number');
    expect(checked()).toEqual([['Percent10.12%', 'true']]);
});

test('Format checks the alignment the book gives the anchor cell', async () => {
    await openMenu(createElement(FormatMenu), { looks: [['B3', { ht: 0, vt: 2 }]] });
    await openSubmenu('Alignment');
    expect(checked().map(([label]) => label)).toEqual(['Center', 'Bottom']);
});

test('Format checks Bottom for a cell without a vertical alignment, as the grid draws it there', async () => {
    await openMenu(createElement(FormatMenu), { looks: [['B3', { ht: 0 }]] });
    await openSubmenu('Alignment');
    expect(checked().map(([label]) => label)).toEqual(['Center', 'Bottom']);
});

test('Insert offers View comment on a cell the book anchors a card on, and Comment elsewhere', async () => {
    await openMenu(createElement(InsertMenu), { records: { comment: { c1: { row: 2, column: 1 } } } });
    expect(rows()).toContain('View comment');
    expect(rows()).not.toContain('Comment');
});

test('Insert offers Comment on a cell with no card in the book', async () => {
    await openMenu(createElement(InsertMenu), { records: { comment: { c1: { row: 1, column: 2 } } } });
    expect(rows()).toContain('Comment');
    expect(rows()).not.toContain('View comment');
});

test('Data offers Clear filter on a sheet the book holds a filter for', async () => {
    await openMenu(createElement(DataMenu), { records: { filter: { s1: { rect: [0, 0, 3, 1] } } } });
    expect(rows()).toContain('Clear filter');
});

test('Data offers Create filter on a sheet with no filter', async () => {
    await openMenu(createElement(DataMenu), {});
    expect(rows()).toContain('Create filter');
});

test("View lists the book's hidden sheets by name", async () => {
    await openMenu(createElement(ViewMenu), {}, { name: 'Gone', fields: { hide: 1 } }, { name: 'Shown' });
    await openSubmenu('Hidden sheets');
    expect(rows()).toEqual(['Gone']);
});

// The grid's cell menu, opened on A1.
let openAtPoint: ((x: number, y: number) => void) | undefined;
function CellMenu() {
    const { refs } = useContext(WorkbookContext);
    const menu = useSheetContextMenu('cell');
    openAtPoint = menu.openAtPoint;
    return createElement(Fragment, null, createElement('div', { ref: refs.cellArea }), menu.anchor);
}

const openCellMenu = async (spec: SheetSpec) => {
    await renderSheetDialog(
        () => {},
        {
            ...bookParams(workbookOf(spec)),
            selections: [{ row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 }],
            visibledatarow: [200],
            visibledatacolumn: [200],
            allowEdit: true,
        },
        () => createElement(WithHooks, null, createElement(CellMenu)),
    );
    await act(async () => openAtPoint?.(60, 60));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
};

test("the cell menu offers a card's rows on a cell the book anchors it on", async () => {
    await openCellMenu({ records: { comment: { c1: { row: 0, column: 0 } } } });
    expect(rows()).toContain('View comment');
    expect(rows()).not.toContain('Add comment');
});

test('the cell menu offers Add comment on a cell with no card in the book', async () => {
    await openCellMenu({ records: { comment: { c1: { row: 0, column: 1 } } } });
    expect(rows()).toContain('Add comment');
    expect(rows()).not.toContain('View comment');
});
