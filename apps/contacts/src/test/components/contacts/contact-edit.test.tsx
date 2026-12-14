// Create contact and Edit contact keep the page contract: the first name has the focus, Enter and Cmd+Enter save once,
// a contact with no name is pointed at, Save shows that it is busy, and leaving with a change asks. A new contact's
// button says Create, an edited one's Save. A card a phone saved with an international address saves here too. In the
// lists, Add puts the cursor in the new row, a row taken out leaves the others as typed, and a wrong address reads
// under its own row until it is right.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { emptyContact } from '@workspace/lib/constants/contact';
import type { Contact, CreateContactInput } from '@workspace/lib/types/contact';
import { expectFormContract, expectFormProbe, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pressEnter } from '@workspace/ui/test/press-enter';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const session = { user: { id: 'u1', email: 'me@test.eigen.is', name: 'Me' } };
const labels = {
    data: [
        { id: 'l1', name: 'Family', color: '#ff0000' },
        { id: 'l2', name: 'Work', color: '#00ff00' },
    ],
};
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realContacts = { ...(await import('@workspace/lib/contacts')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session }));
mock.module('@workspace/lib/contacts', () => ({ ...realContacts, useLabels: () => labels }));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/contacts', () => realContacts);
});

const { act, createElement } = await import('react');
const router = await import('@tanstack/react-router');
const { UploadProvider } = await import('@workspace/ui/components/upload-provider');
const { ContactEdit } = await import('../../../components/contacts/contact-edit');

const ada: Contact = { ...emptyContact, id: 'c1', etag: 'v1', firstName: 'Ada', lastName: 'Lovelace' };
const save = mock(async (_data: CreateContactInput, _etag: string) => {});
let unmount = async () => {};
afterEach(async () => {
    await unmount();
    save.mockClear();
});

// The avatar uploads through the provider every app mounts around its routes.
const page = (contact: Contact, isNew: boolean) => () =>
    createElement(
        UploadProvider,
        null,
        createElement(ContactEdit, { contact, isNew, onSave: save, onCancel: () => {} }),
    );

test('Create contact keeps the page contract', async () => {
    await expectFormContract({
        kind: 'page',
        render: page(emptyContact, true),
        submitLabel: 'Create',
        firstField: 'First name',
        onSubmit: save,
        makeChanged: () => type('First name', 'Fenna'),
        makeInvalid: () => type('First name', '   '),
        invalidField: 'First name',
    });
});

test('Edit contact keeps the page contract', async () => {
    await expectFormContract({
        kind: 'page',
        render: page(ada, false),
        submitLabel: 'Save',
        firstField: 'First name',
        onSubmit: save,
        makeChanged: () => type('Company', 'Analytical Engines'),
        makeInvalid: async () => {
            await type('First name', '');
            await type('Last name', '');
        },
        invalidField: 'First name',
    });
});

test('a contact with an address on an international domain saves', async () => {
    const jan = { ...ada, email: [`jan@m${String.fromCharCode(0xfc)}nchen.de`] };
    await expectFormProbe('enter', {
        kind: 'page',
        render: page(jan, false),
        submitLabel: 'Save',
        firstField: 'First name',
        onSubmit: save,
        makeChanged: () => type('First name', 'Jan'),
    });
});

async function open(fields: Partial<Contact>) {
    const root = router.createRootRoute({ component: page({ ...ada, ...fields }, false) });
    const memory = router.createRouter({ routeTree: root, history: router.createMemoryHistory() });
    await memory.load();
    ({ unmount } = await renderInDocument(createElement(router.RouterProvider, { router: memory })));
}

const rows = (label: string) =>
    [...document.querySelectorAll('label')]
        .filter((tag) => tag.textContent === label)
        .map((tag) => document.getElementById(tag.htmlFor))
        .filter((input) => input instanceof HTMLInputElement);
const row = (label: string, index: number) => {
    const input = rows(label)[index];
    if (!input) throw new Error(`no ${label} ${index}`);
    return input;
};
const buttons = (label: string) =>
    [...document.querySelectorAll('button')].filter((b) => (b.getAttribute('aria-label') ?? b.textContent) === label);
const press = (button: HTMLElement | undefined) =>
    act(async () => {
        button?.focus();
        button?.click();
    });

const pressEnterOn = (target: HTMLElement) =>
    act(async () => {
        target.focus();
        target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });

test('Add puts the cursor in the new row of each list', async () => {
    await open({});
    for (const [index, label] of ['Email address', 'Phone number', 'Street'].entries()) {
        await press(buttons('Add')[index]);
        expect(document.activeElement).toBe(row(label, 1));
    }
});

test('a row taken out leaves the others as typed, and a Save sends them trimmed and without the blanks', async () => {
    await open({ email: ['a@example.org', 'b@example.org', 'c@example.org'] });
    await type(row('Email address', 2), ' cc@example.org ');
    await press(buttons('Remove')[1]);
    expect(rows('Email address').map((input) => input.value)).toEqual(['a@example.org', ' cc@example.org ']);
    await press(buttons('Add')[0]);
    await act(async () => pressEnter(field('First name')));
    expect(save.mock.calls[0]?.[0]).toMatchObject({ email: ['a@example.org', 'cc@example.org'], phone: [] });
});

test('a wrong address reads under its own row until it is right', async () => {
    await open({ email: ['a@example.org', 'nobody'] });
    await act(async () => pressEnter(field('First name')));
    expect(save).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(row('Email address', 1));
    expect(row('Email address', 0).getAttribute('aria-invalid')).not.toBe('true');
    expect(document.body.textContent).toContain('Enter a valid email address');
    await type(row('Email address', 1), 'nobody@example.org');
    expect(document.body.textContent).not.toContain('Enter a valid email address');
});

test('a label picked from the list is added, and one the contact has can not be picked again', async () => {
    await open({ labels: ['l1'] });
    await pressEnterOn(field('Labels'));
    const option = (name: string) =>
        [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent === name);
    expect(option('Family')?.getAttribute('aria-disabled')).toBe('true');
    const work = option('Work');
    if (!work) throw new Error('no Work label');
    await pressEnterOn(work);
    expect(field('Labels').textContent).toBe('Add label');
    await act(async () => pressEnter(field('First name')));
    expect(save.mock.calls[0]?.[0].labels).toEqual(['l1', 'l2']);
});
