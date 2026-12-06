// Add sign-in provider keeps the dialog contract. It states the rule that the login system never reuses a person's ID
// and what the mail domain gives, takes the client secret in a password field, sends the four values and opens the new
// provider, where its redirect address shows. A malformed domain is refused before it is sent, a taken domain's
// refusal shows the server's words under Domain, and a 400 shows them under Issuer.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { AppError } from '@workspace/lib/api-error';
import type { SsoProvider, SsoProviderInput } from '@workspace/lib/types/sso';
import { FIELD_MESSAGES } from '@workspace/lib/validation';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const PROVIDER: SsoProvider = {
    providerId: 'sso-1',
    issuer: 'https://login.acme.com/',
    domain: 'acme.com',
    redirectUrl: 'https://eigen.test/eigen/auth/sso/callback',
    domainVerified: false,
};
const addProvider = mock(async (_input: SsoProviderInput): Promise<SsoProvider> => PROVIDER);
const onAdded = mock((_providerId: string) => {});
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realSettings = { ...(await import('@workspace/lib/settings')) };
mock.module('@workspace/lib/settings', () => ({
    ...realSettings,
    useAddSsoProvider: () => ({ mutateAsync: addProvider, isPending: false }),
}));
afterAll(() => {
    mock.module('@workspace/lib/settings', () => realSettings);
});

const { act, createElement, useState } = await import('react');
const { AddSsoProviderDialog } = await import('../../../components/admin/add-sso-provider-dialog');

let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => {
    addProvider.mockClear();
    onAdded.mockClear();
});

// The dialog under a parent that owns `open`, as the providers toolbar does.
function Toolbar() {
    const [open, setOpen] = useState(true);
    return createElement(AddSsoProviderDialog, { open, onOpenChange: setOpen, onAdded });
}

const INPUT: SsoProviderInput = {
    domain: 'acme.com',
    issuer: 'https://login.acme.com/application/o/eigen/',
    clientId: 'eigen',
    clientSecret: 's3cret',
};
async function fillIn() {
    await type('Domain', INPUT.domain);
    await type('Issuer', INPUT.issuer);
    await type('Client ID', INPUT.clientId);
    await type('Client secret', INPUT.clientSecret);
}
const addButton = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Add');
const dialog = () => document.querySelector('[role="dialog"]');
const messageUnder = (label: string) => {
    const ids = field(label).getAttribute('aria-describedby')?.split(' ') ?? [];
    const error = ids.map((id) => document.getElementById(id)).find((el) => el?.dataset['slot'] === 'field-error');
    return error?.textContent ?? undefined;
};

test('Add sign-in provider keeps the dialog contract', async () => {
    await expectFormContract({
        kind: 'dialog',
        render: () => createElement(Toolbar),
        submitLabel: 'Add',
        firstField: 'Domain',
        onSubmit: addProvider,
        makeChanged: fillIn,
        makeInvalid: () => type('Domain', '   '),
        invalidField: 'Domain',
    });
});

test('it says the ID must never be reused and what the mail domain gives, and hides the secret', async () => {
    ({ unmount } = await renderInDocument(createElement(Toolbar)));
    expect(dialog()?.textContent).toContain('never gives to anyone else');
    expect(dialog()?.textContent).toContain("server's mail domain");
    expect(field('Client secret').getAttribute('type')).toBe('password');
    expect(field('Client secret').getAttribute('autocomplete')).toBe('new-password');
});

test('Add sends the four values and opens the new provider', async () => {
    ({ unmount } = await renderInDocument(createElement(Toolbar)));
    await fillIn();
    await act(async () => addButton()?.click());
    expect(addProvider.mock.calls).toEqual([[INPUT]]);
    expect(onAdded.mock.calls).toEqual([['sso-1']]);
    expect(dialog()).toBeNull();
});

test("a taken domain shows the server's words under Domain, and editing the domain clears them", async () => {
    const taken = new AppError({ status: 409, error: { status: 409, value: 'This domain already has a provider' } });
    addProvider.mockImplementationOnce(async () => {
        throw taken;
    });
    ({ unmount } = await renderInDocument(createElement(Toolbar)));
    await fillIn();
    await act(async () => addButton()?.click());
    expect(dialog()).not.toBeNull();
    expect(onAdded).not.toHaveBeenCalled();
    expect(document.querySelector('[data-slot="field-error"]')?.textContent).toBe('This domain already has a provider');
    expect(field('Domain').getAttribute('aria-invalid')).toBe('true');

    await type('Domain', 'acme.org');
    expect(document.querySelector('[data-slot="field-error"]')).toBeNull();
});

test('a malformed domain is refused under Domain without reaching the server', async () => {
    ({ unmount } = await renderInDocument(createElement(Toolbar)));
    await fillIn();
    await type('Domain', 'https://acme.com');
    await act(async () => addButton()?.click());
    expect(addProvider).not.toHaveBeenCalled();
    expect(dialog()).not.toBeNull();
    expect(messageUnder('Domain')).toBe(FIELD_MESSAGES.invalidDomain);
    expect(document.activeElement).toBe(field('Domain'));
    expect(field('Issuer').getAttribute('aria-invalid')).toBeNull();
});

test("a 400 shows the server's words under Issuer, and the next Add clears them", async () => {
    const message =
        'The login system is on a private network. List https://login.acme.com in EIGEN_SSO_PRIVATE_ORIGINS, then run ./eigen setup again.';
    addProvider.mockImplementationOnce(async () => {
        throw new AppError({ status: 400, error: { status: 400, value: message } });
    });
    ({ unmount } = await renderInDocument(createElement(Toolbar)));
    await fillIn();
    await act(async () => addButton()?.click());
    expect(dialog()).not.toBeNull();
    expect(onAdded).not.toHaveBeenCalled();
    expect(messageUnder('Issuer')).toBe(message);
    expect(field('Domain').getAttribute('aria-invalid')).toBeNull();

    await act(async () => addButton()?.click());
    expect(document.querySelector('[data-slot="field-error"]')).toBeNull();
    expect(onAdded.mock.calls).toEqual([['sso-1']]);
});
