// A member's sign-in sends better-auth the address and password as typed. Wrong credentials are the form's to show
// under the password, so the hook raises no toast for them; a rate limit, a server error or no connection is a toast,
// in better-auth's words where it gave some. A session that must set up the 2FA this server requires is no user yet.
import { afterAll, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';
import { waitUntil } from '../../../wait-until';

installHappyDom();

let answer: () => Promise<{ data: unknown; error: unknown }> = async () => ({ data: null, error: null });
const sent: { email: string; password: string }[] = [];
let session: { user: { id: string; mustSetUpTwoFactor?: true } } | null = null;
let ssoAnswer: () => Promise<{ data: unknown; error: unknown }> = async () => ({ data: null, error: null });
const ssoSent: { path: string; body: unknown }[] = [];

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realClientModule = { ...(await import('../../../../core/auth/hooks/use-auth-client')) };
mock.module('../../../../core/auth/hooks/use-auth-client', () => ({
    authClient: {
        getSession: async () => ({ data: session, error: null }),
        $fetch: (path: string, { body }: { body: unknown }) => {
            ssoSent.push({ path, body });
            return ssoAnswer();
        },
        signIn: {
            email: (input: { email: string; password: string }) => {
                sent.push(input);
                return answer();
            },
        },
    },
}));

const toasts: string[] = [];
const realSonner = { ...(await import('sonner')) };
mock.module('sonner', () => ({
    ...realSonner,
    toast: { ...realSonner.toast, error: (message: string) => toasts.push(message) },
}));

afterAll(() => {
    mock.module('../../../../core/auth/hooks/use-auth-client', () => realClientModule);
    mock.module('sonner', () => realSonner);
});

const { act, createElement } = await import('react');
const { AuthProvider, useAuth } = await import('../../../../core/auth/auth-context');
const {
    isRefusedAccount,
    isRefusedCredentials,
    isRefusedSsoAddress,
    loadIntoSession,
    ssoErrorMessage,
    usePasswordSignIn,
    useSsoSignIn,
} = await import('../../../../core/auth/hooks/use-sign-in');

beforeEach(() => {
    sent.length = 0;
    ssoSent.length = 0;
    toasts.length = 0;
});

async function signIn(): Promise<unknown> {
    const { latest, unmount } = await renderHook(usePasswordSignIn, new QueryClient(), (children) =>
        createElement(AuthProvider, null, children),
    );
    const error = await latest
        .mutateAsync({ email: 'anouk@tuimel.example', password: 'secret' })
        .catch((caught: unknown) => caught);
    await unmount();
    return error;
}

test('a sign-in whose account must set up 2FA first leaves no user, and says the setup is due', async () => {
    const seen: ReturnType<typeof useAuth>[] = [];
    const { latest, unmount } = await renderHook(
        () => {
            seen.push(useAuth());
            return usePasswordSignIn();
        },
        new QueryClient(),
        (children) => createElement(AuthProvider, null, children),
    );
    const signInTo = async (user: { id: string; mustSetUpTwoFactor?: true }) => {
        session = { user };
        answer = async () => ({ data: { user: { id: user.id } }, error: null });
        await act(() => latest.mutateAsync({ email: 'anouk@tuimel.example', password: 'secret' }));
        const { user: signedIn, isAuthenticated, mustSetUpTwoFactor } = seen.at(-1) ?? {};
        return { id: signedIn?.id, isAuthenticated, mustSetUpTwoFactor };
    };
    expect(await signInTo({ id: 'u1', mustSetUpTwoFactor: true })).toEqual({
        id: undefined,
        isAuthenticated: false,
        mustSetUpTwoFactor: true,
    });
    expect(await signInTo({ id: 'u1' })).toEqual({ id: 'u1', isAuthenticated: true, mustSetUpTwoFactor: false });
    session = null;
    await unmount();
});

test('sends the address and password, and a wrong password raises no toast', async () => {
    answer = async () => ({ data: null, error: { status: 401, message: 'Invalid email or password' } });
    const error = await signIn();
    expect(sent).toEqual([{ email: 'anouk@tuimel.example', password: 'secret' }]);
    expect(isRefusedCredentials(error)).toBe(true);
    expect(error instanceof Error && error.message).toBe('Invalid email or password');
    expect(toasts).toEqual([]);
});

test('a deactivated account raises no toast, since the form says it above its fields', async () => {
    answer = async () => ({
        data: null,
        error: {
            status: 403,
            statusText: 'Forbidden',
            code: 'account_deactivated',
            message: 'This account is deactivated. Ask your administrator.',
        },
    });
    const error = await signIn();
    expect(isRefusedAccount(error)).toBe(true);
    expect(isRefusedCredentials(error)).toBe(false);
    expect(error instanceof Error && error.message).toBe('This account is deactivated. Ask your administrator.');
    expect(toasts).toEqual([]);
});

for (const [what, failure, toast] of [
    [
        'a rate limit',
        { status: 429, statusText: 'Too Many Requests', message: 'Too many requests' },
        'Too many requests',
    ],
    [
        'a server error',
        { status: 500, statusText: 'Internal Server Error', message: 'Database locked' },
        'Database locked',
    ],
] as const) {
    test(`${what} is a toast in better-auth's words`, async () => {
        answer = async () => ({ data: null, error: failure });
        const error = await signIn();
        expect(isRefusedCredentials(error)).toBe(false);
        expect(toasts).toEqual([toast]);
    });
}

test('no connection is a toast', async () => {
    answer = async () => {
        throw new TypeError('Failed to fetch');
    };
    const error = await signIn();
    expect(isRefusedCredentials(error)).toBe(false);
    expect(toasts).toEqual(['Login failed']);
});

// The SSO start's answer for a sign-in by SSO, from the page at `at`, and where the page went then. A load never
// resolves, so the start is done once it failed or the page went.
async function startSso(
    start: { domain: string } | { email: string },
    at = 'http://localhost:3000/space/login',
    options?: { confirm: boolean },
): Promise<{ error: unknown; loaded: string }> {
    let href = at;
    Object.defineProperty(window.location, 'href', {
        configurable: true,
        get: () => href,
        set: (value: string) => {
            href = value;
        },
    });
    const { latest, unmount } = await renderHook(() => useSsoSignIn(options), new QueryClient());
    let failed = false;
    let error: unknown;
    latest.mutateAsync(start).catch((caught: unknown) => {
        failed = true;
        error = caught;
    });
    await waitUntil(() => failed || href !== at, 'the SSO start to fail or load the next page');
    await unmount();
    Reflect.deleteProperty(window.location, 'href');
    return { error, loaded: href };
}

test("an SSO start returns to this page without an old error, and loads the provider's page", async () => {
    const page = 'http://localhost:3000/space/login?redirect=%2Fservices';
    ssoAnswer = async () => ({ data: { url: 'https://login.acme.example/authorize?state=1' }, error: null });

    const { error, loaded } = await startSso(
        { domain: 'acme.example' },
        `${page}&error=access_denied&error_description=Evil#top`,
    );

    expect(error).toBeUndefined();
    expect(ssoSent).toEqual([
        { path: '/sign-in/sso', body: { domain: 'acme.example', callbackURL: page, errorCallbackURL: page } },
    ]);
    expect(loaded).toBe('https://login.acme.example/authorize?state=1');
});

// A second load of the login system's page can sign the person in twice, and the later one finds its state used up.
test('the client leaves the load of the page an SSO start answers with to the hook', async () => {
    const page = window.location.href;
    let href = page;
    Object.defineProperty(window.location, 'href', {
        configurable: true,
        get: () => href,
        set: (to: string) => {
            href = to;
        },
    });
    const { data } = await realClientModule.authClient.$fetch<{ url: string }>('/sign-in/sso', {
        method: 'POST',
        customFetchImpl: async () =>
            Response.json({ url: 'https://login.acme.example/authorize?state=1', redirect: true }),
    });
    Reflect.deleteProperty(window.location, 'href');
    expect(data?.url).toBe('https://login.acme.example/authorize?state=1');
    expect(href).toBe(page);
});

// The start refuses a way back that is not in canonical form, or that keeps a backslash in its query.
test('an SSO start sends its way back in canonical form, a backslash in the query percent-encoded', async () => {
    ssoAnswer = async () => ({ data: { url: 'https://login.acme.example/authorize?state=1' }, error: null });
    await startSso({ domain: 'acme.example' }, 'http://LOCALHOST:3000/space/login?redirect=/a\\b c#top');
    const page = 'http://localhost:3000/space/login?redirect=%2Fa%5Cb+c';
    expect(ssoSent).toEqual([
        { path: '/sign-in/sso', body: { domain: 'acme.example', callbackURL: page, errorCallbackURL: page } },
    ]);
});

test('a confirm from a signed-in page asks for a new login, and returns to that page without an old error', async () => {
    const services = 'http://localhost:3000/space/services';
    const withOldError = `${services}?error=access_denied&error_description=Evil#keys`;
    ssoAnswer = async () => ({ data: { url: 'https://login.acme.example/authorize?state=1' }, error: null });

    const { loaded } = await startSso({ email: 'anouk@acme.example' }, withOldError, { confirm: true });

    expect(ssoSent).toEqual([
        {
            path: '/sign-in/sso',
            body: {
                email: 'anouk@acme.example',
                callbackURL: services,
                errorCallbackURL: services,
                additionalParams: { prompt: 'login' },
            },
        },
    ]);
    expect(loaded).toBe('https://login.acme.example/authorize?state=1');
});

// One set of words fits a typed address, the login page's one-domain button and Space's confirm of a member's own.
test("a typed address the start refuses is the field's, in fixed words; by domain the same words are a toast", async () => {
    ssoAnswer = async () => ({ data: null, error: { status: 404, message: 'No provider found for the issuer' } });
    const typed = await startSso({ email: 'anouk@nowhere.example' });
    expect(isRefusedSsoAddress(typed.error)).toBe(true);
    expect(typed.error instanceof Error && typed.error.message).toBe(
        "This domain doesn't sign in with SSO. Ask your administrator.",
    );
    expect(toasts).toEqual([]);

    ssoAnswer = async () => ({ data: null, error: { status: 401, message: 'Provider domain has not been verified' } });
    await startSso({ domain: 'acme.example' });
    expect(toasts).toEqual(["SSO for this domain isn't ready yet. Ask your administrator."]);
});

test('a rate limit on the SSO start is a toast, also for a typed address', async () => {
    ssoAnswer = async () => ({ data: null, error: { status: 429, message: 'Too many requests' } });
    const { error } = await startSso({ email: 'anouk@acme.example' });
    expect(isRefusedSsoAddress(error)).toBe(false);
    expect(toasts).toEqual(['Too many requests']);
});

test("a load the browser's Back undoes from its cache settles, so the form's button stops spinning", async () => {
    let href = 'http://localhost:3000/space/login';
    Object.defineProperty(window.location, 'href', {
        configurable: true,
        get: () => href,
        set: (value: string) => {
            href = value;
        },
    });
    const listen = spyOn(window, 'addEventListener');
    const unlisten = spyOn(window, 'removeEventListener');
    let settled = false;
    // A settled load has run its callback by the next task.
    const nextTask = () => new Promise((resolve) => setTimeout(resolve));

    loadIntoSession('https://login.acme.example/authorize?state=1').then(() => {
        settled = true;
    });
    expect(href).toBe('https://login.acme.example/authorize?state=1');
    await nextTask();
    expect(settled).toBe(false);
    // A page that shows for the first time, as this one may while it still loads, is no return from the cache.
    window.dispatchEvent(Object.assign(new window.Event('pageshow'), { persisted: false }));
    await nextTask();
    expect(settled).toBe(false);
    window.dispatchEvent(Object.assign(new window.Event('pageshow'), { persisted: true }));
    await nextTask();
    expect(settled).toBe(true);
    // Each load stops listening once it settled, so a page the browser brings back again and again collects none.
    const [handler] = listen.mock.calls.filter(([type]) => type === 'pageshow').map(([, added]) => added);
    expect(unlisten.mock.calls.some(([type, removed]) => type === 'pageshow' && removed === handler)).toBe(true);
    listen.mockRestore();
    unlisten.mockRestore();
    Reflect.deleteProperty(window.location, 'href');
});

test('each code from a failed SSO sign-in has fixed words, and any other code the general ones', () => {
    expect(ssoErrorMessage('password_required')).toBe('Administrators sign in with their password, not with SSO.');
    // better-auth answers an admin's SSO sign-in so too, since an admin is never allowed SSO.
    expect(ssoErrorMessage('account not linked')).toBe(
        "SSO isn't allowed for this account yet. Sign in with your password, or ask your administrator to allow SSO. Administrators always sign in with their password.",
    );
    expect(ssoErrorMessage('account_deactivated')).toBe('This account is deactivated. Ask your administrator.');
    const general = "Signing in with SSO didn't work. Try again, or ask your administrator.";
    expect(ssoErrorMessage('state_mismatch')).toBe(general);
    expect(ssoErrorMessage('constructor')).toBe(general);
});
