// Each sheet shortcut has one definition: the key that runs it and the label its menu row shows both come from it.
// The table below spells every shortcut out, so a changed definition fails a key test and a label test here.
import { afterEach, expect, test } from 'bun:test';
import { formatForDisplay } from '@tanstack/react-hotkeys';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { openSubmenu } from '@workspace/ui/test/menu-rows';
import { stored } from '../../state/factories/stored';

installHappyDom();

const { act, createElement, createRef } = await import('react');
const { createRoot } = await import('react-dom/client');
const { DocSearchProvider } = await import('@workspace/ui/components/search/doc-search-provider');
const { Workbook } = await import('../../../components/Workbook');
type Sheet = import('../../../state').Sheet;
type WorkbookInstance = import('../../../components/Workbook').WorkbookInstance;

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

async function mount() {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const workbook = createRef<WorkbookInstance>();
    const data: Sheet[] = [{ id: 's1', name: 'One', order: 0, row: 10, column: 5, celldata: [], config: {} }];
    const controller = { search: () => [], highlightAll: () => {}, reveal: () => {}, canReplace: true };
    await act(async () => {
        root.render(
            createElement(DocSearchProvider, {
                controller,
                children: createElement(Workbook, {
                    ref: workbook,
                    ...stored(data),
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
    const a1 = () => workbook.current?.getAllSheets()[0]?.data?.[0]?.[0];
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
