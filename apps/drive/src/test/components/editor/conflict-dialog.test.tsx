// Each button of the File conflict dialog gives its own answer, and Esc or a click outside closes it with none, so a
// stray key never overwrites the file.
import { afterEach, expect, mock, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const { ConflictDialog } = await import('../../../components/editor/conflict-dialog');

const answers = {
    onOpenChange: mock((_open: boolean) => {}),
    onOverwrite: mock(() => {}),
    onReload: mock(() => {}),
    onDownload: mock(() => {}),
};
const answered = () => Object.entries(answers).flatMap(([name, { mock }]) => mock.calls.map(() => name));

afterEach(() => {
    for (const answer of Object.values(answers)) answer.mockClear();
});

// Radix hears a click outside from the next task on.
const nextTask = () => act(() => new Promise((resolve) => setTimeout(resolve, 10)));

test.each([
    ['Download your version', 'onDownload'],
    ['Reload server version', 'onReload'],
    ['Overwrite', 'onOverwrite'],
])('%s answers on its own', async (label, answer) => {
    await renderInDocument(createElement(ConflictDialog, { open: true, ...answers }));
    const button = [...document.querySelectorAll('button')].find(({ textContent }) => textContent === label);
    await act(async () => button?.click());
    expect(answered()).toEqual([answer]);
});

test.each([
    [
        'Esc',
        () =>
            document.activeElement?.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
            ),
    ],
    [
        'a click outside',
        () => {
            const overlay = document.querySelector('[data-slot="dialog-overlay"]');
            overlay?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
            overlay?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
            overlay?.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
        },
    ],
])('%s closes it without an answer', async (_way, close) => {
    await renderInDocument(createElement(ConflictDialog, { open: true, ...answers }));
    await nextTask();
    await act(async () => close());
    await nextTask();
    expect(answered()).toEqual(['onOpenChange']);
    expect(answers.onOpenChange.mock.calls).toEqual([[false]]);
});
