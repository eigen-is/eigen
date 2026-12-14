// First-run setup keeps the page contract and completes with the trimmed organization name and the lowercase
// username. Complete setup with fields missing names each under its field and sends nothing, and the success card
// follows a completed setup.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { MEMBER_NAME_MAX_LENGTH } from '@workspace/lib/constants/auth';
import { ORG_NAME_MAX_LENGTH, SENDER_NAME_MAX_LENGTH } from '@workspace/lib/constants/settings';
import { MIN_PASSWORD_LENGTH } from '@workspace/lib/validation';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const completeSetup = mock(async (_input: object) => ({}));
const mutation = { mutateAsync: async () => ({}), isPending: false };
afterEach(() => completeSetup.mockClear());

// A copy, because mock.module rewrites a loaded module's exports in place, and afterAll puts the original back.
const realAdmin = { ...(await import('@workspace/lib/admin')) };
mock.module('@workspace/lib/admin', () => ({
    ...realAdmin,
    useCompleteSetup: () => ({ mutateAsync: completeSetup, isPending: false }),
    useCheckSetupS3: () => mutation,
    useHardenSetupS3: () => mutation,
}));
afterAll(() => {
    mock.module('@workspace/lib/admin', () => realAdmin);
});

const { act, createElement } = await import('react');
const { SetupWizard } = await import('../../../components/admin/setup-wizard');

const wizard = () =>
    createElement(SetupWizard, { status: { setupRequired: true, mailDomain: 'acme.test' }, setupToken: 'token' });

let unmount = async () => {};
afterEach(() => unmount());

const fill = async (name = 'Acme') => {
    await type('Organization name', name);
    await type('Name', 'Jane Doe');
    await type('Username', 'Jane');
    await type('Password', 'correct horse');
};
const messageUnder = (label: string) => {
    const input = field(label);
    if (input.getAttribute('aria-invalid') !== 'true') return undefined;
    // The error comes after the hint, which stays.
    return document.getElementById(input.getAttribute('aria-describedby')?.split(' ').at(-1) ?? '')?.textContent;
};
const completeButton = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Complete setup');

test('First-run setup keeps the page contract', async () => {
    await expectFormContract({
        kind: 'page',
        render: wizard,
        submitLabel: 'Complete setup',
        firstField: 'Organization name',
        onSubmit: completeSetup,
        makeChanged: () => fill(),
        makeInvalid: () => type('Organization name', ''),
        invalidField: 'Organization name',
        noDraft: true,
    });
});

test('Complete setup sends the trimmed organization name and the lowercase username, then shows the success card', async () => {
    ({ unmount } = await renderInDocument(wizard()));
    await fill('Acme ');
    await act(async () => completeButton()?.click());
    expect(completeSetup.mock.calls).toEqual([
        [
            {
                orgName: 'Acme',
                senderName: '',
                senderAddress: 'noreply@acme.test',
                storageType: 'local-fullnames',
                adminUsername: 'jane',
                adminPassword: 'correct horse',
                adminName: 'Jane Doe',
            },
        ],
    ]);
    expect(document.body.textContent).toContain('Setup complete!');
});

test('Complete setup with fields missing names each under its field and sends nothing', async () => {
    ({ unmount } = await renderInDocument(wizard()));
    expect(messageUnder('Organization name')).toBeUndefined();
    await act(async () => completeButton()?.click());
    expect(completeSetup).not.toHaveBeenCalled();
    expect(messageUnder('Organization name')).toBe('Add a name');
    expect(messageUnder('Name')).toBe('Add a name');
    expect(messageUnder('Username')).toBe('Add a username');
    expect(messageUnder('Password')).toBe(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
    expect(document.activeElement).toBe(field('Organization name'));
});

test("the organization's, the sender's and the admin's names stop at the length the server takes", async () => {
    ({ unmount } = await renderInDocument(wizard()));
    expect(field('Organization name').getAttribute('maxlength')).toBe(String(ORG_NAME_MAX_LENGTH));
    expect(field('Sender name').getAttribute('maxlength')).toBe(String(SENDER_NAME_MAX_LENGTH));
    expect(field('Name').getAttribute('maxlength')).toBe(String(MEMBER_NAME_MAX_LENGTH));
});

test('a username the rules refuse and a wrong sender say so once Complete setup is pressed', async () => {
    ({ unmount } = await renderInDocument(wizard()));
    await type('Username', 'a');
    await type('Sender address', 'nobody');
    expect(messageUnder('Username')).toBeUndefined();
    expect(messageUnder('Sender address')).toBeUndefined();
    await act(async () => completeButton()?.click());
    expect(messageUnder('Username')).toBe('Username must be 2-30 characters');
    expect(messageUnder('Sender address')).toBe('Enter a valid email address');
});

test('a password manager saves the admin under their username', async () => {
    ({ unmount } = await renderInDocument(wizard()));
    expect(field('Username').getAttribute('autocomplete')).toBe('username');
    expect(field('Password').getAttribute('autocomplete')).toBe('new-password');
});
