// Space's Signed-in browsers page reads its rows through these hooks. Each row names its browser from the user agent in
// a few words, this browser first and marked, then the rest by last use. Signing out one or all the others sends
// better-auth's revocation and reads the list again; signing out every browser then signs this one out as the top bar
// does. A refusal is a toast in better-auth's words.
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { AppError } from '../../../../core/api-error';
import { browserKeys } from '../../../../core/auth/hooks/keys';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';
import { hasKey, trackingClient } from '../../../transfer-harness';

installHappyDom();

const REFUSED = { data: null, error: { status: 403, statusText: 'Forbidden', message: 'Disabled in demo mode' } };
const FAILED = { data: null, error: { status: 500, statusText: 'Internal Server Error' } };

function session(id: string, updatedAt: string, userAgent: string | null = null) {
    return {
        id,
        token: `token-${id}`,
        userAgent,
        ipAddress: id === 'phone' ? '203.0.113.7' : '',
        createdAt: new Date('2026-12-01T10:00:00Z'),
        updatedAt: new Date(updatedAt),
    };
}

type Answer = { data: unknown; error: unknown };
let listAnswer: () => Promise<Answer>;
let currentAnswer: () => Promise<Answer>;
let revokeAnswer: () => Promise<Answer>;
const sent: [string, unknown][] = [];
const logout = mock(async () => {});

const realClientModule = { ...(await import('../../../../core/auth/hooks/use-auth-client')) };
mock.module('../../../../core/auth/hooks/use-auth-client', () => ({
    authClient: {
        listSessions: () => listAnswer(),
        getSession: () => currentAnswer(),
        revokeSession: (body: unknown) => {
            sent.push(['revoke-session', body]);
            return revokeAnswer();
        },
        revokeOtherSessions: () => {
            sent.push(['revoke-other-sessions', undefined]);
            return revokeAnswer();
        },
        revokeSessions: () => {
            sent.push(['revoke-sessions', undefined]);
            return revokeAnswer();
        },
    },
}));

const realAuthContext = { ...(await import('../../../../core/auth/auth-context')) };
mock.module('../../../../core/auth/auth-context', () => ({
    ...realAuthContext,
    useAuth: () => ({ user: { id: 'u1' }, logout }),
}));

const toasts: string[] = [];
const realSonner = { ...(await import('sonner')) };
mock.module('sonner', () => ({
    ...realSonner,
    toast: { ...realSonner.toast, error: (message: string) => toasts.push(message) },
}));

afterAll(() => {
    mock.module('../../../../core/auth/hooks/use-auth-client', () => realClientModule);
    mock.module('../../../../core/auth/auth-context', () => realAuthContext);
    mock.module('sonner', () => realSonner);
});

const { act } = await import('react');
const { useSignedInBrowsers, useSignOutBrowser, useSignOutEveryBrowser, useSignOutOtherBrowsers } = await import(
    '../../../../core/auth/hooks/use-signed-in-browsers'
);

beforeEach(() => {
    sent.length = 0;
    logout.mockClear();
    toasts.length = 0;
    listAnswer = async () => ({
        data: [
            session(
                'desk',
                '2026-12-05T09:00:00Z',
                'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
            ),
            session('here', '2026-12-02T09:00:00Z'),
            session('phone', '2026-12-08T09:00:00Z'),
        ],
        error: null,
    });
    currentAnswer = async () => ({ data: { session: { id: 'here' } }, error: null });
    revokeAnswer = async () => ({ data: { status: true }, error: null });
});

const CHROME = '(KHTML, like Gecko) Chrome/131.0.0.0';

test('a user agent reads as its browser and system, or as unknown when it names neither', async () => {
    const agents: [string | null, string][] = [
        ['Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:133.0) Gecko/20100101 Firefox/133.0', 'Firefox on macOS'],
        [`Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ${CHROME} Safari/537.36`, 'Chrome on Windows'],
        [
            `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ${CHROME} Safari/537.36 Edg/131.0.0.0`,
            'Edge on Windows',
        ],
        [
            'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
            'Safari on iOS',
        ],
        [
            `Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 ${CHROME} Mobile Safari/537.36`,
            'Chrome on Android',
        ],
        [
            `Mozilla/5.0 (Linux; Android 15; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 ${CHROME} Mobile Safari/537.36`,
            'Samsung Internet on Android',
        ],
        ['Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0', 'Firefox on Linux'],
        ['curl/8.4.0', 'Unknown browser'],
        [null, 'Unknown browser'],
    ];
    // Each a day older than the one before, so the list keeps their order.
    listAnswer = async () => ({
        data: agents.map(([agent], day) =>
            session(`s${day}`, new Date(Date.UTC(2026, 11, 28 - day)).toISOString(), agent),
        ),
        error: null,
    });
    currentAnswer = async () => ({ data: { session: { id: 'elsewhere' } }, error: null });
    const state = await readBrowsers();
    expect(state?.data).toEqual(agents.map(([, browser]) => expect.objectContaining({ browser })));
});

// Renders the list and waits until its read has settled.
async function readBrowsers() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = await renderHook(useSignedInBrowsers, queryClient);
    const query = queryClient.getQueryCache().find({ queryKey: browserKeys.list('u1') });
    while (query?.state.status === 'pending') await new Promise((settle) => setTimeout(settle, 1));
    await unmount();
    return query?.state;
}

test('this browser comes first and marked, then the others by last use, newest first', async () => {
    const state = await readBrowsers();
    expect(state?.data).toEqual([
        {
            token: 'token-here',
            browser: 'Unknown browser',
            ipAddress: '',
            signedInAt: new Date('2026-12-01T10:00:00Z'),
            lastActiveAt: new Date('2026-12-02T09:00:00Z'),
            current: true,
        },
        {
            token: 'token-phone',
            browser: 'Unknown browser',
            ipAddress: '203.0.113.7',
            signedInAt: new Date('2026-12-01T10:00:00Z'),
            lastActiveAt: new Date('2026-12-08T09:00:00Z'),
            current: false,
        },
        {
            token: 'token-desk',
            browser: 'Firefox on Linux',
            ipAddress: '',
            signedInAt: new Date('2026-12-01T10:00:00Z'),
            lastActiveAt: new Date('2026-12-05T09:00:00Z'),
            current: false,
        },
    ]);
});

test('a refused list, or a failed read of this session, fails in better-auth words or the fallback', async () => {
    listAnswer = async () => REFUSED;
    const refused = (await readBrowsers())?.error;
    expect(refused instanceof AppError && [refused.status, refused.message]).toEqual([403, 'Disabled in demo mode']);

    listAnswer = async () => ({ data: [], error: null });
    currentAnswer = async () => FAILED;
    const failed = (await readBrowsers())?.error;
    expect(failed instanceof AppError && [failed.status, failed.message]).toEqual([
        500,
        'Failed to load your signed-in browsers',
    ]);
});

// Runs one mutation of a hook and records what it invalidated, and its failure if any.
async function mutate<T>(use: () => { mutateAsync: (input: T) => Promise<unknown> }, input: T) {
    const { queryClient, invalidated } = trackingClient();
    const { latest, unmount } = await renderHook(use, queryClient);
    let failure: unknown = null;
    await act(async () => {
        await latest.mutateAsync(input).catch((error: unknown) => (failure = error));
    });
    await unmount();
    return { invalidated, failure };
}

test('signing out one browser sends its token and reads the list again', async () => {
    const { invalidated } = await mutate(useSignOutBrowser, 'token-phone');
    expect(sent).toEqual([['revoke-session', { token: 'token-phone' }]]);
    expect(hasKey(invalidated, browserKeys.all)).toBe(true);
});

test('signing out the other browsers sends one revocation and reads the list again', async () => {
    const { invalidated } = await mutate(useSignOutOtherBrowsers, undefined);
    expect(sent).toEqual([['revoke-other-sessions', undefined]]);
    expect(hasKey(invalidated, browserKeys.all)).toBe(true);
});

test('signing out of every browser sends one revocation, then signs this browser out as the top bar does', async () => {
    await mutate(useSignOutEveryBrowser, undefined);
    expect(sent).toEqual([['revoke-sessions', undefined]]);
    expect(logout).toHaveBeenCalledTimes(1);
});

test('a refused sign-out is a toast, in better-auth words or the fallback', async () => {
    revokeAnswer = async () => REFUSED;
    await mutate(useSignOutBrowser, 'token-phone');
    revokeAnswer = async () => FAILED;
    await mutate(useSignOutOtherBrowsers, undefined);
    await mutate(useSignOutEveryBrowser, undefined);
    expect(toasts).toEqual([
        'Disabled in demo mode',
        'Failed to sign out the other browsers',
        'Failed to sign out every browser',
    ]);
    expect(logout).not.toHaveBeenCalled();
});
