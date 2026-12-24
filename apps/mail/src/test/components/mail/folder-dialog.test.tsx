// New folder and Edit folder keep the dialog contract. Edit shows the folder's own name, decoded, and saves the new one
// trimmed under the same parent; a name the server refuses shows under the field until the next letter typed. Delete
// asks first, saying where the mail goes, then closes the dialog at once while the delete runs.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { AppError } from '@workspace/lib/api-error';
import { MAILBOX_NAME_MAX_LENGTH } from '@workspace/lib/constants/mailboxes';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { MaildirMailbox } from '@workspace/lib/types/mail';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const folder = (path: string, flags = ['\\HasNoChildren']): MaildirMailbox => ({ path, flags, total: 0, unread: 0 });

const create = mock(async (_: { name: string }) => folder('Projects'));
const rename = mock(async (_: { mailbox: string; name: string }) => folder('Projects.Clients'));
const remove = mock((_: { mailbox: string }) => {});

const { act, createElement, useState } = await import('react');

// A mutation as a form sees it: a failure stays in `error` until `reset`.
function useFakeMutation<Input, Output>(run: (input: Input) => Promise<Output>) {
    const [error, setError] = useState<unknown>(null);
    const mutateAsync = (input: Input) =>
        run(input).catch((failure: unknown) => {
            setError(failure);
            throw failure;
        });
    return { mutateAsync, error, reset: () => setError(null) };
}

const realMail = { ...(await import('@workspace/lib/mail')) };
mock.module('@workspace/lib/mail', () => ({
    ...realMail,
    useCreateMailbox: () => useFakeMutation(create),
    useRenameMailbox: () => useFakeMutation(rename),
    useDeleteMailbox: () => ({ mutate: remove }),
    useMailAccount: () => ({ ownerId: 'u1', name: 'Jan', address: 'jan@example.com', aliases: [] }),
}));
afterAll(() => {
    mock.module('@workspace/lib/mail', () => realMail);
});

const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { FolderDialog } = await import('../../../components/mail/folder-dialog');

const onCreated = mock((_: MaildirMailbox) => {});
const onOpenChange = mock((_open: boolean) => {});
let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => {
    for (const fn of [create, rename, remove, onCreated, onOpenChange]) fn.mockClear();
});

// The dialog under a parent that owns `open`, as the sidebar does; Move to folder also hands on what it made.
function Harness({ edited, handsOn = true }: { edited: MaildirMailbox | null; handsOn?: boolean }) {
    const [open, setOpen] = useState(true);
    return createElement(FolderDialog, {
        open,
        onOpenChange: (next: boolean) => {
            onOpenChange(next);
            setOpen(next);
        },
        folder: edited,
        onCreated: handsOn ? onCreated : undefined,
    });
}

// In a router, which the dialog asks for the folder on screen.
async function open(edited: MaildirMailbox | null, handsOn = true) {
    const router = createRouter({
        routeTree: createRootRoute({ component: () => createElement(Harness, { edited, handsOn }) }),
        history: createMemoryHistory(),
    });
    await router.load();
    ({ unmount } = await renderInDocument(createElement(RouterProvider, { router })));
}

const dialogTitled = (title: string) =>
    [...document.querySelectorAll('[role="dialog"]')].find((d) => d.querySelector('h2')?.textContent === title);
const button = (dialog: Element | undefined, label: string) =>
    [...(dialog?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
        (b) => (b.textContent || b.getAttribute('aria-label')) === label,
    );
const click = (target: HTMLButtonElement | undefined) =>
    act(async () => {
        if (!target) throw new Error('nothing to click');
        target.click();
    });
const nameField = () => {
    const input = field('Folder name');
    if (!(input instanceof HTMLInputElement)) throw new Error('the dialog has no name field');
    return input;
};
const closed = () => waitUntil(() => onOpenChange.mock.calls.length > 0, 'the dialog to close');

test('New folder keeps the dialog contract', async () => {
    await expectFormContract({
        kind: 'dialog',
        render: () => createElement(Harness, { edited: null }),
        submitLabel: 'Create',
        firstField: 'Folder name',
        onSubmit: create,
        makeChanged: () => type('Folder name', 'Projects'),
        makeInvalid: () => type('Folder name', '   '),
        invalidField: 'Folder name',
    });
});

test('Edit folder keeps the dialog contract', async () => {
    await expectFormContract({
        kind: 'dialog',
        render: () => createElement(Harness, { edited: folder('Projects') }),
        submitLabel: 'Save',
        firstField: 'Folder name',
        onSubmit: rename,
        makeChanged: () => type('Folder name', 'Work'),
        makeInvalid: () => type('Folder name', 'Work.Acme'),
        invalidField: 'Folder name',
    });
});

test('Create hands on the trimmed name and the folder it made', async () => {
    await open(null);
    expect(button(dialogTitled('New folder'), 'Delete folder')).toBeUndefined();
    expect(nameField().maxLength).toBe(MAILBOX_NAME_MAX_LENGTH);
    await type('Folder name', ' Projects ');
    await click(button(dialogTitled('New folder'), 'Create'));
    await closed();
    expect(create.mock.calls).toEqual([[{ name: 'Projects' }]]);
    expect(onCreated.mock.calls).toEqual([[folder('Projects')]]);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test("The sidebar's Create, with nothing to hand on, still makes the folder", async () => {
    await open(null, false);
    await type('Folder name', 'Projects');
    await click(button(dialogTitled('New folder'), 'Create'));
    await closed();
    expect(create.mock.calls).toEqual([[{ name: 'Projects' }]]);
});

test("Edit shows the folder's own name, decoded, and renames it under its parent", async () => {
    await open(folder('Projects.&AMQ-rger'));
    expect(nameField().value).toBe('Ärger');
    await type('Folder name', 'Clients');
    await click(button(dialogTitled('Edit folder'), 'Save'));
    await closed();
    expect(rename.mock.calls).toEqual([[{ mailbox: 'Projects.&AMQ-rger', name: 'Clients' }]]);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test('a name a standard folder has is refused under the field', async () => {
    await open(null);
    await type('Folder name', 'inbox');
    await click(button(dialogTitled('New folder'), 'Create'));
    expect(create).not.toHaveBeenCalled();
    expect(dialogTitled('New folder')?.textContent).toContain('This name is taken by a standard folder');
});

// A mail app can make a folder with a name Eigen refuses, such as Spam beside the Junk folder shown as Spam.
test('Save closes without a rename or an error when the name is as it was, even one Eigen would refuse', async () => {
    await open(folder('Spam'));
    const refusedAtClose: (string | null)[] = [];
    onOpenChange.mockImplementationOnce(() => {
        refusedAtClose.push(nameField().getAttribute('aria-invalid'));
    });
    await click(button(dialogTitled('Edit folder'), 'Save'));
    await closed();
    expect(rename).not.toHaveBeenCalled();
    expect(refusedAtClose).toEqual([null]);
});

test('a name the server refuses shows under the field until the next letter typed', async () => {
    const message = 'A folder with this name already exists';
    create.mockImplementationOnce(async () => {
        throw new AppError({ status: 409, error: { status: 409, value: message } });
    });
    await open(null);
    await type('Folder name', 'Projects');
    await click(button(dialogTitled('New folder'), 'Create'));
    await waitUntil(() => nameField().getAttribute('aria-invalid') === 'true', 'the refusal to show');
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(dialogTitled('New folder')?.textContent).toContain(message);
    expect(nameField().getAttribute('aria-invalid')).toBe('true');

    await type('Folder name', 'Projects 2');
    expect(dialogTitled('New folder')?.textContent).not.toContain(message);
});

test.each([
    ['without subfolders', folder('Projects'), 'Delete Projects? Its mail moves to Trash. This cannot be undone.'],
    [
        'with subfolders',
        folder('Projects', ['\\HasChildren']),
        'Delete Projects? Its mail and the mail of its subfolders move to Trash. This cannot be undone.',
    ],
])('Delete of a folder %s asks first, then closes at once while the delete runs', async (_, edited, question) => {
    await open(edited);
    await click(button(dialogTitled('Edit folder'), 'Delete folder'));
    const confirm = dialogTitled('Delete folder');
    expect(confirm?.querySelector('[data-slot="dialog-description"]')?.textContent).toBe(question);
    expect(confirm?.querySelector('strong')?.textContent).toBe('Projects');

    await click(button(confirm, 'Delete'));
    expect(remove.mock.calls).toEqual([[{ mailbox: 'Projects' }]]);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});
