// Invite sign-up keeps the page rules: it opens on Name, Enter creates the account once, Create account spins while it
// runs, and each problem reads under its own field instead of a browser bubble or a banner. Pinned beside the
// contract: it sends the invite route the name, the username in lower case and the password, as before, a
// taken username reads under its field, and the name stops at the length the route takes.

import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { getSpaceAppUrl } from '@workspace/lib/api';
import { MEMBER_NAME_MAX_LENGTH } from '@workspace/lib/constants/auth';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pressEnter } from '@workspace/ui/test/press-enter';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

type Body = { name: string; username: string; password: string };
const register = { mutateAsync: mock(async (_body: Body) => ({})) };
afterEach(() => {
    register.mutateAsync.mockClear();
    loaded.length = 0;
});

const loaded: string[] = [];
// A copy, because mock.module rewrites a loaded module's exports in place, and afterAll puts the original back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    loadIntoSession: async (href: string) => {
        loaded.push(href);
    },
    useInviteRegister: () => useMutation({ mutationFn: (body: Body) => register.mutateAsync(body) }),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
});

const { act, createElement } = await import('react');
const { useMutation } = await import('@tanstack/react-query');
const { AppError } = await import('@workspace/lib/api-error');
const { SignupForm } = await import('../../../components/space/signup-form');

const form = () => createElement(SignupForm, { token: 'invite-token', mailDomain: 'tuimel.example' });

const fillIn = async () => {
    await type('Name', 'Ada Lovelace');
    await type('Username', 'Ada');
    await type('Password', 'long-enough-password');
    await type('Confirm password', 'long-enough-password');
};

test('invite sign-up keeps the page rules', async () => {
    await expectFormContract({
        kind: 'page',
        render: form,
        submitLabel: 'Create account',
        firstField: 'Name',
        onSubmit: register.mutateAsync,
        makeChanged: fillIn,
        makeInvalid: async () => {},
        invalidField: 'Name',
        modEnterFields: ['Confirm password'],
        noDraft: true,
    });
});

test('sends the name, the username in lower case and the password, and goes on to Space', async () => {
    await renderInDocument(form());
    await fillIn();
    await act(async () => pressEnter(field('Confirm password')));
    expect(register.mutateAsync.mock.calls).toEqual([
        [{ name: 'Ada Lovelace', username: 'ada', password: 'long-enough-password' }],
    ]);
    expect(loaded).toEqual([getSpaceAppUrl()]);
});

// A password manager fills every field and presses the button in one go, with an input event or a change event each.
test.each(['input', 'change'])('what a password manager fills with %s events is sent', async (event) => {
    await renderInDocument(form());
    const filled = { Name: 'Ada Lovelace', Username: 'ada', Password: 'long-enough-password' };
    await act(async () => {
        for (const [label, value] of Object.entries({ ...filled, 'Confirm password': filled.Password })) {
            fill(field(label), value, event);
        }
        document.querySelector('form')?.requestSubmit();
    });
    expect(register.mutateAsync.mock.calls).toEqual([
        [{ name: filled.Name, username: filled.Username, password: filled.Password }],
    ]);
});

test('a taken username reads under its field until it is typed again', async () => {
    register.mutateAsync.mockImplementationOnce(async () => {
        throw new AppError({ status: 409, error: { status: 409, value: 'Username is already taken' } });
    });
    await renderInDocument(form());
    await fillIn();
    await act(async () => pressEnter(field('Confirm password')));
    await waitUntil(() => document.activeElement === field('Username'), 'the focus on the refused field');
    expect(messageUnder('Username')).toBe('Username is already taken');

    await type('Username', 'ada2');
    await waitUntil(() => messageUnder('Username') === undefined, 'the refusal to go');
});

test('a password manager knows each field', async () => {
    await renderInDocument(form());
    const autocompletes = ['Username', 'Password', 'Confirm password'].map((label) =>
        field(label).getAttribute('autocomplete'),
    );
    expect(autocompletes).toEqual(['username', 'new-password', 'new-password']);
});

test('a name of only spaces is a missing one', async () => {
    await renderInDocument(form());
    await fillIn();
    await type('Name', '   ');
    await act(async () => pressEnter(field('Name')));
    expect(messageUnder('Name')).toBe('Add a name');
    expect(register.mutateAsync).not.toHaveBeenCalled();
});

test('an empty username is a missing one, not a too short one', async () => {
    await renderInDocument(form());
    await act(async () => pressEnter(field('Name')));
    expect(messageUnder('Username')).toBe('Add a username');
});

test('the name stops at the length the server takes', async () => {
    await renderInDocument(form());
    expect(field('Name').getAttribute('maxlength')).toBe(String(MEMBER_NAME_MAX_LENGTH));
});

test('the mail domain stays beside the username while a full address is typed', async () => {
    await renderInDocument(form());
    await type('Username', 'ada@elsewhere.example');
    expect(document.body.textContent).toContain('@tuimel.example');
});

test('each problem reads under its own field, and nothing is sent', async () => {
    await renderInDocument(form());
    await type('Username', 'a');
    await type('Password', 'short');
    await type('Confirm password', 'other');
    await act(async () => pressEnter(field('Username')));

    expect(messageUnder('Name')).toBe('Add a name');
    expect(messageUnder('Username')).toBe('Username must be 2-30 characters');
    expect(messageUnder('Password')).toBe('Password must be at least 8 characters');
    expect(messageUnder('Confirm password')).toBe("Passwords don't match");
    expect(document.activeElement).toBe(field('Name'));
    expect(register.mutateAsync).not.toHaveBeenCalled();
});

function fill(input: HTMLElement, value: string, event: string) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event(event, { bubbles: true }));
}

function messageUnder(label: string): string | undefined {
    const id = field(label).getAttribute('aria-describedby')?.split(' ').at(-1);
    const message = id ? document.getElementById(id) : null;
    return message?.dataset.slot === 'field-error' ? (message.textContent ?? undefined) : undefined;
}
