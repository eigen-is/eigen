// The Delete key runs the listing's delete row and no other destructive row, and the menu key opens the menu at the
// row or tile under the cursor. A folder is a drop target only where the view can move items and Move to applies to
// the dragged ones and the folder is in their drive, and a drop moves them in one batch. While a row is open, a key
// that moves the cursor opens the row it lands on, and does nothing on the open row.
import { expect, test } from 'bun:test';
import { DELETE_HOTKEY } from '@workspace/lib/constants/hotkeys';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { DriveAction, DriveActionId } from '@workspace/lib/types/drive-actions';
import { Trash2 } from 'lucide-react';
import type { DragEvent } from 'react';
import type { DriveActionRunner } from '../../../components/drive/drive-action-runner';
import type { UseListSelectionReturn } from '../../../hooks/use-list-selection';
import { drivePath } from '../../drive-path';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const { act, createElement, createRef, useRef, useState } = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');
const { DRIVE_CAPABILITIES } = await import('../../../components/drive/drive-capabilities');
const { useDriveItemController } = await import('../../../components/drive/use-drive-item-controller');

const folder = drivePath({ id: 'folder-1', name: 'Plans', type: 'folder', mimeType: 'inode/directory' });

// No state updates run in a static render, so the selection is a frozen stand-in with the folder selected.
const selection: UseListSelectionReturn<DrivePath> = {
    selectedIds: new Set([folder.id]),
    isSelected: (id) => id === folder.id,
    selectedItems: [folder],
    selectedCount: 1,
    hasSelection: true,
    select: () => {},
    toggle: () => {},
    selectRange: () => {},
    selectAll: () => {},
    setSelection: () => {},
    clearSelection: () => {},
    cursorId: null,
    setCursor: () => {},
    handleItemClick: () => {},
};

const row = (id: DriveActionId, group: DriveAction['group']): DriveAction => ({
    id,
    label: id,
    icon: Trash2,
    group,
    applies: () => true,
});
const moveTo = row('move-to', 'organize');

const destructive = (id: DriveActionId): DriveAction => row(id, 'destructive');

// A runner whose rows are the given ones, recording the ids it runs.
function runner(rows: DriveAction[], onMove?: DriveActionRunner['onMove']) {
    const ran: DriveActionId[] = [];
    const actions: DriveActionRunner = {
        capabilities: DRIVE_CAPABILITIES.browse,
        actionsFor: () => rows,
        run: (id) => ran.push(id),
        onMove,
        onCreateEigenDoc: {},
        dialogs: null,
    };
    return { actions, ran };
}

function render(actions: DriveActionRunner) {
    const seen: { controller: ReturnType<typeof useDriveItemController> | null } = { controller: null };
    function Harness() {
        seen.controller = useDriveItemController({
            items: [folder],
            containerRef: createRef<HTMLElement>(),
            selection,
            actions,
        });
        return null;
    }
    renderToStaticMarkup(createElement(Harness));
    if (!seen.controller) throw new Error('the controller did not render');
    return seen.controller;
}

test('Delete and Backspace run the row that shows the delete key, even after another destructive row', async () => {
    for (const key of ['Delete', 'Backspace']) {
        const { actions, ran } = runner([destructive('rename'), { ...destructive('trash'), shortcut: DELETE_HOTKEY }]);
        function Listing() {
            const containerRef = useRef<HTMLDivElement>(null);
            const { handleKeyDown } = useDriveItemController({ items: [folder], containerRef, selection, actions });
            return createElement('div', { ref: containerRef, tabIndex: 0, onKeyDown: handleKeyDown });
        }
        const { container, unmount } = await renderInDocument(createElement(Listing));
        const list = container.querySelector('[tabindex]');
        await act(async () => {
            list?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        });
        expect(ran).toEqual(['trash']);
        await unmount();
    }
});

test('a folder is a drop target only where the view can move the dragged items', () => {
    expect(render(runner([moveTo]).actions).isValidFolderDrop(folder)).toBe(false);
    expect(render(runner([], () => {}).actions).isValidFolderDrop(folder)).toBe(false);
    expect(render(runner([moveTo], () => {}).actions).isValidFolderDrop(folder)).toBe(true);
});

// Drags the files a, b and c, all selected, onto the target and drops them there. Returns the drop effect the target
// showed while they hovered it and the moves the drop asked for.
async function dragOnto(target: DrivePath) {
    const moves: [string[], string][] = [];
    const { actions } = runner([moveTo], (paths, targetItemId) =>
        moves.push([paths.map(({ id }) => id), targetItemId]),
    );
    const dragged = ['a', 'b', 'c'].map((id) =>
        drivePath({ id, name: `${id}.txt`, type: 'file', mimeType: 'text/plain' }),
    );
    const seen: { controller: ReturnType<typeof useDriveItemController> | null } = { controller: null };
    function Listing() {
        seen.controller = useDriveItemController({
            items: [target, ...dragged],
            containerRef: createRef<HTMLElement>(),
            selection: { ...selection, isSelected: () => true, selectedItems: dragged, selectedCount: 3 },
            actions,
        });
        return null;
    }
    const { unmount } = await renderInDocument(createElement(Listing));
    const dataTransfer = { setData: () => {}, setDragImage: () => {}, effectAllowed: 'none', dropEffect: 'none' };
    const event = { dataTransfer, preventDefault: () => {} } as unknown as DragEvent;
    await act(async () => seen.controller?.drag.getDragProps(dragged[0]).onDragStart(event));
    await act(async () => seen.controller?.getDropProps(target).onDragOver(event));
    const dropEffect = dataTransfer.dropEffect;
    await act(async () => seen.controller?.getDropProps(target).onDrop(event));
    await unmount();
    return { dropEffect, moves };
}

test('a drop of several items onto a folder moves them in one batch', async () => {
    expect(await dragOnto(folder)).toEqual({ dropEffect: 'move', moves: [[['a', 'b', 'c'], folder.id]] });
});

test('a folder in another drive is no drop target, as a move never leaves its drive', async () => {
    for (const elsewhere of [
        { ...folder, ownerId: 'owner-2' },
        { ...folder, mountId: 'other' },
    ]) {
        expect(await dragOnto(elsewhere)).toEqual({ dropEffect: 'none', moves: [] });
    }
});

const FILES = ['a', 'b', 'c', 'd'].map((id) =>
    drivePath({ id, name: `${id}.txt`, type: 'file', mimeType: 'text/plain' }),
);

// The listing as the table and the grid draw it: one element per virtual row, carrying data-index, holding its row or
// its tiles. Each row or tile reports a rect of its own, as the browser would lay it out.
async function renderListing(columns: number, cursorId: string) {
    const seen: { controller: ReturnType<typeof useDriveItemController> | null } = { controller: null };
    function Listing() {
        const containerRef = useRef<HTMLDivElement>(null);
        const controller = useDriveItemController({ items: FILES, activeItemId: cursorId, columns, containerRef });
        seen.controller = controller;
        const rows = Array.from({ length: Math.ceil(FILES.length / columns) }, (_, r) =>
            FILES.slice(r * columns, (r + 1) * columns),
        );
        return createElement(
            'div',
            { ref: containerRef, tabIndex: 0, onKeyDown: controller.handleKeyDown },
            rows.map((row, r) =>
                createElement(
                    'div',
                    { key: r, 'data-index': r },
                    row.map((item) => createElement('div', { key: item.id, 'data-item': item.id })),
                ),
            ),
        );
    }
    const { container, unmount } = await renderInDocument(createElement(Listing));
    // A table's row fills its wrapper, so the wrapper has the row's rect.
    for (const [i, item] of [...container.querySelectorAll('[data-item]')].entries()) {
        const box = columns > 1 ? item : item.parentElement;
        if (box instanceof HTMLElement) box.getBoundingClientRect = () => new DOMRect(i * 100, i * 10, 50, 5);
    }
    const list = container.querySelector('[tabindex]');
    if (!list) throw new Error('no listing');
    await act(async () => {
        list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true }));
    });
    const menu = seen.controller?.contextMenu;
    await unmount();
    return { item: menu?.item?.id, position: menu?.position };
}

test('the menu key opens the menu at the row under the cursor, in the table and in the grid', async () => {
    // The fourth item: the table's fourth row, the grid's second tile on its second row.
    expect(await renderListing(1, 'd')).toEqual({ item: 'd', position: { x: 350, y: 35 } });
    expect(await renderListing(2, 'd')).toEqual({ item: 'd', position: { x: 350, y: 35 } });
    expect(await renderListing(2, 'c')).toEqual({ item: 'c', position: { x: 250, y: 25 } });
});

// A picker's table, such as DriveBrowser's, mounts no row menu. The key must neither open one nor select the cursor's
// row, which in a multi-select picker would replace the rows the user picked.
test('the menu key does nothing in a view without a row menu', async () => {
    const selected: string[] = [];
    const picked: UseListSelectionReturn<DrivePath> = {
        ...selection,
        isSelected: (id) => id === 'a' || id === 'b',
        select: (id) => selected.push(id),
    };
    const seen: { controller: ReturnType<typeof useDriveItemController> | null } = { controller: null };
    function Picker() {
        const containerRef = useRef<HTMLDivElement>(null);
        seen.controller = useDriveItemController({
            items: FILES,
            activeItemId: 'c',
            containerRef,
            selection: picked,
            hasMenu: false,
        });
        return createElement('div', { ref: containerRef, tabIndex: 0, onKeyDown: seen.controller.handleKeyDown });
    }
    const { container, unmount } = await renderInDocument(createElement(Picker));
    selected.length = 0;
    const list = container.querySelector('[tabindex]');
    if (!list) throw new Error('no listing');
    const event = new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true });
    await act(async () => {
        list.dispatchEvent(event);
    });
    expect([event.defaultPrevented, selected, seen.controller?.contextMenu.item]).toEqual([false, [], null]);
    await unmount();
});

// Drive opens a row that is clicked while it is open, so a key that stays on the open row must not count as a click.
test('a key opens the row it moves to, and does nothing on the row already open', async () => {
    const opened: string[] = [];
    function Listing() {
        const containerRef = useRef<HTMLDivElement>(null);
        const [activeItemId, setActiveItemId] = useState('a');
        const { handleKeyDown } = useDriveItemController({
            items: FILES,
            activeItemId,
            containerRef,
            onItemClick: ({ id }) => {
                opened.push(id);
                setActiveItemId(id);
            },
        });
        return createElement('div', { ref: containerRef, tabIndex: 0, onKeyDown: handleKeyDown });
    }
    const { container, unmount } = await renderInDocument(createElement(Listing));
    const list = container.querySelector('[tabindex]');
    const press = (key: string) =>
        act(async () => {
            list?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        });
    await press('Home');
    expect(opened).toEqual([]);
    await press('End');
    await press('End');
    expect(opened).toEqual(['d']);
    await unmount();
});
