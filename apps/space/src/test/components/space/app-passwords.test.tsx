// The app password form keeps the page rules: Enter generates once, Generate spins while it runs, and an empty name
// says so under the field. Pinned beside the contract: the new password shows once with the name cleared, and a delete
// asks first, since a deleted password can't be brought back. A member without a password whose session is too old
// confirms with SSO first, and a failed confirm shows its fixed words as an alert in the notice.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { APP_PASSWORD_NAME_MAX_LENGTH } from '@workspace/lib/constants/auth';
import { expectFormContract } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pressEnter } from '@workspace/ui/test/press-enter';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const created = async (_name: string) => ({ key: 'eigen_secret_key' });
const createAppPassword = { mutateAsync: mock(created) };
const deleteAppPassword = { mutateAsync: mock(async (_keyId: string) => ({ success: true })) };
const ssoSignIn = { mutate: mock((_start: { email: string }) => {}), isPending: false };
// What the server answers a confirm's start, kept as the mutation's error the way useSsoSignIn's own would be.
let ssoStartAnswer: Error | null = null;
// The options each render gave the SSO hook.
const ssoOptions: ({ confirm: boolean } | undefined)[] = [];
// The code a confirm with SSO came back to the page with.
let returnedSsoError: string | undefined;
const PASSWORDS = [{ id: 'k1', name: 'Thunderbird', createdAt: new Date('2026-11-01'), lastRequest: null }];
const EMAIL = 'anouk@acme.example';
const loaded: { data?: typeof PASSWORDS; error: Error | null } = { data: PASSWORDS, error: null };
let passwords = loaded;
afterEach(() => {
    createAppPassword.mutateAsync.mockClear();
    createAppPassword.mutateAsync.mockImplementation(created);
    deleteAppPassword.mutateAsync.mockClear();
    ssoSignIn.mutate.mockClear();
    ssoStartAnswer = null;
    ssoOptions.length = 0;
    returnedSsoError = undefined;
    passwords = loaded;
});

// A copy, because mock.module rewrites a loaded module's exports in place, and afterAll puts the original back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAppPasswords: () => passwords,
    useCreateAppPassword: () => createAppPassword,
    useDeleteAppPassword: () => deleteAppPassword,
    useSsoSignIn: (options?: { confirm: boolean }) => {
        ssoOptions.push(options);
        const [error, setError] = useState<Error | null>(null);
        const mutate = (start: { email: string }) => {
            ssoSignIn.mutate(start);
            setError(ssoStartAnswer);
        };
        return { ...ssoSignIn, error, mutate, reset: () => setError(null) };
    },
}));
const realReturnedSsoError = { ...(await import('@workspace/ui/hooks/use-returned-sso-error')) };
mock.module('@workspace/ui/hooks/use-returned-sso-error', () => ({
    useReturnedSsoError: () => ({ error: returnedSsoError, clearError: () => {} }),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/ui/hooks/use-returned-sso-error', () => realReturnedSsoError);
});

const { act, createElement, useState } = await import('react');
const { authFailure } = await import('@workspace/lib/api-error');
const { AppPasswords } = await import('../../../components/space/app-passwords');

const renderCard = (ssoError?: string) => {
    returnedSsoError = ssoError;
    return renderInDocument(createElement(AppPasswords, { email: EMAIL }));
};
const NOTICE = 'For your security, confirm with SSO, then generate the app password again.';
const CONFIRM = 'Confirm with SSO';
// The notice is an alert too, so the failure is the alert inside it.
const alertText = () => document.querySelector('[role="alert"] [role="alert"]')?.textContent;
const refuseAsStale = () =>
    createAppPassword.mutateAsync.mockImplementation(async () => {
        throw authFailure({ status: 403, message: 'Session is not fresh', code: 'SESSION_NOT_FRESH' }, '');
    });
const generate = async () => {
    await typeName('Thunderbird');
    await act(async () => pressEnter(nameField()));
};

test('the app password form keeps the page rules', async () => {
    await expectFormContract({
        kind: 'page',
        render: () => createElement(AppPasswords, { email: EMAIL }),
        submitLabel: 'Generate',
        firstField: 'New app password',
        onSubmit: createAppPassword.mutateAsync,
        makeChanged: () => typeName('Thunderbird'),
        makeInvalid: async () => {},
        invalidField: 'New app password',
        noDraft: true,
        except: { focus: 'the page is mostly read, so it takes no focus as it opens' },
    });
});

test('Generate shows the new password once and clears the name', async () => {
    await renderCard();
    await typeName('  Thunderbird ');
    await act(async () => pressEnter(nameField()));
    expect(createAppPassword.mutateAsync.mock.calls).toEqual([['Thunderbird']]);
    expect(field('App password').value).toBe('eigen_secret_key');
    expect(nameField().value).toBe('');
});

test('passwords that fail to load say so, and one can still be made', async () => {
    passwords = { error: new Error('Server error (500)') };
    const { container } = await renderCard();
    expect(container.textContent).toContain('Could not load your app passwords.');
    expect(nameField()).not.toBeNull();
});

test('the name stops at the length better-auth takes', async () => {
    await renderCard();
    expect(nameField().getAttribute('maxlength')).toBe(String(APP_PASSWORD_NAME_MAX_LENGTH));
});

test('a delete asks first, and only Delete removes the password', async () => {
    await renderCard();
    await act(async () => trash().click());
    expect(deleteAppPassword.mutateAsync).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Thunderbird');

    await act(async () => button('Cancel').click());
    expect(deleteAppPassword.mutateAsync).not.toHaveBeenCalled();

    await act(async () => trash().click());
    await act(async () => button('Delete').click());
    expect(deleteAppPassword.mutateAsync.mock.calls).toEqual([['k1']]);
});

test('a create refused for an old session asks to confirm with SSO, a new sign-in at the provider', async () => {
    refuseAsStale();
    await renderCard();
    await generate();
    expect(document.body.textContent).toContain(NOTICE);

    await act(async () => button(CONFIRM).click());
    expect(ssoSignIn.mutate.mock.calls).toEqual([[{ email: EMAIL }]]);
    expect(ssoOptions.at(-1)).toEqual({ confirm: true });
});

test('a confirm that came back failed says why in fixed words, and offers to confirm again', async () => {
    await renderCard('access_denied');
    expect(document.body.textContent).toContain(NOTICE);
    expect(alertText()).toBe('Sign-in was cancelled.');
    await act(async () => button(CONFIRM).click());
    expect(ssoSignIn.mutate.mock.calls).toEqual([[{ email: EMAIL }]]);
});

// The start's own words for a typed address fit a member's own, so the notice shows them, never the server's.
for (const [status, words] of [
    [404, "This domain doesn't sign in with SSO. Ask your administrator."],
    [401, "SSO for this domain isn't ready yet. Ask your administrator."],
] as const) {
    test(`a confirm whose start is refused (${status}) says so in the notice`, async () => {
        ssoStartAnswer = authFailure({ status, message: words }, '');
        refuseAsStale();
        await renderCard();
        await generate();
        await act(async () => button(CONFIRM).click());
        expect(alertText()).toBe(words);
    });
}

test('a create that goes through closes the notice', async () => {
    await renderCard('access_denied');
    await generate();
    expect(document.body.textContent).not.toContain(NOTICE);
    expect(alertText()).toBeUndefined();
});

const trash = () => {
    const found = document.querySelector<HTMLButtonElement>('table button');
    if (!found) throw new Error('no delete button');
    return found;
};

function button(label: string): HTMLButtonElement {
    const found = [...document.querySelectorAll('button')].filter((b) => b.textContent === label).at(-1);
    if (!found) throw new Error(`no ${label} button`);
    return found;
}

function field(label: string): HTMLInputElement {
    const tag = [...document.querySelectorAll('label')].find((element) => element.textContent === label);
    const input = tag?.htmlFor ? document.getElementById(tag.htmlFor) : null;
    if (!(input instanceof HTMLInputElement)) throw new Error(`no ${label} field`);
    return input;
}

const nameField = () => field('New app password');

// React reads the value off its own tracker, so the native setter is what a keystroke looks like.
const typeName = (value: string) =>
    act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(nameField(), value);
        nameField().dispatchEvent(new Event('input', { bubbles: true }));
    });
