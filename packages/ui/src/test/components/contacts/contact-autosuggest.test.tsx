// A Radix dialog dismisses on Escape from a document capture listener, which runs before the input hears
// the key. Pinned here: Escape with the suggestion list open closes only the list, and the next Escape closes
// the dialog. Cmd+Enter in a form picks the row, and the form saves with that person. Typing on
// starts the pick at the first row again. The box that says the suggestions load waits as every loader does.
import { expect, mock, spyOn, test } from 'bun:test';
import { type } from '../../form-contract';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const realAuth = await import('@workspace/lib/auth');
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => ({ user: null }), useIsGuest: () => false }));
const adam = { kind: 'personal', id: 'adam@example.com', displayName: 'Adam', email: 'adam@example.com' };
const ada = { kind: 'personal', id: 'ada@example.com', displayName: 'Ada', email: 'ada@example.com' };
const realContacts = await import('@workspace/lib/contacts');
mock.module('@workspace/lib/contacts', () => ({
    ...realContacts,
    useContactSuggestions: (query: string) => ({
        suggestions: query === 'a' ? [adam, ada] : query ? [ada] : [],
        isLoading: query === 'slow',
    }),
}));

const { act, createElement, useState } = await import('react');
const { Dialog, DialogContent, DialogDescription, DialogTitle } = await import('../../../components/dialog');
const { ContactAutosuggest } = await import('../../../components/contacts/contact-autosuggest');
const { FormShell } = await import('../../../components/form-shell');

test('Escape with the suggestion list open closes the list, not the dialog', async () => {
    let closed = 0;
    const { unmount } = await renderInDocument(
        createElement(
            Dialog,
            {
                open: true,
                onOpenChange: (open: boolean) => {
                    if (!open) closed += 1;
                },
            },
            createElement(
                DialogContent,
                null,
                createElement(DialogTitle, null, 'Share'),
                createElement(DialogDescription, null, 'Add people'),
                createElement(ContactAutosuggest, {}),
            ),
        ),
    );
    const input = document.querySelector('input');
    if (!input) throw new Error('the autosuggest drew no input');
    await type(input, 'ad');
    expect(document.querySelectorAll('li')).toHaveLength(1);

    const pressEscape = () =>
        act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
    await pressEscape();
    expect(closed).toBe(0);
    expect(document.querySelectorAll('li')).toHaveLength(0);

    await pressEscape();
    expect(closed).toBe(1);
    await unmount();
});

// An add-people form whose list of people is the field's value, as a share dialog's is.
function AddPeople({ onSave }: { onSave: (people: string) => void }) {
    const [people, setPeople] = useState('');
    return createElement(FormShell, {
        onSubmit: () => onSave(people),
        children: createElement(ContactAutosuggest, { value: people, onChange: setPeople }),
    });
}

test('Cmd+Enter with the list open picks the row, and the form saves with that person', async () => {
    const onSave = mock((_people: string) => {});
    const { unmount } = await renderInDocument(createElement(AddPeople, { onSave }));
    const input = document.querySelector('input');
    if (!input) throw new Error('the autosuggest drew no input');
    await act(async () => input.focus());
    await type(input, 'ad');
    expect(document.querySelectorAll('li')).toHaveLength(1);
    await act(async () => {
        input.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }),
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(onSave.mock.calls).toEqual([['Ada <ada@example.com>']]);
    await unmount();
});

test('typing on lights the first row again, so Enter picks it', async () => {
    const onChange = mock((_value: string) => {});
    const { unmount } = await renderInDocument(createElement(ContactAutosuggest, { onChange }));
    const input = document.querySelector('input');
    if (!input) throw new Error('the autosuggest drew no input');
    const press = (key: string) =>
        act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        });
    await type(input, 'a');
    await press('ArrowDown');
    await type(input, 'ada');
    await press('Enter');
    expect(onChange).toHaveBeenLastCalledWith('Ada <ada@example.com>');
    await unmount();
});

// Safari sends the Enter that finishes a Japanese or Chinese word after the composition, told apart by its keyCode alone.
const IME_ENTERS: [string, KeyboardEventInit][] = [
    ['during the composition', { isComposing: true }],
    ['right after it, as in Safari', { keyCode: 229 }],
];

test.each(IME_ENTERS)('an Enter that finishes a word %s neither picks nor submits', async (_name, ime) => {
    const onChange = mock((_value: string) => {});
    const onSubmit = mock((_value: string) => {});
    const { container, unmount } = await renderInDocument(createElement(ContactAutosuggest, { onChange, onSubmit }));
    const input = container.querySelector('input');
    if (!input) throw new Error('the autosuggest drew no input');
    const enter = (init: KeyboardEventInit) =>
        act(async () => {
            input.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }),
            );
        });
    await type(input, 'ad');
    await enter(ime);
    // Nothing to pick: here Enter submits what is typed.
    await type(input, '');
    await enter(ime);
    expect(onChange.mock.calls).toEqual([['ad'], ['']]);
    expect(onSubmit).not.toHaveBeenCalled();
    await enter({});
    expect(onSubmit.mock.calls).toEqual([['']]);
    await unmount();
});

test('the Loading box shows only once the wait lasts', async () => {
    const { container, unmount } = await renderInDocument(createElement(ContactAutosuggest, {}));
    const input = container.querySelector('input');
    if (!input) throw new Error('the autosuggest drew no input');
    await type(input, 'slow');
    expect(container.querySelector('.eigen-late')?.textContent).toBe('Loading...');
    await unmount();
});

test('unmounting right after a blur cancels the close it scheduled', async () => {
    const { unmount } = await renderInDocument(createElement(ContactAutosuggest, {}));
    const input = document.querySelector('input');
    if (!input) throw new Error('the autosuggest drew no input');
    const scheduled = spyOn(globalThis, 'setTimeout');
    const cleared = spyOn(globalThis, 'clearTimeout');
    await act(async () => {
        input.focus();
        input.blur();
    });
    const closeTimer = scheduled.mock.results.at(-1)?.value;
    await unmount();
    expect(cleared).toHaveBeenCalledWith(closeTimer);
    scheduled.mockRestore();
    cleared.mockRestore();
});
