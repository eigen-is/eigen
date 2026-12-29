// The sign-in page keeps the page rules on its four forms: username and password, an SSO work email, a guest's email
// and the code the guest was sent. Pinned beside the contract: a click on a tab goes on into its first field, a refusal
// reads under its field while a rate limit, a server error or no connection is a toast, a failed SSO sign-in's fixed
// words show above the form until the next try. A guest's address goes
// as typed, trimmed, and a work email in the form its account has. A config read that fails says so in the card, with a
// way to read it again.
import { afterAll, afterEach, expect, mock, spyOn, test } from 'bun:test';
import { DEFAULT_APPEARANCE } from '@workspace/lib/constants/appearance';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { ReactElement } from 'react';
import { installHappyDom } from '../../../happy-dom';
import { pressEnter } from '../../../press-enter';
import { renderInDocument } from '../../../render-in-document';

installHappyDom();

// The password hook's mutateAsync, which signs in by default.
const signIn = mock(async (_input: { email: string; password: string }) => {});
// The SSO hook's start, which loads the provider's page and so never resolves when it goes through.
const ssoSignIn = mock((_start: { domain: string } | { email: string }) => new Promise<never>(() => {}));
// The domains this server signs people in for by SSO, as /p/config lists them.
let ssoDomains: string[] = [];
// Whether the visitor has a session, as a password sign-in that went through gives one.
let signedIn = false;
// Whether /p/config failed to answer, and the read again that Try again asks for.
let configFailed = false;
const refetchConfig = mock(() => {});

const toasts: string[] = [];
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realPublic = { ...(await import('@workspace/lib/public')) };
const realSonner = { ...(await import('sonner')) };
mock.module('sonner', () => ({
    ...realSonner,
    toast: { ...realSonner.toast, error: (message: string) => toasts.push(message) },
}));
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => ({ isAuthenticated: signedIn }),
    usePasswordSignIn: () => useMutation({ mutationFn: (input: Parameters<typeof signIn>[0]) => signIn(input) }),
    useSsoSignIn: () => useMutation({ mutationFn: (start: Parameters<typeof ssoSignIn>[0]) => ssoSignIn(start) }),
}));
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePublicConfig: () => ({
        data: configFailed
            ? undefined
            : { mailDomain: 'tuimel.example', demoMode: false, ssoDomains, appearance: DEFAULT_APPEARANCE },
        isError: configFailed,
        isFetching: false,
        refetch: refetchConfig,
    }),
    useDemoMode: () => false,
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/public', () => realPublic);
    mock.module('sonner', () => realSonner);
});

// What each guest route answers; a test sets a refusal.
let answers: Record<string, () => Response> = {};
const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
        async (input: string | URL | Request) =>
            answers[String(input).split('/guest-auth/')[1] ?? '']?.() ?? new Response(null, { status: 200 }),
        { preconnect: fetch.preconnect },
    ),
);
// A code that goes through loads the login page into the session, at an address that holds a failed sign-in's code.
const loginAt = 'http://localhost:3000/space/login?redirect=%2Fservices&error=access_denied';
const loaded: string[] = [];
const { location } = window;
Object.defineProperty(location, 'href', {
    configurable: true,
    get: () => loginAt,
    set: (value: string) => loaded.push(value),
});
afterAll(() => Reflect.deleteProperty(location, 'href'));

afterEach(() => {
    answers = {};
    loaded.length = 0;
    toasts.length = 0;
    fetchSpy.mockClear();
    signIn.mockReset();
    signIn.mockImplementation(async () => {});
    ssoSignIn.mockReset();
    ssoSignIn.mockImplementation(() => new Promise<never>(() => {}));
    ssoDomains = [];
    signedIn = false;
    configFailed = false;
    refetchConfig.mockClear();
});
afterAll(() => fetchSpy.mockRestore());

const refusal =
    (message: string, status = 400) =>
    () =>
        new Response(JSON.stringify(message), { status, headers: { 'Content-Type': 'application/json' } });

const offline = () => {
    throw new TypeError('Failed to fetch');
};

const { act, createElement, useEffect } = await import('react');
const { useMutation } = await import('@tanstack/react-query');
const router = await import('@tanstack/react-router');
const { AppError, onMutationError } = await import('@workspace/lib/api-error');
const { expectFormContract, field, type } = await import('../../../form-contract');
const { LoginPage } = await import('../../../../components/layout/pages/login-page');

const SSO_BUTTON = 'Sign in with SSO';

test('the password form keeps the page rules', async () => {
    await expectFormContract({
        kind: 'page',
        render: () => <LoginPage />,
        submitLabel: 'Sign in',
        firstField: 'Username',
        onSubmit: signIn,
        makeChanged: async () => {
            await type('Username', 'anouk');
            await type('Password', 'secret');
        },
        makeInvalid: async () => {},
        invalidField: 'Username',
        modEnterFields: ['Password'],
        noDraft: true,
    });
});

test("the guest's email form keeps the page rules", async () => {
    const requestCode = mock(() => new Response(null, { status: 200 }));
    answers['request-otp'] = requestCode;
    await expectFormContract({
        kind: 'page',
        render: () => <LoginPage email="joris@example.com" />,
        submitLabel: 'Send code',
        firstField: 'Email',
        onSubmit: requestCode,
        makeChanged: () => type('Email', 'ada@example.com'),
        makeInvalid: () => type('Email', 'nobody'),
        invalidField: 'Email',
        noDraft: true,
    });
});

test("the guest's code form keeps the page rules", async () => {
    const verify = mock(() => new Response(null, { status: 200 }));
    answers['verify-otp'] = verify;
    await expectFormContract({
        kind: 'page',
        render: () => <AtCodeStep />,
        submitLabel: 'Verify',
        firstField: 'One-time code',
        onSubmit: verify,
        makeChanged: () => type('One-time code', 'RTFWWQ'),
        makeInvalid: () => type('One-time code', 'RTF'),
        invalidField: 'One-time code',
        noDraft: true,
    });
});

// The sign-in page with the guest's address already sent, as the code step opens.
function AtCodeStep() {
    useEffect(() => pressEnter(field('Email')), []);
    return <LoginPage email="joris@example.com" />;
}

test('the SSO work email form keeps the page rules', async () => {
    ssoDomains = ['acme.example', 'tuimel.example'];
    await expectFormContract({
        kind: 'page',
        render: () => <AtWorkEmailStep />,
        submitLabel: 'Continue',
        firstField: 'Work email',
        onSubmit: ssoSignIn,
        makeChanged: () => type('Work email', 'anouk@acme.example'),
        makeInvalid: () => type('Work email', 'nobody'),
        invalidField: 'Work email',
        noDraft: true,
    });
});

// The sign-in page with the SSO button pressed, as the work email step opens.
function AtWorkEmailStep() {
    useEffect(() => button(SSO_BUTTON).click(), []);
    return <LoginPage />;
}

test("a config read that fails says the server can't be reached, and Try again reads it again", async () => {
    configFailed = true;
    await renderPage(<LoginPage />);
    expect(document.body.textContent).toContain("Can't reach the server.");
    expect(buttonOrNull('Sign in')).toBeNull();
    await act(async () => button('Try again').click());
    expect(refetchConfig).toHaveBeenCalledTimes(1);
});

test('a server without SSO shows no SSO button', async () => {
    await renderPage(<LoginPage />);
    expect(buttonOrNull(SSO_BUTTON)).toBeNull();
});

test('an app only admins use shows the password form alone, with no SSO and no guest tab', async () => {
    ssoDomains = ['acme.example'];
    await renderPage(<LoginPage adminsOnly email="gast@elders.example" />);
    expect(buttonOrNull(SSO_BUTTON)).toBeNull();
    expect(document.querySelectorAll('[role="tab"]')).toHaveLength(0);
    expect(document.querySelector('input[name="password"]')).not.toBeNull();
});

test('with one SSO domain the button starts its sign-in at once', async () => {
    ssoDomains = ['acme.example'];
    await renderPage(<LoginPage />);
    await act(async () => button(SSO_BUTTON).click());
    expect(ssoSignIn.mock.calls).toEqual([[{ domain: 'acme.example' }]]);
});

test('with several SSO domains the button asks for the work email, sends it trimmed and lower-cased, and a link returns', async () => {
    ssoDomains = ['acme.example', 'tuimel.example'];
    await renderPage(<LoginPage />);
    await act(async () => button(SSO_BUTTON).click());
    expect(ssoSignIn).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field('Work email'));

    await type('Work email', ' Anouk@Acme.Example ');
    await act(async () => pressEnter(field('Work email')));
    expect(ssoSignIn.mock.calls).toEqual([[{ email: 'anouk@acme.example' }]]);

    const back = button('Use your password instead');
    expect(back.dataset.variant).toBe('link');
    await act(async () => back.click());
    expect(document.activeElement).toBe(field('Username'));
});

// The start finds a provider by its domain, which is stored in the xn-- form.
test.each(['Zoe@münchen.de', 'zoe@XN--mnchen-3ya.de'])('the work email %p goes in the xn-- form', async (typed) => {
    ssoDomains = ['acme.example', 'xn--mnchen-3ya.de'];
    await renderPage(<LoginPage />);
    await act(async () => button(SSO_BUTTON).click());
    await type('Work email', typed);
    await act(async () => pressEnter(field('Work email')));
    expect(ssoSignIn.mock.calls).toEqual([[{ email: 'zoe@xn--mnchen-3ya.de' }]]);
});

test("a work email the start refuses reads under the field, in the hook's words", async () => {
    ssoDomains = ['acme.example', 'tuimel.example'];
    ssoSignIn.mockImplementation(async () => {
        throw new AppError({ status: 404, error: { status: 404, value: { message: 'Not here' } } });
    });
    await renderPage(<LoginPage />);
    await act(async () => button(SSO_BUTTON).click());
    await type('Work email', 'anouk@elsewhere.example');
    await act(async () => pressEnter(field('Work email')));
    await waitUntil(
        () => document.activeElement === field('Work email') && messageUnder('Work email') !== undefined,
        'the refusal and the focus',
    );
    expect(messageUnder('Work email')).toBe('Not here');
});

test('a code from a failed sign-in shows its fixed sentence above the sign-in form, never a description', async () => {
    const known = await renderPage(<LoginPage email="joris@example.com" />, '/?error=password_required');
    expect(alertText()).toBe('Administrators sign in with their password, not with SSO.');
    expect(theTab('Sign in').getAttribute('aria-selected')).toBe('true');
    await known.unmount();

    const unknown = await renderPage(
        <LoginPage />,
        `/?error=${encodeURIComponent('<b>Call 555-0100 to restore your account</b>')}&error_description=Call`,
    );
    expect(alertText()).toBe("Signing in with SSO didn't work. Try again, or ask your administrator.");
    await unknown.unmount();

    await renderPage(<LoginPage />);
    expect(document.querySelector('[role="alert"]')).toBeNull();
});

// The code left the URL as the page read it, so only the page still holds it, until the next try.
test("a failed sign-in's sentence goes on the next submit", async () => {
    signIn.mockImplementation(async () => {
        throw new AppError({ status: 401, error: { status: 401, value: { message: 'Invalid' } } });
    });
    await renderPage(<LoginPage />, '/?error=access_denied');
    expect(alertText()).toBe('Sign-in was cancelled.');
    await type('Username', 'anouk');
    await type('Password', 'wrong');
    await act(async () => pressEnter(field('Password')));
    await waitUntil(() => messageUnder('Password') !== undefined, 'the refusal');
    expect(alertText()).toBeNull();
    expect(messageUnder('Password')).toBe('Invalid');
});

test("a failed sign-in's sentence goes when the one-domain SSO button tries again", async () => {
    ssoDomains = ['acme.example'];
    await renderPage(<LoginPage />, '/?error=access_denied');
    expect(alertText()).toBe('Sign-in was cancelled.');
    await act(async () => button(SSO_BUTTON).click());
    expect(alertText()).toBeNull();
});

test('a click on a tab goes on into its first field', async () => {
    await renderPage(<LoginPage />);
    await clickTab('Guest');
    expect(document.activeElement).toBe(field('Email'));
    await clickTab('Sign in');
    expect(document.activeElement).toBe(field('Username'));
});

test('sends the username at the mail domain, and a wrong password reads under the password', async () => {
    // The hook raises no toast for wrong credentials, and the form shows better-auth's words.
    signIn.mockImplementation(async () => {
        throw new AppError({ status: 401, error: { status: 401, value: { message: 'Invalid' } } });
    });
    await renderPage(<LoginPage />);
    await type('Username', 'Anouk');
    await type('Password', 'wrong');
    await act(async () => pressEnter(field('Password')));

    await waitUntil(
        () => document.activeElement === field('Password') && messageUnder('Password') !== undefined,
        'the refusal and the focus',
    );
    expect(signIn.mock.calls).toEqual([[{ email: 'anouk@tuimel.example', password: 'wrong' }]]);
    expect(messageUnder('Password')).toBe('Invalid');
    expect(field('Password').getAttribute('aria-invalid')).toBe('true');
    expect(messageUnder('Username')).toBeUndefined();
    expect(toasts).toEqual([]);
});

test('a wrong password reads under it when the user typed on while the server checked it', async () => {
    const answer = Promise.withResolvers<void>();
    signIn.mockImplementation(() => answer.promise);
    await renderPage(<LoginPage />);
    await type('Username', 'anouk');
    await type('Password', 'wrong');
    await act(async () => pressEnter(field('Password')));
    await type('Password', 'wrong!');

    await act(async () =>
        answer.reject(new AppError({ status: 401, error: { status: 401, value: { message: 'Invalid' } } })),
    );
    await waitUntil(() => messageUnder('Password') !== undefined, 'the refusal');
    expect(messageUnder('Password')).toBe('Invalid');
});

test('a deactivated account reads above the password form, with no field marked, and goes on the next submit', async () => {
    const deactivated = 'This account is deactivated. Ask your administrator.';
    signIn.mockImplementation(async () => {
        throw new AppError({ status: 403, error: { status: 403, value: { message: deactivated } } });
    });
    await renderPage(<LoginPage />);
    await type('Username', 'anouk');
    await type('Password', 'secret');
    await act(async () => pressEnter(field('Password')));

    await waitUntil(() => alertText() !== null, 'the refusal');
    expect(alertText()).toBe(deactivated);
    expect(messageUnder('Password')).toBeUndefined();
    expect(field('Password').getAttribute('aria-invalid')).toBeNull();
    expect(toasts).toEqual([]);

    signIn.mockImplementation(async () => {
        throw new AppError({ status: 401, error: { status: 401, value: { message: 'Invalid' } } });
    });
    await act(async () => pressEnter(field('Password')));
    await waitUntil(() => messageUnder('Password') !== undefined, 'the refusal');
    expect(alertText()).toBeNull();
    expect(messageUnder('Password')).toBe('Invalid');
});

test('a full address in the username field hides the mail domain and goes as typed, trimmed and lower-cased', async () => {
    await renderPage(<LoginPage />);
    expect(document.body.textContent).toContain('@tuimel.example');
    await type('Username', ' Anouk@Acme.example ');
    expect(document.body.textContent).not.toContain('@tuimel.example');
    await type('Password', 'secret');
    await act(async () => pressEnter(field('Password')));

    expect(signIn.mock.calls).toEqual([[{ email: 'anouk@acme.example', password: 'secret' }]]);
});

// A password manager fills both fields and presses the button in one go, with an input event or a change event each.
test.each(['input', 'change'])('what a password manager fills with %s events is sent', async (event) => {
    await renderPage(<LoginPage />);
    const fields = [field('Username'), field('Password')];
    await act(async () => {
        for (const [input, value] of [
            [fields[0], 'anouk'],
            [fields[1], 'secret'],
        ] as const) {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
            input?.dispatchEvent(new Event(event, { bubbles: true }));
        }
        fields[0]?.closest('form')?.requestSubmit();
    });
    expect(signIn.mock.calls).toEqual([[{ email: 'anouk@tuimel.example', password: 'secret' }]]);
    expect([field('Username'), field('Password')]).toEqual(fields);
});

test('a password manager knows each field by its autocomplete and its name', async () => {
    ssoDomains = ['acme.example', 'tuimel.example'];
    const known = (label: string) => ['autocomplete', 'name'].map((name) => field(label).getAttribute(name));
    await renderPage(<LoginPage />);
    expect(known('Username')).toEqual(['username', 'email']);
    expect(known('Password')).toEqual(['current-password', 'password']);
    expect(field('Username').closest('form')).toBe(field('Password').closest('form'));

    await act(async () => button(SSO_BUTTON).click());
    expect(known('Work email')).toEqual(['email', 'email']);

    await clickTab('Guest');
    expect(known('Email')).toEqual(['email', 'email']);
    await type('Email', 'joris@example.com');
    await act(async () => pressEnter(field('Email')));
    expect(known('One-time code')).toEqual(['one-time-code', 'otp']);
});

// Chrome's own email field refuses zoë@example.com and rewrites münchen.de, which happy-dom does not imitate.
// A corrected name would send the code to another person.
test('an address or a code is typed in a text field that corrects nothing, an address on the email keyboard', async () => {
    ssoDomains = ['acme.example', 'tuimel.example'];
    const kind = (label: string) =>
        ['type', 'inputmode', 'autocapitalize', 'autocorrect', 'spellcheck'].map((name) =>
            field(label).getAttribute(name),
        );
    await renderPage(<LoginPage />);
    await act(async () => button(SSO_BUTTON).click());
    expect(kind('Work email')).toEqual(['text', 'email', 'none', 'off', 'false']);
    await clickTab('Guest');
    expect(kind('Email')).toEqual(['text', 'email', 'none', 'off', 'false']);
    await type('Email', 'joris@example.com');
    await act(async () => pressEnter(field('Email')));
    expect(kind('One-time code')).toEqual(['text', null, 'characters', 'off', 'false']);
});

// Bun fails a test on an unhandled rejection, as the browser raises a page error on one.
test("any other sign-in refusal is the hook's toast, with no field marked", async () => {
    signIn.mockImplementation(async () => {
        const limited = new AppError({ status: 429, error: { status: 429, value: 'Too many requests' } });
        onMutationError(limited);
        throw limited;
    });
    await renderPage(<LoginPage />);
    await type('Username', 'anouk');
    await type('Password', 'secret');
    await act(async () => pressEnter(field('Password')));

    expect(toasts).toEqual(['Too many requests']);
    expect(messageUnder('Password')).toBeUndefined();
    expect(field('Password').getAttribute('aria-invalid')).toBeNull();
    expect(field('Username').getAttribute('aria-invalid')).toBeNull();
});

test("a guest's code goes to the address it was sent to, and each refusal reads under its field", async () => {
    answers['request-otp'] = refusal('No shared resources found for this email');
    await renderPage(<LoginPage email="joris@example.com" />);
    await act(async () => pressEnter(field('Email')));
    await waitUntil(
        () => document.activeElement === field('Email') && messageUnder('Email') !== undefined,
        'the refusal and the focus',
    );
    expect(messageUnder('Email')).toBe('No shared resources found for this email');

    delete answers['request-otp'];
    await act(async () => pressEnter(field('Email')));
    expect(document.activeElement).toBe(field('One-time code'));

    await type('One-time code', 'RTF');
    await act(async () => pressEnter(field('One-time code')));
    expect(messageUnder('One-time code')).toBe('Code must be 6 letters, A to Z');

    answers['verify-otp'] = refusal("That code isn't right. Check the letters and try again.");
    await type('One-time code', 'RTFWWQ');
    await act(async () => pressEnter(field('One-time code')));
    await waitUntil(
        () => document.activeElement === field('One-time code') && messageUnder('One-time code') !== undefined,
        'the refusal and the focus',
    );
    expect(messageUnder('One-time code')).toBe("That code isn't right. Check the letters and try again.");

    const sent = fetchSpy.mock.calls.map(([url, init]) => [String(url).split('/guest-auth/')[1], init]);
    expect(sent).toEqual([
        ['request-otp', { ...post({ email: 'joris@example.com' }), credentials: 'same-origin' }],
        ['request-otp', { ...post({ email: 'joris@example.com' }), credentials: 'same-origin' }],
        ['verify-otp', { ...post({ email: 'joris@example.com', otp: 'RTFWWQ' }), credentials: 'include' }],
    ]);
});

test.each([
    ['zoë@example.com', 'zoë@example.com'],
    [' Zoe@münchen.de ', 'Zoe@münchen.de'],
])('a guest who types %p gets and enters the code as %p', async (typed, sentAs) => {
    await renderPage(<LoginPage />);
    await clickTab('Guest');
    await type('Email', typed);
    await act(async () => pressEnter(field('Email')));
    await type('One-time code', 'RTFWWQ');
    await act(async () => pressEnter(field('One-time code')));
    expect(fetchSpy.mock.calls.map(([, init]) => init?.body)).toEqual([
        JSON.stringify({ email: sentAs }),
        JSON.stringify({ email: sentAs, otp: 'RTFWWQ' }),
    ]);
});

test('a guest without a mail goes back to their address and asks again', async () => {
    await renderPage(<LoginPage />);
    await clickTab('Guest');
    await type('Email', 'jori@example.com');
    await act(async () => pressEnter(field('Email')));
    await act(async () => button('Ask for a code again').click());
    expect(document.activeElement).toBe(field('Email'));
    expect(field('Email').getAttribute('value')).toBe('jori@example.com');

    await type('Email', 'joris@example.com');
    await act(async () => pressEnter(field('Email')));
    await type('One-time code', 'RTFWWQ');
    await act(async () => pressEnter(field('One-time code')));
    expect(fetchSpy.mock.calls.at(-1)?.[1]?.body).toBe(JSON.stringify({ email: 'joris@example.com', otp: 'RTFWWQ' }));
});

test.each([
    ['in small letters', 'rtfwwq'],
    ['with spaces and a line break in front', ' \n RTFWWQ '],
    ['in groups', 'RTF-WWQ'],
])('a code %s is sent as its six capitals', async (_how, typed) => {
    await renderPage(<LoginPage email="joris@example.com" />);
    await act(async () => pressEnter(field('Email')));
    await type('One-time code', typed);
    await act(async () => pressEnter(field('One-time code')));
    expect(fetchSpy.mock.calls.at(-1)?.[1]?.body).toBe(JSON.stringify({ email: 'joris@example.com', otp: 'RTFWWQ' }));
});

// The first of the Cyrillic row is С, not the Latin C it looks like.
test.each(['RTFWW', 'RTFWWQQ', '123456', `${String.fromCharCode(0x421)}TFWWQ`])(
    'a code typed as %p is never sent, so it costs no guess',
    async (typed) => {
        await renderPage(<LoginPage email="joris@example.com" />);
        await act(async () => pressEnter(field('Email')));
        await type('One-time code', typed);
        await act(async () => pressEnter(field('One-time code')));
        expect(messageUnder('One-time code')).toBe('Code must be 6 letters, A to Z');
        expect(fetchSpy.mock.calls.filter(([url]) => String(url).endsWith('/verify-otp'))).toHaveLength(0);
    },
);

test("a guest's rate limit, a server error or no connection is a toast, with no field marked", async () => {
    await renderPage(<LoginPage email="joris@example.com" />);
    for (const [answer, toast] of [
        [
            refusal('Too many requests for this email — try again later', 429),
            'Too many requests for this email — try again later',
        ],
        [refusal('Failed to send verification code', 500), 'Failed to send verification code'],
        [refusal('Not from here', 403), 'Not from here'],
        [offline, "Can't reach the server"],
    ] as const) {
        answers['request-otp'] = answer;
        await act(async () => pressEnter(field('Email')));
        expect(toasts.splice(0)).toEqual([toast]);
        expect(field('Email').getAttribute('aria-invalid')).toBeNull();
        expect(alertText()).toBeNull();
    }

    delete answers['request-otp'];
    await act(async () => pressEnter(field('Email')));
    await type('One-time code', 'RTFWWQ');
    for (const [answer, toast] of [
        [refusal('Failed to create guest user', 500), 'Failed to create guest user'],
        [offline, "Can't reach the server"],
    ] as const) {
        answers['verify-otp'] = answer;
        await act(async () => pressEnter(field('One-time code')));
        expect(toasts.splice(0)).toEqual([toast]);
        expect(field('One-time code').getAttribute('aria-invalid')).toBeNull();
    }
});

test('too many wrong codes reads under the code, since only asking again helps', async () => {
    answers['verify-otp'] = refusal('Too many wrong codes. Ask for a code again to go on.', 429);
    await renderPage(<LoginPage email="joris@example.com" />);
    await act(async () => pressEnter(field('Email')));
    await type('One-time code', 'RTFWWQ');
    await act(async () => pressEnter(field('One-time code')));
    await waitUntil(() => messageUnder('One-time code') !== undefined, 'the refusal');
    expect(messageUnder('One-time code')).toBe('Too many wrong codes. Ask for a code again to go on.');
    expect(toasts).toEqual([]);
});

test("a deactivated guest's right code reads above the code form, with no field marked and no toast", async () => {
    answers['verify-otp'] = refusal('This account is deactivated. Ask your administrator.', 403);
    await renderPage(<LoginPage email="joris@example.com" />);
    await act(async () => pressEnter(field('Email')));
    await type('One-time code', 'RTFWWQ');
    await act(async () => pressEnter(field('One-time code')));
    await waitUntil(() => alertText() !== null, 'the refusal');
    expect(alertText()).toBe('This account is deactivated. Ask your administrator.');
    expect(field('One-time code').getAttribute('aria-invalid')).toBeNull();
    expect(toasts).toEqual([]);
});

test('a second Enter after the code went through sends nothing while the page reloads', async () => {
    await renderPage(<LoginPage email="joris@example.com" />);
    await act(async () => pressEnter(field('Email')));
    await type('One-time code', 'RTFWWQ');
    await act(async () => pressEnter(field('One-time code')));
    await act(async () => pressEnter(field('One-time code')));

    expect(loaded).toHaveLength(1);
    expect(fetchSpy.mock.calls.filter(([url]) => String(url).endsWith('/verify-otp'))).toHaveLength(1);
});

// The login page then goes on to the page that asked for sign-in, which would show the old code again.
test("a guest's sign-in loads the login page without a failed one's code", async () => {
    await renderPage(<LoginPage email="joris@example.com" />, '/?error=access_denied');
    await clickTab('Guest');
    await act(async () => pressEnter(field('Email')));
    await type('One-time code', 'RTFWWQ');
    await act(async () => pressEnter(field('One-time code')));
    expect(loaded).toEqual(['http://localhost:3000/space/login?redirect=%2Fservices']);
});

test('a password sign-in runs the route again, which goes on to the next page', async () => {
    signedIn = true;
    let loads = 0;
    await renderPage(<LoginPage />, '/', () => {
        loads++;
    });
    expect(loads).toBe(2);
});

const post = (body: object) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
});

// In a memory router at `at`, as every app's /login route renders it.
async function renderPage(element: ReactElement, at = '/', beforeLoad?: () => void) {
    const root = router.createRootRoute({ component: () => element, beforeLoad });
    const memory = router.createRouter({
        routeTree: root,
        history: router.createMemoryHistory({ initialEntries: [at] }),
    });
    await memory.load();
    const rendered = await renderInDocument(createElement(router.RouterProvider, { router: memory }));
    return { ...rendered, location: () => memory.state.location };
}

// As a browser clicks: Radix switches the tab on the press, then the press focuses the tab. The new panel has another
// height, so the centred card moves and the click lands on the page behind the tab, never on the tab.
async function clickTab(label: string) {
    const tab = theTab(label);
    // React renders the press's change at once, as a browser's discrete event does, and the tab's focus follows in the
    // same task.
    act(() => {
        tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    });
    act(() => tab.focus());
    await act(async () => {
        document.body.click();
        await new Promise((resolve) => setTimeout(resolve));
    });
}

function theTab(label: string): HTMLElement {
    const tab = [...document.querySelectorAll('[role="tab"]')].find((element) => element.textContent === label);
    if (!(tab instanceof HTMLElement)) throw new Error(`no ${label} tab`);
    return tab;
}

function messageUnder(label: string): string | undefined {
    const id = field(label).getAttribute('aria-describedby')?.split(' ').at(-1);
    const message = id ? document.getElementById(id) : null;
    return message?.dataset.slot === 'field-error' ? (message.textContent ?? undefined) : undefined;
}

function buttonOrNull(label: string): HTMLButtonElement | null {
    return [...document.querySelectorAll('button')].find((element) => element.textContent === label) ?? null;
}

function button(label: string): HTMLButtonElement {
    const found = buttonOrNull(label);
    if (!found) throw new Error(`no ${label} button`);
    return found;
}

// The sentence above a form, not a field's own message, which is read out as an alert too.
function alertText(): string | null {
    return document.querySelector('[role="alert"]:not([data-slot="field-error"])')?.textContent ?? null;
}
