// The app password form keeps the page rules: Enter generates once, Generate spins while it runs, and an empty name
// says so under the field. Pinned beside the contract: the new password shows once with the name cleared, and a delete
// asks first, since a deleted password can't be brought back.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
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
const ssoPages: (string | undefined)[] = [];
const PASSWORDS = [{ id: 'k1', name: 'Thunderbird', createdAt: new Date('2026-11-01'), lastRequest: null }];
const EMAIL = 'anouk@acme.example';
afterEach(() => {
    createAppPassword.mutateAsync.mockClear();
    createAppPassword.mutateAsync.mockImplementation(created);
    deleteAppPassword.mutateAsync.mockClear();
    ssoSignIn.mutate.mockClear();
    ssoStartAnswer = null;
    ssoPages.length = 0;
});

// A copy, because mock.module rewrites a loaded module's exports in place, and afterAll puts the original back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAppPasswords: () => ({ data: PASSWORDS }),
    useCreateAppPassword: () => createAppPassword,
    useDeleteAppPassword: () => deleteAppPassword,
    useSsoSignIn: (next?: string) => {
        ssoPages.push(next);
        const [error, setError] = useState<Error | null>(null);
        const mutate = (start: { email: string }) => {
            ssoSignIn.mutate(start);
            setError(ssoStartAnswer);
        };
        return { ...ssoSignIn, error, mutate, reset: () => setError(null) };
    },
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
});

const { act, createElement, useState } = await import('react');
const { authFailure } = await import('@workspace/lib/api-error');
const { AppPasswords } = await import('../../../components/space/app-passwords');

const renderCard = (ssoError?: string) => renderInDocument(createElement(AppPasswords, { email: EMAIL, ssoError }));
const SSO_UNAVAILABLE = "Signing in with your company account isn't available right now. Ask your administrator.";
const NOTICE = 'For your security, confirm with your company account before you make an app password.';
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
        firstField: 'Name',
        onSubmit: createAppPassword.mutateAsync,
        makeChanged: () => typeName('Thunderbird'),
        makeInvalid: async () => {},
        invalidField: 'Name',
        noDraft: true,
        except: { focus: 'the form sits far down the Integrations page, so it takes no focus as the page opens' },
    });
});

test('Generate shows the new password once and clears the name', async () => {
    await renderCard();
    await typeName('  Thunderbird ');
    await act(async () => pressEnter(nameField()));
    expect(createAppPassword.mutateAsync.mock.calls).toEqual([['Thunderbird']]);
    expect(document.querySelector<HTMLInputElement>('input[readonly]')?.value).toBe('eigen_secret_key');
    expect(nameField().value).toBe('');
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

test('a create refused for an old session asks to confirm with the company account, which comes back here', async () => {
    refuseAsStale();
    await renderCard();
    await generate();
    expect(document.body.textContent).toContain(NOTICE);

    await act(async () => button('Confirm with your company account').click());
    expect(ssoSignIn.mutate.mock.calls).toEqual([[{ email: EMAIL }]]);
    expect(ssoPages.at(-1)).toBe(window.location.href);
});

test('a confirm that came back failed says why in fixed words, and offers to confirm again', async () => {
    await renderCard('access_denied');
    expect(document.body.textContent).toContain(`${NOTICE}Sign-in was cancelled.`);
    await act(async () => button('Confirm with your company account').click());
    expect(ssoSignIn.mutate.mock.calls).toEqual([[{ email: EMAIL }]]);
});

for (const status of [404, 401]) {
    test(`a confirm whose start is refused (${status}) says so in the notice`, async () => {
        ssoStartAnswer = authFailure({ status, message: 'Use your username and password.' }, '');
        refuseAsStale();
        await renderCard();
        await generate();
        await act(async () => button('Confirm with your company account').click());
        expect(document.body.textContent).toContain(SSO_UNAVAILABLE);
        expect(document.body.textContent).not.toContain('Use your username and password.');
    });
}

test('a create that goes through closes the notice and forgets its failures', async () => {
    await renderCard('access_denied');
    ssoStartAnswer = authFailure({ status: 404, message: 'No provider found' }, '');
    await act(async () => button('Confirm with your company account').click());
    expect(document.body.textContent).toContain(SSO_UNAVAILABLE);
    await generate();
    expect(document.body.textContent).not.toContain(NOTICE);

    refuseAsStale();
    await generate();
    expect(document.body.textContent).toContain(NOTICE);
    expect(document.body.textContent).not.toContain(SSO_UNAVAILABLE);
    expect(document.body.textContent).not.toContain('Sign-in was cancelled.');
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

function nameField(): HTMLInputElement {
    const tag = [...document.querySelectorAll('label')].find((element) => element.textContent === 'Name');
    const input = tag?.htmlFor ? document.getElementById(tag.htmlFor) : null;
    if (!(input instanceof HTMLInputElement)) throw new Error('no Name field');
    return input;
}

// React reads the value off its own tracker, so the native setter is what a keystroke looks like.
const typeName = (value: string) =>
    act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(nameField(), value);
        nameField().dispatchEvent(new Event('input', { bubbles: true }));
    });
