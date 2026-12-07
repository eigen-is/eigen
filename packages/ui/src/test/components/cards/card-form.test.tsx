// The card form tells its host whether it changed, so the host's Esc knows when to ask, and a value typed back to what
// it was counts as no change. It compares with what it opened with, so a value the host learns late, such as the
// card's assignee, is no change and Save leaves it alone. Its Description is a named field that shows its placeholder,
// a missing title's message describes the Title field, and a password manager leaves the Title alone.
import { afterAll, expect, mock, test } from 'bun:test';
import type { Reference } from '@workspace/lib/types/owner';
import { type } from '../../form-contract';
import { installHappyDom } from '../../happy-dom';
import { testRef } from '../../reference';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

// Signed out, so the form shows no assignee row of its own.
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => ({ user: null }), useIsGuest: () => false }));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
});

const { act, createElement, useState } = await import('react');
const { CardForm } = await import('../../../components/cards/card-form');

const titleField = () => {
    const input = document.querySelector('input');
    if (!(input instanceof HTMLInputElement)) throw new Error('no Title field');
    return input;
};

test('the form reports a change, and none once the title is typed back', async () => {
    const onChangedChange = mock((_changed: boolean) => {});
    await renderInDocument(
        createElement(CardForm, {
            mode: 'edit',
            initialTitle: 'Audit card',
            initialDescription: 'Plain text',
            onSave: () => {},
            pending: false,
            onCancel: () => {},
            onChangedChange,
        }),
    );
    // The editor rewrites the plain description as html as it loads, which is no change.
    expect(onChangedChange.mock.calls.at(-1)?.[0]).toBe(false);
    await type('Title', 'Audit card, checked');
    expect(onChangedChange.mock.calls.at(-1)?.[0]).toBe(true);
    await type('Title', 'Audit card');
    expect(onChangedChange.mock.calls.at(-1)?.[0]).toBe(false);
});

test('a color picked counts as a change', async () => {
    const onChangedChange = mock((_changed: boolean) => {});
    await renderInDocument(
        createElement(CardForm, { onSave: () => {}, pending: false, onCancel: () => {}, onChangedChange }),
    );
    const swatches = document.querySelectorAll<HTMLElement>('button[style*="background-color"]');
    const other = [...swatches].at(-1);
    if (!other) throw new Error('no color swatch');
    await act(async () => other.click());
    expect(onChangedChange.mock.calls.at(-1)?.[0]).toBe(true);
});

test('Description is named by its label and shows its placeholder', async () => {
    await renderInDocument(
        createElement(CardForm, {
            onSave: () => {},
            pending: false,
            onCancel: () => {},
            onChangedChange: () => {},
            placeholderDescription: 'Add details',
        }),
    );
    const editor = document.querySelector('[contenteditable="true"]');
    const label = document.getElementById(editor?.getAttribute('aria-labelledby') ?? '');
    expect(label?.textContent).toBe('Description');
    expect(editor?.getAttribute('data-placeholder')).toBe('Add details');
});

test('an assignee the host learns after the edit opened is no change, and Save leaves it alone', async () => {
    const onChangedChange = mock((_changed: boolean) => {});
    const onSave = mock((..._args: unknown[]) => {});
    let learn = (_assignee: Reference) => {};
    function LateEntry() {
        const [assignee, setAssignee] = useState<Reference | null>(null);
        learn = setAssignee;
        return createElement(CardForm, {
            mode: 'edit',
            initialTitle: 'Audit card',
            initialAssignee: assignee,
            onSave,
            pending: false,
            onCancel: () => {},
            onChangedChange,
        });
    }
    await renderInDocument(createElement(LateEntry));
    await act(async () => learn(testRef('ada@example.org')));
    expect(onChangedChange.mock.calls.at(-1)?.[0]).toBe(false);
    await type('Title', 'Audit card, checked');
    const save = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Save');
    await act(async () => save?.click());
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0]?.[2]).toBeUndefined();
});

test('Save with no title says so under the field, and the message describes it', async () => {
    await renderInDocument(
        createElement(CardForm, { onSave: () => {}, pending: false, onCancel: () => {}, onChangedChange: () => {} }),
    );
    const save = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Save');
    await act(async () => save?.click());
    const message = document.querySelector('[data-slot="field-error"]');
    expect(message?.textContent).toBe('Add a title');
    expect(titleField().getAttribute('aria-describedby')).toBe(message?.id ?? 'no message');
});

test('a password manager leaves the Title alone', async () => {
    await renderInDocument(
        createElement(CardForm, { onSave: () => {}, pending: false, onCancel: () => {}, onChangedChange: () => {} }),
    );
    expect(titleField().getAttribute('autocomplete')).toBe('off');
    expect(titleField().hasAttribute('data-1p-ignore')).toBe(true);
});
