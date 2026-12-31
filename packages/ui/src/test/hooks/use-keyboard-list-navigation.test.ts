import { describe, expect, test } from 'bun:test';
import type { MouseEvent as ReactMouseEvent } from 'react';
import type { UseListSelectionReturn } from '../../hooks/use-list-selection';
import type { ContextMenuSource } from '../context-menu-event';
import { contextMenuEvent, KEY_SOURCES, POINTER_SOURCES } from '../context-menu-event';
import { installHappyDom } from '../happy-dom';
import { renderInDocument } from '../render-in-document';

installHappyDom();

const { act, createElement, useRef, useState } = await import('react');
const { createPortal } = await import('react-dom');
const { useKeyboardListNavigation } = await import('../../hooks/use-keyboard-list-navigation');
const { useListSelection } = await import('../../hooks/use-list-selection');

type Row = { id: string };
const ROWS: Row[] = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

// The selection is a frozen stand-in for what useListSelection holds, after ⌘A when no cursor is given.
function selectionOf(ids: string[], cursorId: string | null = null): UseListSelectionReturn<Row> {
    const selectedIds = new Set(ids);
    return {
        selectedIds,
        isSelected: (id) => selectedIds.has(id),
        selectedItems: ROWS.filter((row) => selectedIds.has(row.id)),
        selectedCount: selectedIds.size,
        hasSelection: selectedIds.size > 0,
        select: () => {},
        toggle: () => {},
        selectRange: () => {},
        selectAll: () => {},
        setSelection: () => {},
        clearSelection: () => {},
        cursorId,
        setCursor: () => {},
        handleItemClick: () => {},
    };
}

function find(root: ParentNode, selector: string) {
    const element = root.querySelector(selector);
    if (!element) throw new Error(`no ${selector}`);
    return element;
}

async function keydown(target: Element, key: string, init: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    await act(async () => {
        target.dispatchEvent(event);
    });
    return event;
}

// A list with one row that holds a ⋮ button, and a field portaled out of it to the body, the way a dialog opened from a row's menu sits in
// the list's React tree but not in its DOM. The row at startIndex is open, so the cursor starts there; -1 is the state
// every list starts in. A move opens nothing, as in Drive with no row open. Each callback is
// recorded as `kind:id`. The list sits on a background with a menu of its own, as Drive's does, and its row opens its
// own menu on a right-click.
async function mountList(
    startIndex: number,
    selection?: UseListSelectionReturn<Row>,
    scrollToIndex: (index: number) => void = () => {},
) {
    const calls: string[] = [];
    function Harness() {
        const containerRef = useRef<HTMLDivElement>(null);
        const { handleKeyDown } = useKeyboardListNavigation<Row>({
            items: ROWS,
            activeId: ROWS[startIndex]?.id,
            getId: (item) => item.id,
            onSelect: (id) => calls.push(`open:${id}`),
            onQuickLook: (id) => calls.push(`look:${id}`),
            onDelete: (items) => calls.push(`delete:${items.map((item) => item.id).join()}`),
            onMenu: (item, index) => calls.push(`menu:${item.id}@${index}`),
            shouldNotify: () => false,
            containerRef,
            selection,
            scrollToIndex,
        });
        return createElement(
            'div',
            { onContextMenu: () => calls.push('background') },
            createElement(
                'div',
                { ref: containerRef, tabIndex: 0, onKeyDown: handleKeyDown },
                createElement(
                    'div',
                    {
                        'data-row': '',
                        tabIndex: -1,
                        onContextMenu: (e: ReactMouseEvent) => {
                            e.preventDefault();
                            e.stopPropagation();
                            calls.push('row');
                        },
                    },
                    createElement('button', { type: 'button', 'data-menu': '' }),
                ),
                createPortal(createElement('input', { 'data-dialog-field': '' }), document.body),
            ),
        );
    }
    const { container, unmount } = await renderInDocument(createElement(Harness));
    // A pointer presses down before its contextmenu, a key doesn't. A key's goes to the element with the focus.
    const contextmenu = async (target: Element, source: ContextMenuSource) => {
        const event = contextMenuEvent(source);
        const byKey = KEY_SOURCES.some((key) => key === source);
        await act(async () => {
            if (byKey && target instanceof HTMLElement) target.focus();
            if (event instanceof PointerEvent && !byKey) {
                const { pointerType, button } = event;
                target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType, button }));
            }
            target.dispatchEvent(event);
        });
        return event;
    };
    return {
        calls,
        list: find(container, '[tabindex]'),
        row: find(container, '[data-row]'),
        menuButton: find(container, '[data-menu]'),
        field: find(document.body, '[data-dialog-field]'),
        contextmenu,
        unmount,
    };
}

async function press(key: string, startIndex: number, selection?: UseListSelectionReturn<Row>): Promise<string[]> {
    const { calls, row, unmount } = await mountList(startIndex, selection);
    await keydown(row, key);
    await unmount();
    return calls;
}

describe('useKeyboardListNavigation delete keys', () => {
    test('Delete and Backspace both delete the open row', async () => {
        expect(await press('Delete', 1)).toEqual(['delete:b']);
        expect(await press('Backspace', 1)).toEqual(['delete:b']);
    });

    test('neither fires with no selection', async () => {
        expect(await press('Delete', -1)).toEqual([]);
        expect(await press('Backspace', -1)).toEqual([]);
    });

    // ⌘A on a list nobody clicked yet selects every row while the cursor stays at -1.
    test('every selected row goes, wherever the cursor is', async () => {
        expect(await press('Delete', -1, selectionOf(['a', 'b', 'c']))).toEqual(['delete:a,b,c']);
        expect(await press('Backspace', 0, selectionOf(['b', 'c'], 'c'))).toEqual(['delete:b,c']);
    });

    test('a row with the cursor alone stays, and the open one goes', async () => {
        expect(await press('Delete', -1, selectionOf([], 'c'))).toEqual([]);
        expect(await press('Delete', 0, selectionOf([], 'c'))).toEqual(['delete:a']);
    });
});

describe('useKeyboardListNavigation Space and Enter', () => {
    test('Space quick-looks and Enter opens the row under the cursor', async () => {
        expect(await press(' ', 1)).toEqual(['look:b']);
        expect(await press('Enter', 1)).toEqual(['open:b']);
    });

    test('neither fires with no selection', async () => {
        expect(await press(' ', -1)).toEqual([]);
        expect(await press('Enter', -1)).toEqual([]);
    });

    test('a cursorless selection acts on the topmost selected row, as Delete does', async () => {
        expect(await press(' ', -1, selectionOf(['b', 'c']))).toEqual(['look:b']);
        expect(await press('Enter', -1, selectionOf(['a', 'b', 'c']))).toEqual(['open:a']);
    });

    test('the cursor still wins over the selection', async () => {
        expect(await press('Enter', 0, selectionOf(['a', 'b', 'c'], 'c'))).toEqual(['open:c']);
    });

    test('on the focused list itself, Enter opens and Space quick-looks', async () => {
        const { calls, list, unmount } = await mountList(1);
        expect((await keydown(list, 'Enter')).defaultPrevented).toBe(true);
        expect((await keydown(list, ' ')).defaultPrevented).toBe(true);
        expect(calls).toEqual(['open:b', 'look:b']);
        await unmount();
    });

    // A picker's form submits on Cmd+Enter, so a row that opened on it too would confirm twice.
    test('Cmd or Ctrl+Enter opens nothing and is left to the form around the list', async () => {
        const { calls, list, unmount } = await mountList(1);
        expect((await keydown(list, 'Enter', { metaKey: true })).defaultPrevented).toBe(false);
        expect((await keydown(list, 'Enter', { ctrlKey: true })).defaultPrevented).toBe(false);
        expect(calls).toEqual([]);
        await unmount();
    });

    test('on a button inside a row, Enter and Space press the button and leave the row alone', async () => {
        const { calls, menuButton, unmount } = await mountList(1);
        for (const key of ['Enter', ' ']) {
            expect((await keydown(menuButton, key)).defaultPrevented).toBe(false);
        }
        expect(calls).toEqual([]);
        await unmount();
    });

    // A row's menu hands the focus back to its ⋮ button when it closes.
    test('a key that moves the cursor off a row’s button hands the focus back, so Enter opens the new row', async () => {
        for (const key of ['ArrowDown', 'End']) {
            const { calls, list, menuButton, unmount } = await mountList(0);
            if (!(menuButton instanceof HTMLElement)) throw new Error('no menu button');
            menuButton.focus();
            await keydown(menuButton, key);
            expect(document.activeElement).toBe(list);
            await keydown(list, 'Enter');
            expect(calls).toEqual([key === 'End' ? 'open:c' : 'open:b']);
            await unmount();
        }
    });
});

// The hook owns the cursor and useListSelection the selection, as in Drive: a click selects and opens a row, and closing
// its detail clears activeId but leaves the row selected.
describe('useKeyboardListNavigation arrows with no cursor', () => {
    async function mountDetailList(columns: number) {
        function Harness() {
            const containerRef = useRef<HTMLDivElement>(null);
            const [activeId, setActiveId] = useState<string>();
            const selection = useListSelection<Row>({ items: ROWS, getId: (item) => item.id });
            const { handleKeyDown } = useKeyboardListNavigation<Row>({
                items: ROWS,
                activeId,
                getId: (item) => item.id,
                onSelect: setActiveId,
                shouldNotify: () => activeId !== undefined,
                containerRef,
                selection,
                columns,
                scrollToIndex: () => {},
            });
            const rows = ROWS.map(({ id }) =>
                createElement('div', {
                    key: id,
                    'data-id': id,
                    'aria-selected': selection.isSelected(id),
                    onClick: (e: ReactMouseEvent) => {
                        selection.handleItemClick(id, e);
                        setActiveId(id);
                    },
                }),
            );
            return createElement(
                'div',
                null,
                createElement('div', { ref: containerRef, tabIndex: 0, onKeyDown: handleKeyDown }, rows),
                activeId && createElement('button', { type: 'button', onClick: () => setActiveId(undefined) }),
            );
        }
        const { container } = await renderInDocument(createElement(Harness));
        const click = (selector: string) =>
            act(async () => {
                find(container, selector).dispatchEvent(new MouseEvent('click', { bubbles: true }));
            });
        return {
            list: find(container, '[tabindex]'),
            openAndClose: async (id: string) => {
                await click(`[data-id="${id}"]`);
                await click('button');
            },
            selected: () =>
                [...container.querySelectorAll('[aria-selected="true"]')].map((row) => row.getAttribute('data-id')),
        };
    }

    test('after the detail closes, Down selects the row after the closed one', async () => {
        const { list, openAndClose, selected } = await mountDetailList(1);
        await openAndClose('b');
        expect(selected()).toEqual(['b']);
        await keydown(list, 'ArrowDown');
        expect(selected()).toEqual(['c']);
    });

    test('Shift+Down extends the selection from the closed row to the next one', async () => {
        const { list, openAndClose, selected } = await mountDetailList(1);
        await openAndClose('b');
        await keydown(list, 'ArrowDown', { shiftKey: true });
        expect(selected()).toEqual(['b', 'c']);
    });

    test('in a grid, Down goes from the closed tile to the one below it', async () => {
        const { list, openAndClose, selected } = await mountDetailList(2);
        await openAndClose('a');
        await keydown(list, 'ArrowDown');
        expect(selected()).toEqual(['c']);
    });

    test('after ⌘A, Up selects only the first row', async () => {
        const { list, selected } = await mountDetailList(1);
        await keydown(list, 'a', { ctrlKey: true, code: 'KeyA' });
        expect(selected()).toEqual(['a', 'b', 'c']);
        await keydown(list, 'ArrowUp');
        expect(selected()).toEqual(['a']);
    });

    test('with nothing selected, Down starts at the first item, also in a grid', async () => {
        const { list, selected } = await mountDetailList(2);
        await keydown(list, 'ArrowDown');
        expect(selected()).toEqual(['a']);
    });
});

describe('useKeyboardListNavigation select all', () => {
    // A Russian keyboard types ф on the key of the A.
    test.each(['a', 'A', 'ф'])('Mod and the A key select every row when the key types %s', async (key) => {
        const selected: string[] = [];
        const selection = { ...selectionOf([]), selectAll: () => selected.push('all') };
        const { list, unmount } = await mountList(0, selection);
        expect((await keydown(list, key, { ctrlKey: true, code: 'KeyA' })).defaultPrevented).toBe(true);
        expect(selected).toEqual(['all']);
        await unmount();
    });
});

// Esc is the list's only while it clears a selection of two or more rows. With one row selected, the open one, the
// list leaves the key alone, so the detail column beside it closes on it.
describe('useKeyboardListNavigation Esc', () => {
    async function pressEscape(ids: string[]) {
        const cleared: string[] = [];
        const selection = { ...selectionOf(ids), clearSelection: () => cleared.push('clear') };
        const { list, unmount } = await mountList(0, selection);
        const event = await keydown(list, 'Escape');
        await unmount();
        return { prevented: event.defaultPrevented, cleared };
    }

    test('with one row selected it keeps the selection and leaves the key to the page', async () => {
        expect(await pressEscape(['a'])).toEqual({ prevented: false, cleared: [] });
    });

    test('with two rows selected it clears them and claims the key', async () => {
        expect(await pressEscape(['a', 'b'])).toEqual({ prevented: true, cleared: ['clear'] });
    });
});

// The list takes the focus a moment after it mounts, so its keys work without a click, but never from a field the user
// types in, such as a picker's name while the picker's folder list opens.
describe('useKeyboardListNavigation focus on mount', () => {
    const afterTheTimer = () => act(async () => new Promise((resolve) => setTimeout(resolve, 150)));

    test('the list takes the focus when nothing holds it', async () => {
        const { list, unmount } = await mountList(-1);
        await afterTheTimer();
        expect(document.activeElement).toBe(list);
        await unmount();
    });

    test('a field the user types in keeps the focus', async () => {
        const { field, unmount } = await mountList(-1);
        if (field instanceof HTMLElement) field.focus();
        await afterTheTimer();
        expect(document.activeElement).toBe(field);
        await unmount();
    });

    test('a menu opened before the timer keeps the focus', async () => {
        const { unmount } = await mountList(-1);
        const menu = document.createElement('div');
        menu.setAttribute('role', 'menu');
        menu.dataset.state = 'open';
        const row = document.createElement('button');
        menu.append(row);
        document.body.append(menu);
        row.focus();
        await afterTheTimer();
        expect(document.activeElement).toBe(row);
        menu.remove();
        await unmount();
    });
});

describe('useKeyboardListNavigation and a dialog opened from the list', () => {
    test('a key pressed in a portaled field is the field’s, and the list neither acts nor claims it', async () => {
        const { calls, field, unmount } = await mountList(1, selectionOf(['b']));
        for (const key of ['Enter', ' ', 'ArrowDown', 'ArrowUp', 'Backspace', 'Escape', 'Home']) {
            const event = await keydown(field, key);
            expect(event.defaultPrevented).toBe(false);
        }
        expect(calls).toEqual([]);
        await unmount();
    });

    // As a question over a dialog closes, its Keep editing button goes and the focus falls to <body> for a moment,
    // before the dialog puts it back in its field. The list takes it back from <body> only while no dialog is open.
    test('the focus that falls to <body> stays for the open dialog, and comes back to the list once it closed', async () => {
        const { list, unmount } = await mountList(-1);
        const dialog = document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        dialog.dataset.state = 'open';
        const keepEditing = document.createElement('button');
        dialog.append(keepEditing);
        document.body.append(dialog);
        const dropFocus = () =>
            act(async () => {
                keepEditing.focus();
                keepEditing.blur();
                await new Promise((resolve) => setTimeout(resolve, 10));
            });
        await dropFocus();
        expect(document.activeElement).toBe(document.body);
        dialog.dataset.state = 'closed';
        await dropFocus();
        expect(document.activeElement).toBe(list);
        dialog.remove();
        await unmount();
    });
});

// A press on text that takes no focus, such as an open mail's body, drops the focus to <body>. Chrome ends a drag that
// selects text when the focus moves during it, so the list takes the focus back only once the pointer is up.
describe('useKeyboardListNavigation and a drag that selects text', () => {
    test('the list leaves the focus on <body> while the pointer is down, and takes it back on release', async () => {
        const { list, unmount } = await mountList(-1);
        const text = document.createElement('p');
        document.body.append(text);
        const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
        await act(async () => {
            if (list instanceof HTMLElement) list.focus();
            text.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
            if (list instanceof HTMLElement) list.blur();
            await settle();
        });
        expect(document.activeElement).toBe(document.body);
        await act(async () => {
            text.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
            await settle();
        });
        expect(document.activeElement).toBe(list);
        text.remove();
        await unmount();
    });
});

// The menu key is Shift+F10 or the ContextMenu key. On Windows and Linux the browser then also sends a contextmenu
// event to whatever has the focus, which may be the list or, once it opened, the row's menu.
describe('useKeyboardListNavigation menu key', () => {
    test('Shift+F10 and the ContextMenu key open the menu of the row under the cursor', async () => {
        for (const [key, init] of [
            ['F10', { shiftKey: true }],
            ['ContextMenu', {}],
        ] as const) {
            const { calls, list, unmount } = await mountList(1);
            expect((await keydown(list, key, init)).defaultPrevented).toBe(true);
            expect(calls).toEqual(['menu:b@1']);
            await unmount();
        }
    });

    test('it opens the topmost selected row with no cursor, and nothing with no row, as Enter does', async () => {
        expect(await press('ContextMenu', -1, selectionOf(['b', 'c']))).toEqual(['menu:b@1']);
        const { calls, list, unmount } = await mountList(-1);
        expect((await keydown(list, 'ContextMenu')).defaultPrevented).toBe(false);
        expect(calls).toEqual([]);
        await unmount();
    });

    // A virtual list draws a row scrolled out of view once its scroll lands: after the key's handler returns, and before
    // the next frame. The test DOM runs a frame's callback at once, so a frame here comes after a timer.
    test('in a virtual list, the menu opens once the row the key scrolled to is drawn', async () => {
        const runAtOnce = globalThis.requestAnimationFrame;
        globalThis.requestAnimationFrame = (callback) => Number(setTimeout(() => callback(performance.now()), 16));
        const drawn = new Set<number>();
        const scrolled: number[] = [];
        const scrollToIndex = (index: number) => {
            scrolled.push(index);
            queueMicrotask(() => drawn.add(index));
        };
        const { calls, list, unmount } = await mountList(1, undefined, scrollToIndex);
        const opened = new Promise<void>((resolve) => {
            const { push } = calls;
            calls.push = (...entries) => {
                for (const entry of entries) push.call(calls, `${entry} ${drawn.has(1) ? 'drawn' : 'not drawn'}`);
                resolve();
                return calls.length;
            };
        });
        await keydown(list, 'ContextMenu');
        await act(() => opened);
        globalThis.requestAnimationFrame = runAtOnce;
        expect([scrolled, calls]).toEqual([[1], ['menu:b@1 drawn']]);
        await unmount();
    });

    test('F10 without Shift is not the menu key', async () => {
        const { calls, list, unmount } = await mountList(1);
        expect((await keydown(list, 'F10')).defaultPrevented).toBe(false);
        expect(calls).toEqual([]);
        await unmount();
    });

    // Each browser sends a key's contextmenu its own way, and to whatever has the focus: the list, or a row's ⋮ that a
    // closing menu gave the focus back to.
    test('a key’s contextmenu in the list opens the row’s menu and never reaches the row or the background', async () => {
        for (const source of KEY_SOURCES) {
            const { calls, list, row, menuButton, contextmenu, unmount } = await mountList(1);
            for (const target of [list, row, menuButton]) {
                expect((await contextmenu(target, source)).defaultPrevented).toBe(true);
            }
            expect(calls).toEqual(['menu:b@1', 'menu:b@1', 'menu:b@1']);
            await unmount();
        }
    });

    // The menu is already open on that row, so the second call changes nothing.
    test('the contextmenu that follows the key opens the same row’s menu at most, never another menu', async () => {
        for (const source of KEY_SOURCES) {
            const { calls, list, contextmenu, unmount } = await mountList(1);
            await keydown(list, 'ContextMenu');
            expect((await contextmenu(list, source)).defaultPrevented).toBe(true);
            expect(calls).toEqual(['menu:b@1', 'menu:b@1']);
            await unmount();
        }
    });

    // Firefox for Android before 129 sends a long press as a plain MouseEvent with button 0, as it sends a key's. The
    // press lands on the row under the finger while the list holds the focus, so it stays the row's.
    test('a long press sent as a plain MouseEvent on a row without the focus stays the row’s', async () => {
        const { calls, list, row, contextmenu, unmount } = await mountList(1);
        if (list instanceof HTMLElement) list.focus();
        await contextmenu(row, 'old-firefox-long-press');
        expect(calls).toEqual(['row']);
        await unmount();
    });

    test('with no row to act on, a key’s contextmenu reaches the background', async () => {
        const { calls, list, contextmenu, unmount } = await mountList(-1);
        expect((await contextmenu(list, 'chrome-key')).defaultPrevented).toBe(false);
        expect(calls).toEqual(['background']);
        await unmount();
    });

    test('a pointer’s contextmenu stays the pointer’s, on a row and below the rows, even right after the key', async () => {
        for (const source of POINTER_SOURCES) {
            const { calls, list, row, contextmenu, unmount } = await mountList(1);
            await contextmenu(row, source);
            await keydown(list, 'ContextMenu');
            expect((await contextmenu(list, source)).defaultPrevented).toBe(false);
            expect(calls).toEqual(['row', 'menu:b@1', 'background']);
            await unmount();
        }
    });
});
