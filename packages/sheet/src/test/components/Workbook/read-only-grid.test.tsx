// A read-only grid offers nothing that a reload would take back: its hidden cell input takes no text, a double click on
// a tab opens no rename, its headers have no resize handle and a freeze bar that takes no press, and its selection has
// no fill handle and no band that moves the cells. A grid that edits has each of them, once its document has loaded,
// and until then its Enter says the sheet is still loading.
import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { documentOf } from '../../document';
import { workers } from '../../workers';

installHappyDom();

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Workbook } = await import('../../../components/Workbook');
const { toast } = await import('sonner');

const toastError = spyOn(toast, 'error');
afterAll(() => toastError.mockRestore());

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

async function mount(allowEdit: boolean) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
        root.render(createElement(Workbook, { stored: documentOf(undefined).stored, allowEdit, hooks: {} }));
    });
    cleanup = async () => {
        await act(async () => root.unmount());
        container.remove();
    };
    return container;
}

async function doubleClickTab(container: HTMLElement) {
    const name = container.querySelector('[role="button"][aria-current] > span');
    if (!name) throw new Error('no tab');
    await act(async () => {
        name.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    return name.getAttribute('contenteditable');
}

const freezeBars = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLElement>('.sheet-cols-freeze-handle, .sheet-rows-freeze-handle')].map(
        (bar) => bar.style.pointerEvents,
    );

// The selection's fill handle and its four move bands, as a fill or a move drag starts from them.
const selectionHandles = (container: HTMLElement) => ({
    fill: container.querySelectorAll('.sheet-cell-selected .sheet-cs-fillhandle').length,
    move: container.querySelectorAll('.sheet-cell-selected .sheet-cs-draghandle').length,
});

const resizeHandles = (container: HTMLElement) =>
    container.querySelectorAll('.sheet-cols-change-size, .sheet-rows-change-size').length;

test('a read-only grid has a cell input that takes no text, no tab rename and no resize or freeze press', async () => {
    const container = await mount(false);
    expect(container.querySelector('#sheet-rich-text-editor')?.getAttribute('contenteditable')).toBe('false');
    expect(await doubleClickTab(container)).toBe('false');
    expect(resizeHandles(container)).toBe(0);
    expect(freezeBars(container)).toEqual(['none', 'none']);
    expect(selectionHandles(container)).toEqual({ fill: 0, move: 0 });
});

test('a grid that edits has each of them', async () => {
    const container = await mount(true);
    expect(container.querySelector('#sheet-rich-text-editor')?.getAttribute('contenteditable')).toBe('true');
    expect(await doubleClickTab(container)).toBe('true');
    expect(resizeHandles(container)).toBe(2);
    expect(freezeBars(container)).toEqual(['', '']);
    expect(selectionHandles(container)).toEqual({ fill: 1, move: 4 });
});

test('a grid that edits takes no text until its document has loaded', async () => {
    workers.keep(true);
    try {
        const container = await mount(true);
        const editable = () => container.querySelector('#sheet-rich-text-editor')?.getAttribute('contenteditable');
        expect(editable()).toBe('false');
        await act(async () => workers.deliver());
        expect(editable()).toBe('true');
    } finally {
        workers.keep(false);
    }
});

test("a writer's Enter before the document has loaded says the sheet is still loading, and a viewer's says nothing", async () => {
    workers.keep(true);
    try {
        for (const allowEdit of [false, true]) {
            toastError.mockClear();
            const container = await mount(allowEdit);
            const input = container.querySelector('#sheet-rich-text-editor');
            await act(async () => {
                input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
            });
            expect(toastError.mock.calls.map(([message]) => message)).toEqual(
                allowEdit ? ['The sheet is still loading.'] : [],
            );
            await cleanup?.();
            cleanup = undefined;
        }
    } finally {
        workers.keep(false);
    }
});
