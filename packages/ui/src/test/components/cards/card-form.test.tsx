// The card form tells its host whether it changed, so the host's Esc knows when to ask, and a value typed back to what
// it was counts as no change. It compares with what it opened with, so a value the host learns late, such as the
// card's assignee, is no change and Save leaves it alone. Its Description is a named field that shows its placeholder,
// a missing title's message describes the Title field, and a password manager leaves the Title alone. A Drive pick made
// twice is one chip, and a document's chip is the link it will be saved as. Its colors look as the filter row's do.
import { afterAll, expect, mock, test } from 'bun:test';
import { EIGEN_STICKIES_COLORS, softMark } from '@workspace/lib/constants/colors';
import { testRef } from '@workspace/lib/test/reference';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_MIME_DOC } from '@workspace/lib/types/drive';
import type { Reference } from '@workspace/lib/types/owner';
import { drivePath } from '../../drive-path';
import { type } from '../../form-contract';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

// Signed out, so the form shows no assignee row of its own.
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => ({ user: null }), useIsGuest: () => false }));
// The picker browses Drive, so the test picks for it.
const realPicker = { ...(await import('../../../components/drive/drive-picker-with-upload')) };
let pick = (_paths: DrivePath[]) => {};
mock.module('../../../components/drive/drive-picker-with-upload', () => ({
    DrivePickerWithUpload: ({ onPickFromDrive }: { onPickFromDrive: typeof pick }) => {
        pick = onPickFromDrive;
        return null;
    },
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('../../../components/drive/drive-picker-with-upload', () => realPicker);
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

test("the color row shows the dots of the filter row, marks the card's color, and saves the paper color", async () => {
    const [first, second] = EIGEN_STICKIES_COLORS[0];
    const onChangedChange = mock((_changed: boolean) => {});
    const onSave = mock((..._args: unknown[]) => {});
    await renderInDocument(
        createElement(CardForm, {
            mode: 'edit',
            initialTitle: 'Audit card',
            initialColor: first.value,
            onSave,
            pending: false,
            onCancel: () => {},
            onChangedChange,
        }),
    );
    const group = document.querySelector('button[aria-pressed]')?.closest('[role="group"]');
    expect(document.getElementById(group?.getAttribute('aria-labelledby') ?? '')?.textContent).toBe('Color');
    const dots = [...document.querySelectorAll<HTMLElement>('button[aria-pressed]')];
    expect(dots.map((dot) => dot.style.backgroundColor)).toEqual(
        EIGEN_STICKIES_COLORS[0].map(({ value }) => softMark(value)),
    );
    const marked = () => dots.filter((dot) => dot.getAttribute('aria-pressed') === 'true').map((dot) => dot.title);
    expect(marked()).toEqual([first.name]);

    await act(async () => dots[1].click());
    expect(marked()).toEqual([second.name]);
    expect(onChangedChange.mock.calls.at(-1)?.[0]).toBe(true);
    const save = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Save');
    await act(async () => save?.click());
    expect(onSave.mock.calls[0]?.[0]).toEqual({ color: second.value });
});

test('Description is named by its label and shows its placeholder', async () => {
    await renderInDocument(
        createElement(CardForm, {
            onSave: () => {},
            pending: false,
            onCancel: () => {},
            onChangedChange: () => {},
        }),
    );
    const editor = document.querySelector('[contenteditable="true"]');
    const label = document.getElementById(editor?.getAttribute('aria-labelledby') ?? '');
    expect(label?.textContent).toBe('Description');
    expect(editor?.getAttribute('data-placeholder')).toBe('Enter description');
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

test('a Drive pick made twice is one chip, a document under the name of its link', async () => {
    const { container } = await renderInDocument(
        createElement(CardForm, {
            onSave: () => {},
            pending: false,
            onCancel: () => {},
            onChangedChange: () => {},
            allowAttachments: true,
        }),
    );
    const report = drivePath({ id: 'file-1', name: 'report.pdf', mimeType: 'application/pdf' });
    const plan = drivePath({ id: 'doc-1', name: 'Plan.eigendoc', type: 'doc', mimeType: DRIVE_MIME_DOC });
    await act(async () => pick([report, plan]));
    await act(async () => pick([plan, report]));
    expect([...container.querySelectorAll('span.truncate')].map((chip) => chip.textContent)).toEqual([
        'report.pdf',
        'Plan',
    ]);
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
