// Create user keeps the dialog contract and turns the username into an address on the server's mail domain, trimmed and
// in lower case. A full address goes whole when it is on the mail domain or a sign-on domain, and is refused under the
// field on any other. For a member on a sign-on domain a switch below the role, on by default, makes an account that
// signs in with the company account only, with no password field and no password sent, and whose address may only use
// letters, digits, dots, hyphens and underscores, checked as typed; its description shows only while it is on.
// Otherwise it suggests a password in clear text, so Chrome fills in no saved login, with a button that copies it. Create with a field missing or wrong names the problem under each field and creates nothing, an address
// the server already has shows under the username, and the dialog shows no form until the server's config has loaded.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { MIN_PASSWORD_LENGTH } from '@workspace/lib/validation';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

type CreateUserInput = { name: string; email: string; password?: string; role: 'admin' | 'member' };
const createUser = mock(async (_input: CreateUserInput) => {});
const writeText = mock(async (_text: string) => {});
const CONFIG = { orgId: 'org-1', mailDomain: 'example.org', ssoDomains: ['acme.com'] };
let config: { data: typeof CONFIG | undefined } = { data: CONFIG };
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAdmin = { ...(await import('@workspace/lib/admin')) };
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/admin', () => ({
    ...realAdmin,
    useCreateUser: () => ({ mutateAsync: createUser, isPending: false }),
}));
mock.module('@workspace/lib/public', () => ({ ...realPublic, usePublicConfig: () => config }));
afterAll(() => {
    mock.module('@workspace/lib/admin', () => realAdmin);
    mock.module('@workspace/lib/public', () => realPublic);
});

const { act, createElement, useState } = await import('react');
const { AppError } = await import('@workspace/lib/api-error');
const { CreateUserDialog } = await import('../../../components/admin/create-user-dialog');

let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => {
    createUser.mockClear();
    writeText.mockClear();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    config = { data: CONFIG };
});

// The dialog under a parent that owns `open`, as the users toolbar does.
function Toolbar() {
    const [open, setOpen] = useState(true);
    return createElement(CreateUserDialog, { open, onOpenChange: setOpen });
}

const fill = async (fields: { Name: string; Username: string; Password: string }) => {
    for (const [label, value] of Object.entries(fields)) await type(label, value);
};
const create = () =>
    act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Create')?.click());
const messageUnder = (label: string) => {
    const id = field(label).getAttribute('aria-describedby');
    return id ? document.getElementById(id)?.textContent : undefined;
};

test('Create user keeps the dialog contract', async () => {
    await expectFormContract({
        kind: 'dialog',
        render: () => createElement(Toolbar),
        submitLabel: 'Create',
        firstField: 'Name',
        onSubmit: createUser,
        makeChanged: () => fill({ Name: 'Ada', Username: 'ada', Password: 'correct horse' }),
        makeInvalid: () => fill({ Name: '', Username: 'ada', Password: 'correct horse' }),
        invalidField: 'Name',
    });
});

test("the username becomes a lowercase address on the server's domain, and the dialog closes", async () => {
    ({ unmount } = await renderInDocument(createElement(Toolbar)));
    await fill({ Name: ' Ada Lovelace ', Username: 'Ada.Lovelace', Password: 'correct horse' });
    await create();
    expect(createUser.mock.calls).toEqual([
        [{ name: 'Ada Lovelace', email: 'ada.lovelace@example.org', password: 'correct horse', role: 'member' }],
    ]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
});

const COMPANY_ONLY = 'Signs in with their company account only';
const companySwitch = () =>
    [...document.querySelectorAll('label')].find((label) => label.textContent === COMPANY_ONLY) ?? null;
const domainBeside = () => document.querySelector('[role="dialog"] form')?.textContent?.includes('@example.org');
const pick = (element: Element | null | undefined) =>
    act(async () => {
        if (!element) throw new Error('nothing to click');
        element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        element.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
const labels = () => [...document.querySelectorAll('[role="dialog"] form label')].map((label) => label.textContent);
const description = (toggle: HTMLElement) =>
    document.getElementById(toggle.getAttribute('aria-describedby') ?? '')?.textContent;
const makeAdmin = async () => {
    await pick(document.querySelector('[role="combobox"]'));
    await pick([...document.querySelectorAll('[role="option"]')].find((option) => option.textContent === 'Admin'));
};

test('a full address on the mail domain goes whole and hides the domain beside the field', async () => {
    ({ unmount } = await renderInDocument(createElement(Toolbar)));
    expect(domainBeside()).toBe(true);
    await fill({ Name: 'Ada', Username: 'Ada@Example.org', Password: 'correct horse' });
    expect(domainBeside()).toBe(false);
    expect(companySwitch()).toBeNull();
    await create();
    expect(createUser.mock.calls).toEqual([
        [{ name: 'Ada', email: 'ada@example.org', password: 'correct horse', role: 'member' }],
    ]);
});

test('a full address on any other domain is refused under the field and creates nothing', async () => {
    ({ unmount } = await renderInDocument(createElement(Toolbar)));
    await fill({ Name: 'Ada', Username: 'ada@gmail.com', Password: 'correct horse' });
    await create();
    expect(messageUnder('Username')).toBe('Use an address on example.org or acme.com');
    expect(createUser).not.toHaveBeenCalled();
});

test('a member on a sign-on domain signs in with the company account by default, with no password', async () => {
    ({ unmount } = await renderInDocument(createElement(Toolbar)));
    expect(companySwitch()).toBeNull();
    await type('Name', 'Kai');
    await type('Username', 'Kai@Acme.com');
    const toggle = field(COMPANY_ONLY);
    expect(toggle.getAttribute('role')).toBe('switch');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(description(toggle)).toBe('No password. Their first sign-in with the company account opens this account.');
    expect(() => field('Password')).toThrow();
    await create();
    expect(createUser.mock.calls).toEqual([[{ name: 'Kai', email: 'kai@acme.com', role: 'member' }]]);
});

// The login system's address must be plain to sign in, so a passwordless account with any other could never.
test('with the switch on, an address that is not plain is refused under the field; with it off, it goes', async () => {
    ({ unmount } = await renderInDocument(createElement(Toolbar)));
    await type('Name', 'Jürgen');
    // A Kelvin sign lower-cases to a plain k, so the address is checked as it was typed.
    for (const username of ['jan+x@acme.com', `${String.fromCharCode(0x212a)}ai@acme.com`, 'jürgen@acme.com']) {
        await type('Username', username);
        await create();
        expect({ username, problem: messageUnder('Username') }).toEqual({
            username,
            problem: "A company account's address can only use letters, digits, dots, hyphens and underscores",
        });
    }
    expect(createUser).not.toHaveBeenCalled();
    await pick(field(COMPANY_ONLY));
    await type('Password', 'correct horse');
    await create();
    expect(createUser.mock.calls).toEqual([
        [{ name: 'Jürgen', email: 'jürgen@acme.com', password: 'correct horse', role: 'member' }],
    ]);
});

test('an address typed with spaces around it is checked and sent trimmed', async () => {
    ({ unmount } = await renderInDocument(createElement(Toolbar)));
    await type('Name', 'Kai');
    await type('Username', ' Kai@Acme.com ');
    expect(companySwitch()).not.toBeNull();
    await create();
    expect(createUser.mock.calls).toEqual([[{ name: 'Kai', email: 'kai@acme.com', role: 'member' }]]);
});

test('with the switch off, its description goes and the password field is back below it, and is sent', async () => {
    ({ unmount } = await renderInDocument(createElement(Toolbar)));
    await type('Name', 'Kai');
    await type('Username', 'kai@acme.com');
    expect(labels()).toEqual(['Name', 'Username', 'Role', COMPANY_ONLY]);
    await pick(field(COMPANY_ONLY));
    expect(description(field(COMPANY_ONLY))).toBeUndefined();
    expect(document.querySelector('[role="dialog"] form')?.textContent).not.toContain('No password.');
    expect(labels()).toEqual(['Name', 'Username', 'Role', COMPANY_ONLY, 'Password']);
    await type('Password', 'correct horse');
    await create();
    expect(createUser.mock.calls).toEqual([
        [{ name: 'Kai', email: 'kai@acme.com', password: 'correct horse', role: 'member' }],
    ]);
});

test('an admin on a sign-on domain gets no switch and needs a password', async () => {
    ({ unmount } = await renderInDocument(createElement(Toolbar)));
    await type('Name', 'Kai');
    await type('Username', 'kai@acme.com');
    await makeAdmin();
    expect(companySwitch()).toBeNull();
    expect(labels()).toEqual(['Name', 'Username', 'Role', 'Password']);
    await type('Password', 'short');
    await create();
    expect(messageUnder('Password')).toBe(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
    expect(createUser).not.toHaveBeenCalled();
    await type('Password', 'correct horse');
    await create();
    expect(createUser.mock.calls).toEqual([
        [{ name: 'Kai', email: 'kai@acme.com', password: 'correct horse', role: 'admin' }],
    ]);
});

test('it suggests a clear-text password of twelve characters, and the button copies it', async () => {
    ({ unmount } = await renderInDocument(createElement(Toolbar)));
    const password = field('Password');
    if (!(password instanceof HTMLInputElement)) throw new Error('no password input');
    expect(password.type).toBe('text');
    expect(password.value).toMatch(/^[a-zA-Z2-9]{12}$/);
    expect(field('Username').getAttribute('autocomplete')).toBe('off');

    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Copy password"]')?.click());
    expect(writeText.mock.calls).toEqual([[password.value]]);
});

test('Create with every field missing or wrong names each problem under its field', async () => {
    ({ unmount } = await renderInDocument(createElement(Toolbar)));
    await create();
    expect(messageUnder('Name')).toBe('Add a name');
    expect(messageUnder('Username')).toBe('Add a username');
    expect(messageUnder('Password')).toBeUndefined();
    expect(document.activeElement).toBe(field('Name'));

    await fill({ Name: 'Ada', Username: 'a', Password: 'x'.repeat(MIN_PASSWORD_LENGTH - 1) });
    await create();
    expect(messageUnder('Name')).toBeUndefined();
    expect(messageUnder('Username')).toBe('Username must be 2-30 characters');
    expect(messageUnder('Password')).toBe(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
    expect(createUser).not.toHaveBeenCalled();
});

test('an address the server already has shows under the username, and a new username clears it', async () => {
    const taken = 'An account with this address already exists';
    createUser.mockImplementationOnce(async () => {
        throw new AppError({ status: 409, error: { status: 409, value: { message: taken } } });
    });
    ({ unmount } = await renderInDocument(createElement(Toolbar)));
    await fill({ Name: 'Ada', Username: 'ada', Password: 'correct horse' });
    await create();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(messageUnder('Username')).toBe(taken);
    expect(document.activeElement).toBe(field('Username'));

    await type('Username', 'ada2');
    expect(messageUnder('Username')).toBeUndefined();
    await create();
    expect(createUser.mock.calls.at(-1)?.[0].email).toBe('ada2@example.org');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test('the dialog shows no form until the config has loaded', async () => {
    config = { data: undefined };
    ({ unmount } = await renderInDocument(createElement(Toolbar)));
    expect(document.querySelector('[role="dialog"] form')).toBeNull();
});
