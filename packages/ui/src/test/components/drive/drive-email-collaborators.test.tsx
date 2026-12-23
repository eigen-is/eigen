// Email collaborators keeps the dialog contract: a subject seeded with the file's name, cut to the subject's limit, a
// message seeded with the user's signature, and a copy to self. While the settings load, a loader shows above Close,
// and the signature is there once they arrive. A message that says no more than the signature says "Add a message"
// once Send is pressed, and one past the limit says so at once. Send, Cmd+Enter or Ctrl+Enter sends, the message as
// typed: Enter in the subject does nothing, and Enter in the message starts a new paragraph.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import type { Editor } from '@tiptap/react';
import { SHARE_SUBJECT_MAX_LENGTH } from '@workspace/lib/constants/mail';
import { DRIVE_MIME_DOC } from '@workspace/lib/types/drive';
import { drivePath } from '../../drive-path';
import { expectFormContract, type } from '../../form-contract';
import { installHappyDom } from '../../happy-dom';
import { pressEnter } from '../../press-enter';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

type EmailVariables = { pathId: string; subject: string; message: string; sendCopyToSelf: boolean };
const sendEmail = mock(async (_variables: EmailVariables) => {});
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realDrive = { ...(await import('@workspace/lib/drive')) };
const realSpace = { ...(await import('@workspace/lib/space')) };
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    useEmailCollaborators: () => ({ mutateAsync: sendEmail }),
}));
// The settings start loaded, as they are once any app has read them. A test may hold them back until it calls
// settingsArrive, as on a first open right after sign-in.
const SETTINGS = { email: { signatures: [{ html: '<p>Reinder</p>' }] } };
let settingsLoaded = true;
let settingsArrive = () => {};
mock.module('@workspace/lib/space', () => ({
    ...realSpace,
    useSpaceSettings: () => {
        const [loaded, setLoaded] = useState(settingsLoaded);
        settingsArrive = () => setLoaded(true);
        return loaded ? { data: SETTINGS, isLoading: false } : { data: undefined, isLoading: true };
    },
}));
afterAll(() => {
    mock.module('@workspace/lib/drive', () => realDrive);
    mock.module('@workspace/lib/space', () => realSpace);
});

const { act, createElement, useState } = await import('react');
const { DriveEmailCollaborators } = await import('../../../components/drive/drive-email-collaborators');
// The dialog loads its editor on the first open. Loaded here, it is there within that open's settle.
await import('../../../components/editor/light-editor');

const onOpenChange = mock((_open: boolean) => {});
let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => {
    sendEmail.mockReset();
    sendEmail.mockImplementation(async () => {});
    onOpenChange.mockClear();
    settingsLoaded = true;
    fileName = 'Notes.eigendoc';
});

let fileName = 'Notes.eigendoc';

function Harness() {
    const [open, setOpen] = useState(true);
    return createElement(DriveEmailCollaborators, {
        path: drivePath({ id: 'notes', name: fileName, mimeType: DRIVE_MIME_DOC }),
        open,
        onOpenChange: (next: boolean) => {
            onOpenChange(next);
            setOpen(next);
        },
    });
}

async function open() {
    ({ unmount } = await renderInDocument(createElement(Harness)));
    await settle();
}

const dialog = () => document.querySelector('[role="dialog"]');
// A pending button's spinner comes before its label.
const button = (label: string) =>
    [...(dialog()?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
        (b) => b.lastChild?.textContent === label,
    );
const subjectField = () => {
    const input = document.querySelector<HTMLInputElement>('[role="dialog"] input#email-subject');
    if (!input) throw new Error('the dialog has no subject field');
    return input;
};
// Tiptap hangs its editor on the editable element.
const messageEditor = (): Editor => {
    const editable: (HTMLElement & { editor?: Editor }) | null = document.querySelector('[role="dialog"] .ProseMirror');
    if (!editable?.editor) throw new Error('the dialog has no message editor');
    return editable.editor;
};
const typeMessage = (text: string) =>
    act(async () => {
        messageEditor().chain().focus('start').insertContent(text).run();
    });
const counter = () =>
    [...(dialog()?.querySelectorAll('span') ?? [])]
        .map((d) => d.textContent)
        .find((text) => /^[\d,]+\/10,000$/.test(text ?? ''));
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

const fieldError = () => dialog()?.querySelector('[data-slot="field-error"]')?.textContent;

test('Email collaborators keeps the dialog contract', async () => {
    await expectFormContract({
        kind: 'dialog',
        render: () => createElement(Harness),
        submitLabel: 'Send',
        firstField: 'Subject',
        onSubmit: sendEmail,
        makeChanged: () => typeMessage('Hi. '),
        // The signature alone says nothing of the user's own.
        makeInvalid: async () => {},
        invalidField: 'Message',
        modEnterFields: ['Message'],
        except: { enter: 'An email can’t be taken back, so plain Enter in the subject doesn’t send it' },
    });
});

test('the dialog shows a subject, a message seeded with the signature, a copy to self, Cancel and Send', async () => {
    await open();
    expect(dialog()?.querySelector('h2')?.textContent).toBe('Email collaborators');
    expect(document.querySelector('label[for="email-subject"]')?.textContent).toBe('Subject');
    expect(subjectField().value).toBe('Notes');
    expect(dialog()?.textContent).toContain('Message');
    expect(messageEditor().getText()).toBe('Reinder');
    expect(document.querySelector('label[for="email-copy-self"]')?.textContent).toBe('Send copy to self');
    expect(document.querySelector('#email-copy-self')?.getAttribute('aria-checked')).toBe('true');
    expect(button('Cancel')).toBeDefined();
    expect(button('Send')).toBeDefined();
});

test('Send hands the subject, the message and the copy on, and closes once it is sent', async () => {
    await open();
    await type('Subject', 'Notes for Monday');
    await typeMessage('Please read this. ');
    await act(async () => button('Send')?.click());
    await settle();
    expect(sendEmail.mock.calls).toEqual([
        [
            {
                pathId: 'notes',
                subject: 'Notes for Monday',
                message: '<p>Please read this. Reinder</p>',
                sendCopyToSelf: true,
            },
        ],
    ]);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test('an emptied subject sends as the file name', async () => {
    await open();
    await type('Subject', '  ');
    await typeMessage('Hi. ');
    await act(async () => button('Send')?.click());
    await settle();
    expect(sendEmail.mock.calls[0]?.[0].subject).toBe('Notes');
});

test("a file's name longer than a subject sends cut to the length the server takes, never in half a character", async () => {
    // The 200th unit is the first half of an emoji, so the cut drops it whole.
    fileName = `${'N'.repeat(SHARE_SUBJECT_MAX_LENGTH - 1)}😀 and more.eigendoc`;
    await open();
    expect(subjectField().value).toBe('N'.repeat(SHARE_SUBJECT_MAX_LENGTH - 1));
    await typeMessage('Hi. ');
    await act(async () => button('Send')?.click());
    await settle();
    expect(sendEmail.mock.calls[0]?.[0].subject).toBe('N'.repeat(SHARE_SUBJECT_MAX_LENGTH - 1));
});

test('a first open before the settings arrive shows the loader and Close alone, then the signature', async () => {
    settingsLoaded = false;
    await open();
    expect(dialog()?.querySelector('[aria-label="Loading"]')).not.toBeNull();
    expect(
        [...(dialog()?.querySelectorAll('[data-slot="dialog-footer"] button') ?? [])].map((b) => b.textContent),
    ).toEqual(['Close']);
    await act(async () => settingsArrive());
    await settle();
    expect(messageEditor().getText()).toBe('Reinder');
    await typeMessage('Hi. ');
    await act(async () => button('Send')?.click());
    await settle();
    expect(sendEmail.mock.calls[0]?.[0].message).toBe('<p>Hi. Reinder</p>');
});

test('Enter in the subject sends nothing, and the dialog stays open', async () => {
    await open();
    await typeMessage('Hi. ');
    await act(async () => pressEnter(subjectField()));
    await settle();
    expect(sendEmail).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
});

test('Enter in the message starts a new paragraph and sends nothing', async () => {
    await open();
    await typeMessage('Hi.');
    await act(async () => {
        messageEditor().view.dom.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
        );
    });
    await settle();
    expect(messageEditor().getHTML()).toBe('<p>Hi.</p><p>Reinder</p>');
    expect(sendEmail).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
});

test('a message with nothing but the signature says Add a message once Send is pressed', async () => {
    await open();
    expect(fieldError()).toBeUndefined();
    await act(async () => button('Send')?.click());
    await settle();
    expect(sendEmail).not.toHaveBeenCalled();
    expect(fieldError()).toBe('Add a message');
    await typeMessage('Hi. ');
    expect(fieldError()).toBeUndefined();
});

test('a message past the limit says so under it at once, and Send sends nothing', async () => {
    await open();
    await typeMessage('y'.repeat(10000));
    expect(counter()).toBe('10,007/10,000');
    expect(fieldError()).toBe('Shorten the message to 10,000 characters');
    expect(messageEditor().view.dom.getAttribute('aria-invalid')).toBe('true');
    await act(async () => button('Send')?.click());
    await settle();
    expect(sendEmail).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(messageEditor().view.dom);
});
