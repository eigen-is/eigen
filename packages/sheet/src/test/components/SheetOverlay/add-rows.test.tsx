// The add-rows footer under the grid: Add, or Enter in the field, asks for the typed number of rows at the bottom, and
// a count it can't add says why instead of doing nothing. The rows themselves come with the edit door.
import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act, createElement, createRef } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Workbook } = await import('../../../components/Workbook');
const { MAX_SHEET_ROW_COUNT } = await import('../../../engine/defaults');
const { toast } = await import('sonner');
const { stored } = await import('../../document');
type WorkbookInstance = import('../../../components/Workbook').WorkbookInstance;

const toastError = spyOn(toast, 'error');
// The spy goes when the file ends, so a later file's spy starts with no calls of this one's.
afterAll(() => toastError.mockRestore());
let cleanup = async () => {};
afterEach(() => cleanup());

async function mount() {
    toastError.mockClear();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const ref = createRef<WorkbookInstance>();
    await act(async () => root.render(createElement(Workbook, { ref, ...stored({ id: 's1', name: 'One' }) })));
    cleanup = async () => {
        await act(async () => root.unmount());
        container.remove();
    };
    const field = container.querySelector<HTMLInputElement>('input[placeholder="50"]');
    const add = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Add');
    if (!field || !add) throw new Error('no add-rows footer');
    const addRows = async (count: string) => {
        await act(async () => {
            field.value = count;
            add.click();
        });
    };
    const enterRows = async (count: string) => {
        await act(async () => {
            field.value = count;
            field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        });
    };
    return { addRows, enterRows };
}

test('a count that is no number of rows it can add says so', async () => {
    const { addRows } = await mount();
    for (const count of ['0', '-2', 'many', '2.5', ' ', '99999999']) {
        toastError.mockClear();
        await addRows(count);
        expect(toastError.mock.calls).toEqual([[`Enter a number of rows from 1 to ${MAX_SHEET_ROW_COUNT}`]]);
    }
});

test('Enter in the field asks the same', async () => {
    const { enterRows } = await mount();
    await enterRows('many');
    expect(toastError.mock.calls).toEqual([[`Enter a number of rows from 1 to ${MAX_SHEET_ROW_COUNT}`]]);
});
