// Each sheet shortcut has one definition: the key that runs it and the label its menu row shows both come from it.
// The table below spells every shortcut out, so a changed definition fails a key test and a label test here.
import { afterEach, expect, test } from 'bun:test';
import { formatForDisplay } from '@tanstack/react-hotkeys';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { openSubmenu } from '@workspace/ui/test/menu-rows';
import { stored } from '../../document';

installHappyDom();

const { act, createElement, createRef } = await import('react');
const { createRoot } = await import('react-dom/client');
const { DocSearchProvider } = await import('@workspace/ui/components/search/doc-search-provider');
const { Workbook } = await import('../../../components/Workbook');
type WorkbookInstance = import('../../../components/Workbook').WorkbookInstance;

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

async function mount() {
    const workbook = createRef<WorkbookInstance>();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const controller = { search: () => [], highlightAll: () => {}, reveal: () => {}, canReplace: true };
    await act(async () => {
        root.render(
            createElement(DocSearchProvider, {
                controller,
                children: createElement(Workbook, {
                    ref: workbook,
                    ...stored({ id: 's1', name: 'One', cells: { A1: 'x' } }),
                    hooks: {},
                }),
            }),
        );
    });
    cleanup = async () => {
        await act(async () => root.unmount());
        container.remove();
    };
    const input = container.querySelector<HTMLDivElement>('#sheet-rich-text-editor');
    if (!input) throw new Error('no cell editor');
    input.focus();
    const a1 = () => workbook.current?.book().sheet('s1')?.value(0, 0) ?? null;
    return { container, input, a1 };
}

async function openMenu(container: HTMLElement, label: string) {
    const trigger = [...container.querySelectorAll('button[aria-haspopup="menu"]')].find(
        (button) => button.textContent === label,
    );
    await act(async () => {
        trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    });
}

// The last-opened menu's rows that show a shortcut, as [label, shortcut].
const shortcutRows = () =>
    [...([...document.querySelectorAll('[role="menu"]')].at(-1)?.querySelectorAll('[role="menuitem"]') ?? [])].flatMap(
        (row) => {
            const shortcut = row.querySelector('[data-slot="dropdown-menu-shortcut"]')?.textContent;
            return shortcut ? [[row.textContent?.replace(shortcut, '').trim(), shortcut]] : [];
        },
    );

test('the Edit menu shows each shortcut the grid answers to', async () => {
    const { container } = await mount();
    await openMenu(container, 'Edit');
    expect(shortcutRows()).toEqual(
        [
            ['Undo', 'Mod+Z'],
            ['Redo', 'Mod+Shift+Z'],
            ['Cut', 'Mod+X'],
            ['Copy', 'Mod+C'],
            ['Paste', 'Mod+V'],
            ['Select all', 'Mod+A'],
            ['Find', 'Mod+F'],
            ['Find and replace', 'Mod+Shift+H'],
        ].map(([label, hotkey]) => [label, formatForDisplay(hotkey)]),
    );
});

test('Format › Text shows the bold, italic and underline shortcuts', async () => {
    const { container } = await mount();
    await openMenu(container, 'Format');
    await openSubmenu('Text');
    expect(shortcutRows()).toEqual(
        [
            ['Bold', 'Mod+B'],
            ['Italic', 'Mod+I'],
            ['Underline', 'Mod+U'],
        ].map(([label, hotkey]) => [label, formatForDisplay(hotkey)]),
    );
});

test('Format shows the clear formatting shortcut', async () => {
    const { container } = await mount();
    await openMenu(container, 'Format');
    expect(shortcutRows()).toEqual([['Clear formatting', formatForDisplay('Mod+\\')]]);
});

// Enter and Space open a focused bar menu. They belong to the bar, so the grid must not open its cell editor too.
test('Enter or Space on a focused bar menu leaves the cell editor closed', async () => {
    const { container } = await mount();
    const edit = [...container.querySelectorAll<HTMLElement>('button[aria-haspopup="menu"]')].find(
        (button) => button.textContent === 'Edit',
    );
    if (!edit) throw new Error('no Edit menu');
    const editorLayer = () => container.querySelector<HTMLElement>('.sheet-input-box')?.style.zIndex;
    expect(editorLayer()).toBe('-1');
    for (const key of ['Enter', ' ']) {
        await act(async () => {
            edit.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        });
        expect(editorLayer()).toBe('-1');
    }
});

// The grid's undo and redo keys step the book back and forth, as the Edit menu's rows do. happy-dom's platform is not a
// Mac, so Mod is Ctrl.
test('Mod+Z undoes an edit on the grid, and Mod+Shift+Z and Ctrl+Y redo it', async () => {
    const { input, a1 } = await mount();
    // The load opens the grid for edits in a frame after the mount.
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    const press = (key: string, init: KeyboardEventInit = {}) =>
        act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
        });
    await press('y');
    input.textContent = 'y';
    await press('Enter');
    expect(a1()).toBe('y');
    await press('z', { code: 'KeyZ', ctrlKey: true });
    expect(a1()).toBe('x');
    await press('z', { code: 'KeyZ', ctrlKey: true, shiftKey: true });
    expect(a1()).toBe('y');
    await press('z', { code: 'KeyZ', ctrlKey: true });
    expect(a1()).toBe('x');
    await press('y', { code: 'KeyY', ctrlKey: true });
    expect(a1()).toBe('y');
});
