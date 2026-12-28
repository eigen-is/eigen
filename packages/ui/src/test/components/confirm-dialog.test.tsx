// A confirm dialog closes once its action succeeds, whatever the action resolves with. One whose action fails stays open
// for another try, unless the server refused it: asking again gets the same no, so the dialog closes and leaves the
// error toast to say why. A question leaves the page the moment it is answered, so the next letter typed lands in the
// field that had the focus.
import { afterEach, expect, mock, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { installHappyDom } from '../happy-dom';
import { renderInDocument } from '../render-in-document';

installHappyDom();

const { act, createElement, useState } = await import('react');
const { AppError, onMutationError } = await import('@workspace/lib/api-error');
const { ConfirmDialog } = await import('../../components/confirm-dialog');

let unmount = async () => {};
afterEach(() => unmount());

async function confirmWith(onConfirm: () => unknown) {
    const onOpenChange = mock((_open: boolean) => {});
    ({ unmount } = await renderInDocument(
        createElement(ConfirmDialog, {
            open: true,
            onOpenChange,
            title: 'Delete team',
            description: 'Delete it?',
            confirmText: 'Delete',
            onConfirm,
        }),
    ));
    const confirm = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === 'Delete');
    if (!confirm) throw new Error('no confirm button');
    await act(async () => {
        confirm.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    return onOpenChange.mock.calls;
}

function confirmFailingWith(status: number) {
    // The mutation hook toasts its failure before the dialog sees it.
    const failure = new AppError({ error: { status, value: 'No' }, status });
    onMutationError(failure);
    return confirmWith(() => Promise.reject(failure));
}

test('an action that resolves with data closes the dialog, even when the data is false', async () => {
    expect(await confirmWith(() => Promise.resolve(false))).toEqual([[false]]);
    await unmount();
    expect(await confirmWith(() => Promise.resolve({ id: 't1' }))).toEqual([[false]]);
});

test('a refused action closes the dialog', async () => {
    expect(await confirmFailingWith(403)).toEqual([[false]]);
});

test('an action that may go through on another try keeps the dialog open', async () => {
    expect(await confirmFailingWith(500)).toEqual([]);
});

test('while its action runs the confirm button shows a spinner, ignores a click and keeps the focus', async () => {
    let finish = () => {};
    const onConfirm = mock(() => new Promise<void>((resolve) => (finish = resolve)));
    const onOpenChange = mock((_open: boolean) => {});
    ({ unmount } = await renderInDocument(
        createElement(ConfirmDialog, {
            open: true,
            onOpenChange,
            title: 'Delete team',
            description: 'Delete it?',
            confirmText: 'Delete',
            onConfirm,
        }),
    ));
    const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('[data-slot="dialog-footer"] button')];
    const [cancel, confirm] = buttons();
    confirm?.focus();
    await act(async () => confirm?.click());
    expect(confirm?.getAttribute('aria-busy')).toBe('true');
    expect(confirm?.disabled).toBe(false);
    expect(cancel?.disabled).toBe(true);
    expect(document.activeElement).toBe(confirm ?? null);
    await act(async () => confirm?.click());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

// What the app's stylesheet does to a closed dialog: it fades out, unless a class hides it.
const CLOSED_DIALOG_STYLES = `
[data-slot^="dialog-"][data-state="closed"] { animation-name: fade-out; }
[class~="data-[state=closed]:hidden"][data-state="closed"] { display: none; }
`;

const press = (label: string) => () =>
    [...document.querySelectorAll('button')].find((button) => button.textContent === label)?.click();

test.each([
    ['Cancel', press('Cancel')],
    ['Confirm', press('Confirm')],
    [
        'Escape',
        () =>
            document.activeElement?.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
            ),
    ],
])('%s takes the question off the page at once and gives the focus back to the field', async (_name, answer) => {
    const styles = document.createElement('style');
    styles.textContent = CLOSED_DIALOG_STYLES;
    document.head.append(styles);
    try {
        let ask = () => {};
        function Page() {
            const [open, setOpen] = useState(false);
            ask = () => setOpen(true);
            return [
                createElement('input', { key: 'field' }),
                createElement(ConfirmDialog, {
                    key: 'question',
                    open,
                    onOpenChange: setOpen,
                    title: 'Delete team',
                    description: 'Delete it?',
                    onConfirm: () => {},
                }),
            ];
        }
        ({ unmount } = await renderInDocument(createElement(Page)));
        document.querySelector('input')?.focus();
        await act(async () => ask());
        const parts = () =>
            [...document.querySelectorAll('[data-slot="dialog-overlay"], [data-slot="dialog-content"]')].map((part) =>
                part.getAttribute('data-slot'),
            );
        expect(parts()).toEqual(['dialog-overlay', 'dialog-content']);

        await act(async () => void answer());
        expect(parts()).toEqual([]);
        await waitUntil(() => document.activeElement?.tagName === 'INPUT', 'the focus back in the field');
    } finally {
        styles.remove();
    }
});
