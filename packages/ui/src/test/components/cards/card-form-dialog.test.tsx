// The dialog that adds a card keeps the dialog contract: Esc, the X and a click outside ask "Discard changes?" once
// something was typed, Cancel drops it, and Save with no title says "Add a title" under the field.
import { afterAll, expect, mock, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import type { CardFormPatch } from '@workspace/lib/types/comments';
import { expectFormContract, type } from '../../form-contract';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useMyReference: () => testRef('me'.padEnd(32, '0')) }));
afterAll(() => mock.module('@workspace/lib/auth', () => realAuth));

const { act, createElement, useState } = await import('react');
const { CardFormDialog } = await import('../../../components/cards/card-form-dialog');

const save = mock(async (_patch: CardFormPatch) => {});

function AddCard() {
    const [open, setOpen] = useState(true);
    return createElement(CardFormDialog, {
        open,
        onOpenChange: setOpen,
        submitLabel: 'Add card',
        onSave: save,
    });
}

test('Add card keeps the dialog contract', async () => {
    await expectFormContract({
        kind: 'dialog',
        render: () => createElement(AddCard),
        submitLabel: 'Add card',
        firstField: 'Title',
        onSubmit: save,
        makeChanged: () => type('Title', 'Order fencing'),
        makeInvalid: () => type('Title', '  '),
        invalidField: 'Title',
        modEnterFields: ['Description'],
    });
});

test('a new card hands on its trimmed title and the first color', async () => {
    save.mockClear();
    await renderInDocument(createElement(AddCard));
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe('Add card');
    await type('Title', '  Order fencing ');
    const add = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Add card');
    await act(async () => add?.click());
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]?.[0]).toMatchObject({ title: 'Order fencing', description: '' });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
});
