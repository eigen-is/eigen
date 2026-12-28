// Delete comment in the grid's cell menu asks through the host's question, as a card's own menu does. The question
// deletes the card it asked about, and either answer gives the focus back to the grid.

import { beforeEach, expect, mock, test } from 'bun:test';
import type { CommentContextMenuItem } from '@workspace/ui/components/comments';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { clickRow } from '@workspace/ui/test/menu-rows';

installHappyDom();

const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => ({ user: { id: 'ada'.padEnd(32, '0'), email: 'ada@example.com' } }),
}));

const { act, createElement, Fragment, useContext } = await import('react');
const { renderSheetDialog } = await import('../sheet-dialog');
const { WorkbookContext } = await import('../../../context');
const { CommentLifecycleDialogs } = await import('@workspace/ui/components/comments');
const { useContextMenu } = await import('@workspace/ui/components/context-menu');
const { useDialogValue } = await import('@workspace/ui/hooks/use-dialog-value');
const { useSheetContextMenu } = await import('../../../components/ContextMenu/useSheetContextMenu');

const card = { id: 'card', title: 'A card', chatName: 'card.eigenchat' };
const cards = new Map([
    [card.id, card],
    ['other', { id: 'other', title: 'Another card', chatName: 'other.eigenchat' }],
]);
const lifecycle = {
    setOpenCardId: () => {},
    openCardForEdit: () => {},
    updateCard: () => {},
    resolveComment: { mutate: () => {} },
    assignComment: { mutate: () => {} },
    members: [],
    isCardDeleted: () => false,
    closeDeleted: () => {},
};

let deleted: string[] = [];
let openAtPoint: ((x: number, y: number) => void) | undefined;

beforeEach(() => {
    deleted = [];
});

// The grid's cell menu beside the dialogs a host mounts for it, as the sheets editor does.
function CellMenu() {
    const { refs } = useContext(WorkbookContext);
    const deleteDialog = useDialogValue<typeof card>();
    const requestDelete = (cardId: string) => {
        const asked = cards.get(cardId);
        if (asked) deleteDialog.openDialog(asked);
    };
    const bundle = { ...lifecycle, deleteDialog, requestDelete } as never;
    refs.hooks.current = {
        commentLifecycle: bundle,
        getCommentInfo: () => ({ card, entry: undefined }) as never,
    };
    const menu = useSheetContextMenu('cell');
    openAtPoint = menu.openAtPoint;
    const dialogs = createElement(CommentLifecycleDialogs, {
        lifecycle: bundle,
        canWrite: true,
        commentContextMenu: useContextMenu<CommentContextMenuItem>(),
        onDelete: (id) => deleted.push(id),
    });
    return createElement(Fragment, null, createElement('div', { ref: refs.cellArea }), menu.anchor, dialogs);
}

// Radix hands the focus on a moment after a menu or a dialog closes.
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

const pressDelete = async () => {
    const data = [[{ v: 1, commentCardIds: ['card'] }]];
    const dialog = await renderSheetDialog(
        () => {},
        {
            allowEdit: true,
            currentSheetId: 'sheet',
            sheets: [{ id: 'sheet', name: 'One', order: 0, data }] as never,
            selections: [{ row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 }],
            visibledatarow: [200],
            visibledatacolumn: [200],
        },
        () => createElement(CellMenu),
    );
    await act(async () => openAtPoint?.(60, 60));
    await settle();
    await clickRow('Delete comment');
    await settle();
    return dialog;
};

test('asks first, by the title of the comment', async () => {
    const dialog = await pressDelete();
    expect(dialog.title()).toBe('Delete comment');
    expect(dialog.dialogs()[0]?.querySelector('p')?.textContent).toBe('Delete the comment A card and its replies?');
    expect(deleted).toEqual([]);
});

test('Cancel keeps the comment and hands the focus to the grid', async () => {
    const dialog = await pressDelete();
    await dialog.click('Cancel');
    await settle();
    expect(deleted).toEqual([]);
    expect(dialog.dialogs()).toEqual([]);
    expect(document.activeElement?.id).toBe('sheet-rich-text-editor');
});

test('Delete deletes the card it asked about and hands the focus to the grid', async () => {
    const dialog = await pressDelete();
    await dialog.click('Delete');
    await settle();
    expect(deleted).toEqual(['card']);
    expect(dialog.dialogs()).toEqual([]);
    expect(document.activeElement?.id).toBe('sheet-rich-text-editor');
});
