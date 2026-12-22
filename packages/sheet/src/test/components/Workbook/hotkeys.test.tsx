// Each sheet shortcut has one definition: the key that runs it and the label its menu row shows both come from it.
// The table below spells every shortcut out, so a changed definition fails a key test and a label test here.
import { afterEach, expect, test } from 'bun:test';
import { hotkeyLabel } from '@workspace/lib/hotkey-label';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { openSubmenu } from '@workspace/ui/test/menu-rows';
import { stored } from '../../document';
import { workers } from '../../workers';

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
        (
            [
                ['Undo', 'Mod+Z'],
                ['Redo', 'Mod+Shift+Z'],
                ['Cut', 'Mod+X'],
                ['Copy', 'Mod+C'],
                ['Paste', 'Mod+V'],
                ['Paste values only', 'Mod+Shift+V'],
                ['Select all', 'Mod+A'],
                ['Find', 'Mod+F'],
                ['Find and replace', 'Mod+Shift+H'],
            ] as const
        ).map(([label, hotkey]) => [label, hotkeyLabel(hotkey)]),
    );
});

test('Format › Text shows the bold, italic and underline shortcuts', async () => {
    const { container } = await mount();
    await openMenu(container, 'Format');
    await openSubmenu('Text');
    expect(shortcutRows()).toEqual(
        (
            [
                ['Bold', 'Mod+B'],
                ['Italic', 'Mod+I'],
                ['Underline', 'Mod+U'],
            ] as const
        ).map(([label, hotkey]) => [label, hotkeyLabel(hotkey)]),
    );
});

test('Format shows the clear formatting shortcut', async () => {
    const { container } = await mount();
    await openMenu(container, 'Format');
    expect(shortcutRows()).toEqual([['Clear formatting', hotkeyLabel('Mod+\\')]]);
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

const press = (target: HTMLElement, key: string, init: KeyboardEventInit = {}) =>
    act(async () => {
        target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    });

// The frame the Session lands the worker's posts in.
const nextFrame = () => act(() => new Promise((resolve) => setTimeout(resolve, 30)));

// A grid that may edit, A1 typed over with "y". The load opens the grid for edits in a frame after the mount. The
// worker's posts land after the key, as a browser's do: the test's frame runs at once, inside the key's own step.
async function typedOver() {
    const mounted = await mount();
    await nextFrame();
    const key = async (key: string, init: KeyboardEventInit = {}) => {
        workers.keep(true);
        await press(mounted.input, key, init);
        workers.keep(false);
        await act(async () => workers.deliver());
    };
    await key('y');
    mounted.input.textContent = 'y';
    await key('Enter');
    return { ...mounted, key };
}

// The grid's undo and redo keys step the book back and forth, as the Edit menu's rows do. happy-dom's platform is not a
// Mac, so Mod is Ctrl.
test('Mod+Z undoes an edit on the grid, and Mod+Shift+Z and Ctrl+Y redo it', async () => {
    const { key, a1 } = await typedOver();
    expect(a1()).toBe('y');
    await key('z', { code: 'KeyZ', ctrlKey: true });
    expect(a1()).toBe('x');
    await key('z', { code: 'KeyZ', ctrlKey: true, shiftKey: true });
    expect(a1()).toBe('y');
    await key('z', { code: 'KeyZ', ctrlKey: true });
    expect(a1()).toBe('x');
    await key('y', { code: 'KeyY', ctrlKey: true });
    expect(a1()).toBe('y');
});

test("the Edit menu's Undo and Redo are on only while there is a step to take", async () => {
    const { container, input, key } = await typedOver();
    const steps = async () => {
        await nextFrame();
        await openMenu(container, 'Edit');
        const rows = [...document.querySelectorAll('[role="menu"] [role="menuitem"]')];
        const on = (label: string) =>
            !rows.find((row) => row.textContent?.trim().startsWith(label))?.hasAttribute('data-disabled');
        const shown = [on('Undo'), on('Redo')];
        await press(rows[0] as HTMLElement, 'Escape');
        return shown;
    };
    expect(await steps()).toEqual([true, false]);
    input.focus();
    await key('z', { code: 'KeyZ', ctrlKey: true });
    expect(await steps()).toEqual([false, true]);
});

// An open cell editor leaves the undo keys to the browser, which undoes the typing: the book keeps its last edit and the
// worker is asked for no step.
test('Mod+Z in an open cell editor undoes no edit of the book', async () => {
    const { container, input, key, a1 } = await typedOver();
    await key('q');
    input.textContent = 'q';
    await key('z', { code: 'KeyZ', ctrlKey: true });
    expect(a1()).toBe('y');
    expect(workers.started.at(-1)?.taken.filter((message) => message.t === 'undo')).toEqual([]);
    expect(container.querySelector<HTMLElement>('.sheet-input-box')?.style.zIndex).toBe('19');
});

// A control that closes and leaves the focus on the page, such as the font size box after Enter or the filter menu
// after Apply, still leaves the undo keys to the book.
test('with the focus on the page, Mod+Z undoes and Mod+Shift+Z and Ctrl+Y redo', async () => {
    const { input, a1 } = await typedOver();
    input.blur();
    expect(document.activeElement).toBe(document.body);
    const onPage = async (init: KeyboardEventInit) => {
        workers.keep(true);
        await press(document.body, init.code === 'KeyY' ? 'y' : 'z', init);
        workers.keep(false);
        await act(async () => workers.deliver());
    };
    await onPage({ code: 'KeyZ', ctrlKey: true });
    expect(a1()).toBe('x');
    await onPage({ code: 'KeyZ', ctrlKey: true, shiftKey: true });
    expect(a1()).toBe('y');
    await onPage({ code: 'KeyZ', ctrlKey: true });
    await onPage({ code: 'KeyY', ctrlKey: true });
    expect(a1()).toBe('y');
});

test('a text field of the toolbar keeps Mod+Z for its own typing', async () => {
    const { container, a1 } = await typedOver();
    const box = container.querySelector<HTMLInputElement>('input[aria-label="Font size"]');
    if (!box) throw new Error('no font size box');
    box.focus();
    workers.keep(true);
    await press(box, 'z', { code: 'KeyZ', ctrlKey: true });
    workers.keep(false);
    await act(async () => workers.deliver());
    expect(a1()).toBe('y');
});
