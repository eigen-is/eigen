// Change password keeps the page contract and sends the change once: while the server answers, the button spins and
// takes no second Enter or click. A done change returns to Space's start page; a refused one shows its toast and the
// form can try again, and a wrong current password reads under its field. A too-short new password says so, and stops saying so once the password is long enough.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { expectFormContract } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pressEnter } from '@workspace/ui/test/press-enter';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom().happyDOM.setViewport({ width: 1440, height: 900 });

// The change, stubbed: one object, so the effects that depend on it settle. A test holds it until the server answers.
const session = { user: { id: 'u1'.padEnd(32, '0'), email: 'me@test.eigen.is', name: 'Me' } };
let answered = Promise.withResolvers<void>();
const toasts: string[] = [];
type PasswordChange = Parameters<ReturnType<typeof realAuth.useChangePassword>['mutateAsync']>[0];
const changePassword = { mutateAsync: mock(async (_data: PasswordChange) => {}) };
// What the hook's mutateAsync does on a refusal: its onError toasts, and the promise still rejects.
const waitForAnswer = async () => {
    await answered.promise.catch((error: unknown) => {
        onMutationError(error);
        throw error;
    });
};
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realSonner = { ...(await import('sonner')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => session,
    useHasPassword: () => ({ data: true }),
    useChangePassword: () => useMutation({ mutationFn: (data: PasswordChange) => changePassword.mutateAsync(data) }),
}));
mock.module('sonner', () => ({
    ...realSonner,
    toast: { ...realSonner.toast, error: (message: string) => toasts.push(message) },
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('sonner', () => realSonner);
});

const { act, createElement } = await import('react');
const { useMutation } = await import('@tanstack/react-query');
const { AppError, onMutationError } = await import('@workspace/lib/api-error');
const { createMemoryHistory, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { UploadProvider } = await import('@workspace/ui/components/upload-provider');
const { ChangePassword } = await import('../../../components/space/change-password');
const { routeTree } = await import('../../../routeTree.gen');

const auth = {
    isAuthenticated: true,
    isLoading: false,
    user: { ...session.user, emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
    login: async () => ({ success: true }),
    logout: async () => {},
};

let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => {
    answered = Promise.withResolvers<void>();
    changePassword.mutateAsync.mockReset();
    changePassword.mutateAsync.mockImplementation(waitForAnswer);
    toasts.length = 0;
});

async function open() {
    const router = createRouter({
        routeTree,
        history: createMemoryHistory({ initialEntries: ['/security/password'] }),
        context: { auth },
    });
    await router.load();
    const rendered = await renderInDocument(
        createElement(UploadProvider, null, createElement(RouterProvider, { router })),
    );
    unmount = rendered.unmount;
    return { pathname: () => router.state.location.pathname };
}

function field(label: string): HTMLInputElement {
    const element = [...document.querySelectorAll('label')].find((l) => l.textContent === label);
    const input = element && document.getElementById(element.htmlFor);
    if (!(input instanceof HTMLInputElement)) throw new Error(`no field labelled ${label}`);
    return input;
}

const type = (input: HTMLInputElement, value: string) =>
    act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });

const submitButton = () => document.querySelector<HTMLButtonElement>('button[type="submit"]');

const fillIn = async () => {
    await type(field('Current password'), 'old-password-123');
    await type(field('New password'), 'new-password-456');
    await type(field('Confirm new password'), 'new-password-456');
};

test('Change password keeps the page contract', async () => {
    changePassword.mutateAsync.mockImplementation(async () => {});
    await expectFormContract({
        kind: 'page',
        render: () => createElement(UploadProvider, null, createElement(ChangePassword)),
        submitLabel: 'Change password',
        firstField: 'Current password',
        onSubmit: changePassword.mutateAsync,
        makeChanged: fillIn,
        makeInvalid: () => type(field('Current password'), ''),
        invalidField: 'Current password',
        modEnterFields: ['Confirm new password'],
    });
});

test('sends the passwords and the choice to sign out all other browsers', async () => {
    changePassword.mutateAsync.mockImplementation(async () => {});
    await open();
    await fillIn();
    await act(async () => pressEnter(field('Confirm new password')));
    expect(changePassword.mutateAsync.mock.calls).toEqual([
        [{ currentPassword: 'old-password-123', newPassword: 'new-password-456', revokeOtherSessions: true }],
    ]);
});

// A password manager fills every field and submits in one go.
test('what a password manager fills in one go is sent', async () => {
    changePassword.mutateAsync.mockImplementation(async () => {});
    await open();
    await act(async () => {
        for (const label of ['Current password', 'New password', 'Confirm new password']) {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
                field(label),
                `${label === 'Current password' ? 'old' : 'new'}-password-123`,
            );
            field(label).dispatchEvent(new Event('input', { bubbles: true }));
        }
        document.querySelector('form')?.requestSubmit();
    });
    expect(changePassword.mutateAsync.mock.calls).toEqual([
        [{ currentPassword: 'old-password-123', newPassword: 'new-password-123', revokeOtherSessions: true }],
    ]);
});

test('a password manager knows each field', async () => {
    await open();
    expect(field('Current password').autocomplete).toBe('current-password');
    expect(field('New password').autocomplete).toBe('new-password');
    expect(field('Confirm new password').autocomplete).toBe('new-password');
});

test('a second Enter while the change is on its way sends nothing', async () => {
    const page = await open();
    await fillIn();

    await act(async () => pressEnter(field('Confirm new password')));
    expect(submitButton()?.getAttribute('aria-busy')).toBe('true');
    await act(async () => pressEnter(field('Confirm new password')));
    expect(changePassword.mutateAsync).toHaveBeenCalledTimes(1);

    await act(async () => answered.resolve());
    expect(page.pathname()).toBe('/');
});

// Bun fails a test on an unhandled rejection, as the browser raises a page error on one.
test('a refused change shows its toast, stays on the page and its button takes another try', async () => {
    const page = await open();
    await type(field('Current password'), 'wrong-password');
    await type(field('New password'), 'new-password-456');
    await type(field('Confirm new password'), 'new-password-456');

    await act(async () => pressEnter(field('Confirm new password')));
    await act(async () => answered.reject(new Error('Invalid password')));
    await act(async () => void (await Bun.sleep(0)));
    expect(toasts).toEqual(['Invalid password']);
    expect(page.pathname()).toBe('/security/password');
    expect(submitButton()?.getAttribute('aria-busy')).toBeNull();
    expect(field('Current password').value).toBe('wrong-password');
});

test('a wrong current password reads under its field until it is typed again, with no toast', async () => {
    changePassword.mutateAsync.mockImplementation(async () => {
        const value = { message: 'Invalid password', code: 'INVALID_PASSWORD' };
        throw new AppError({ status: 400, error: { status: 400, value } });
    });
    await open();
    await fillIn();
    field('Confirm new password').focus();
    await act(async () => pressEnter(field('Confirm new password')));
    const message = () => document.getElementById(field('Current password').getAttribute('aria-describedby') ?? '');
    await waitUntil(() => document.activeElement === field('Current password'), 'the focus on the refused field');
    expect(message()?.textContent).toBe('Invalid password');
    expect(toasts).toEqual([]);

    await type(field('Current password'), 'another-password');
    await waitUntil(() => message() === null, 'the refusal to go');
});

test('a too-short new password says so until it is long enough', async () => {
    await open();
    const tooShort = () => document.body.textContent?.includes('Password must be at least 8 characters') ?? false;
    await type(field('Current password'), 'old-password-123');
    await type(field('Confirm new password'), 'long-enough-password');
    await type(field('New password'), 'short');
    await act(async () => submitButton()?.click());
    expect(tooShort()).toBe(true);

    await type(field('New password'), 'long-enough-password');
    expect(tooShort()).toBe(false);
});
