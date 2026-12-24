// The server refuses a session that must set up 2FA first, with its own code. Every app then loads Space's setup page
// in place of the page, at its start and after a password sign-in alike, and keeps its loading screen or the form's
// spinner until then. The setup page itself and the public site, which has no loading screen, stay where they are. Any
// other session signs its user in, at the start and after a sign-in.
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { TWO_FACTOR_SETUP_REQUIRED } from '@workspace/lib/constants/auth';
import { installHappyDom } from '../../happy-dom';
import { renderHook } from '../../render-hook';
import { waitUntil } from '../../wait-until';

installHappyDom();

const SETUP_DUE = { data: null, error: { status: 403, code: TWO_FACTOR_SETUP_REQUIRED } };
const SIGNED_OUT = { data: null, error: null };
let session: { data: unknown; error: unknown } = SIGNED_OUT;

// A copy, because mock.module rewrites a loaded module's exports in place, and afterAll puts the original back.
const realClient = { ...(await import('../../../core/auth/hooks/use-auth-client')) };
mock.module('../../../core/auth/hooks/use-auth-client', () => ({
    authClient: {
        getSession: async () => session,
        signIn: { email: async () => ({ data: { user: { id: 'u1' } }, error: null }) },
    },
}));
afterAll(() => {
    mock.module('../../../core/auth/hooks/use-auth-client', () => realClient);
});

const { act, createElement } = await import('react');
const { AuthProvider, useAuth } = await import('../../../core/auth/auth-context');

const start = window.location.href;
const loaded: string[] = [];
const replace = spyOn(window.location, 'replace').mockImplementation((url) => {
    loaded.push(String(url));
});
afterAll(() => replace.mockRestore());

beforeEach(() => {
    session = SIGNED_OUT;
    loaded.length = 0;
});
let unmount = async () => {};
afterEach(async () => {
    await unmount();
    window.history.replaceState(null, '', start);
});

// The auth value of a page at `path`, once it left its loading screen.
async function open(path: string, loadingFallback: string | null = 'Loading') {
    window.history.replaceState(null, '', path);
    const seen: ReturnType<typeof useAuth>[] = [];
    const rendered = await renderHook(
        () => {
            seen.push(useAuth());
        },
        new QueryClient(),
        (children) => createElement(AuthProvider, { loadingFallback, children }),
    );
    unmount = rendered.unmount;
    return seen;
}

const setupFor = (path: string) =>
    new URL(`/setup-2fa?${new URLSearchParams({ redirect: new URL(path, start).href })}`, start).href;

test('an app loads the setup with the way back, and shows nothing of itself', async () => {
    session = SETUP_DUE;
    const seen = await open('/mail/box/inbox?page=2');
    expect(loaded).toEqual([setupFor('/mail/box/inbox?page=2')]);
    expect(seen).toEqual([]);
});

test('a password sign-in loads the setup, and stays pending until the page goes', async () => {
    const seen = await open('/login?redirect=%2Fservices');
    session = SETUP_DUE;
    let settled = false;
    void seen
        .at(-1)
        ?.login('anouk@tuimel.example', 'secret')
        .then(() => {
            settled = true;
        });
    await waitUntil(() => loaded.length > 0, 'the setup to load');
    expect(loaded).toEqual([setupFor('/login?redirect=%2Fservices')]);
    expect(settled).toBe(false);
});

test.each([
    ['the setup page', '/setup-2fa?redirect=%2Fservices', 'Loading'],
    ['the public site', '/support/account/two-factor', null],
])('%s opens with no user', async (_name, path, loadingFallback) => {
    session = SETUP_DUE;
    const seen = await open(path, loadingFallback);
    await waitUntil(() => seen.at(-1)?.isLoading === false, 'the session check to answer');
    expect(seen.at(-1)).toMatchObject({ isAuthenticated: false, mustSetUpTwoFactor: true });
    expect(loaded).toEqual([]);
});

test('a session signs its user in, at the start of a page and after a password sign-in', async () => {
    const signedIn = { data: { user: { id: 'u1' } }, error: null };
    session = signedIn;
    const atStart = await open('/mail');
    expect(atStart.at(-1)).toMatchObject({ isAuthenticated: true, user: { id: 'u1' } });
    await unmount();

    session = SIGNED_OUT;
    const afterLogin = await open('/login');
    expect(afterLogin.at(-1)).toMatchObject({ isAuthenticated: false, mustSetUpTwoFactor: false });
    session = signedIn;
    await act(async () => {
        expect(await afterLogin.at(-1)?.login('anouk@tuimel.example', 'secret')).toEqual({ success: true });
    });
    expect(afterLogin.at(-1)).toMatchObject({ isAuthenticated: true, user: { id: 'u1' } });
    expect(loaded).toEqual([]);
});

test('a session the server could not read after a sign-in is a failed sign-in', async () => {
    const seen = await open('/login');
    const error = { status: 500, message: 'Database locked' };
    session = { data: null, error };
    expect(await seen.at(-1)?.login('anouk@tuimel.example', 'secret')).toEqual({ success: false, error });
});
