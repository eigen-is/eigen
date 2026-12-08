// The single sign-on page's hooks send what the page gives them and refresh what each write changed. An add resolves
// once the shown list was read again, and a 400 or 409 on add is left to the form. A check reads the providers, its DNS
// step, the users and the public config's sign-on domains again however it ends, since a failure may have written part
// of it, and toasts a failure's reason. A remove reads the providers, the users and the public config again however it
// ends, and leaves the step of the provider on screen alone; a step is dropped once its detail closes. A guest asks for
// no list.
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { renderHook } from '../../../render-hook';
import { hasKey, installTransferHarness, toasts, trackingClient } from '../../../transfer-harness';

installTransferHarness();

const PROVIDER = {
    providerId: 'sso-1',
    issuer: 'https://login.acme.com/',
    domain: 'acme.com',
    redirectUrl: 'https://eigen.test/eigen/auth/sso/callback',
    domainVerified: false,
};
const OTHER = { ...PROVIDER, providerId: 'sso-0', domain: 'acme.org' };
const ok = (data: unknown) => ({ data, error: null, status: 200 });
const refusal = (status: number, value: string) => ({ data: null, error: { status, value }, status });

// Each request the hooks send, and what the next one answers.
const sent: [string, unknown][] = [];
let answer: { data: unknown; error: unknown; status: number } = ok(PROVIDER);
// A list read waits for this, so a test can tell whether a write waited for the read.
let listDelay = Promise.resolve();
const reply = (request: string, body?: unknown) => {
    sent.push([request, body]);
    return answer;
};
const realApiModule = { ...(await import('../../../../core/api')) };
const providers = Object.assign(
    ({ providerId }: { providerId: string }) => ({
        delete: async () => reply(`delete ${providerId}`),
        'client-secret': { put: async (body: unknown) => reply(`secret ${providerId}`, body) },
        'dns-record': Object.assign(
            { get: async () => reply(`step ${providerId}`) },
            { check: { post: async () => reply(`check ${providerId}`) } },
        ),
    }),
    {
        get: async () => {
            await listDelay;
            return reply('list');
        },
        post: async (body: unknown) => reply('add', body),
    },
);
mock.module('../../../../core/api', () => ({ ...realApiModule, settingsApi: { sso: { providers } } }));
// The signed-in user, whom a test may make a guest.
let me: { id: string; role: string } = { id: 'u1', role: 'user' };
const realAuthContextModule = { ...(await import('../../../../core/auth/auth-context')) };
mock.module('../../../../core/auth/auth-context', () => ({ useAuth: () => ({ user: me }) }));
afterAll(() => {
    mock.module('../../../../core/api', () => realApiModule);
    mock.module('../../../../core/auth/auth-context', () => realAuthContextModule);
});

const { act } = await import('react');
const { adminKeys } = await import('../../../../core/admin/hooks/keys');
const { wasToasted } = await import('../../../../core/api-error');
const { publicKeys } = await import('../../../../core/public/hooks/keys');
const { ssoKeys } = await import('../../../../core/settings/hooks/keys');
const {
    useAddSsoProvider,
    useChangeSsoClientSecret,
    useCheckSsoDnsRecord,
    useRemoveSsoProvider,
    useSsoDnsStep,
    useSsoProviders,
} = await import('../../../../core/settings/hooks/use-sso-providers');

beforeEach(() => {
    sent.length = 0;
    toasts.length = 0;
    answer = ok(PROVIDER);
    listDelay = Promise.resolve();
    me = { id: 'u1', role: 'user' };
});

async function run<T>(use: () => { mutateAsync: (input: T) => Promise<unknown> }, input: T) {
    const { queryClient, invalidated } = trackingClient();
    queryClient.setQueryData(ssoKeys.providers(), [OTHER]);
    const { latest, unmount } = await renderHook(use, queryClient);
    let failure: unknown = null;
    await act(async () => {
        await latest.mutateAsync(input).catch((error: unknown) => (failure = error));
    });
    await unmount();
    return { invalidated, failure, providers: queryClient.getQueryData(ssoKeys.providers()) };
}

test('a guest asks for no provider list', async () => {
    me = { id: 'u1', role: 'guest' };
    const { queryClient } = trackingClient();
    const { unmount } = await renderHook(() => useSsoProviders(), queryClient);
    await unmount();
    expect(sent).toEqual([]);
});

const INPUT = { domain: 'acme.com', issuer: 'https://login.acme.com', clientId: 'eigen', clientSecret: 's3cret' };

test('Add sends what the owner typed and resolves only once the shown list was read again', async () => {
    const { queryClient, invalidated } = trackingClient();
    queryClient.setQueryData(ssoKeys.providers(), [OTHER]);
    listDelay = new Promise((resolve) => setTimeout(resolve, 20));
    const { latest, unmount } = await renderHook(() => {
        useSsoProviders();
        return useAddSsoProvider();
    }, queryClient);
    await act(async () => {
        await latest.mutateAsync(INPUT);
        expect(sent).toEqual([
            ['add', INPUT],
            ['list', undefined],
        ]);
    });
    await unmount();
    expect(hasKey(invalidated, ssoKeys.all)).toBe(true);
});

test("a taken domain's 409 and a 400 are left to the form, and any other failure is toasted", async () => {
    answer = refusal(409, 'This domain already has a sign-in provider');
    const taken = await run(useAddSsoProvider, INPUT);
    expect(taken.failure).toMatchObject({ status: 409, message: 'This domain already has a sign-in provider' });

    answer = refusal(400, 'Enter one domain, such as acme.com');
    const wrong = await run(useAddSsoProvider, INPUT);
    expect(wrong.failure).toMatchObject({ status: 400, message: 'Enter one domain, such as acme.com' });
    expect(toasts).toEqual([]);

    answer = refusal(403, 'Only the owner can do this');
    const forbidden = await run(useAddSsoProvider, INPUT);
    expect(toasts).toEqual(['error: Only the owner can do this']);
    expect(wasToasted(forbidden.failure)).toBe(true);
});

test('a check that succeeds refreshes the providers, the users and the sign-on domains of the public config', async () => {
    const { invalidated } = await run(() => useCheckSsoDnsRecord('sso-1'), undefined);
    expect(sent).toEqual([['check sso-1', undefined]]);
    expect(hasKey(invalidated, ssoKeys.all)).toBe(true);
    expect(hasKey(invalidated, adminKeys.users())).toBe(true);
    expect(hasKey(invalidated, publicKeys.config)).toBe(true);
});

test('a failed check reads the providers, its step, the users and the public config again and toasts the reason', async () => {
    for (const [status, reason] of [
        [409, 'The DNS record is not there yet. A change can take a while to show.'],
        [500, 'Internal Server Error'],
    ] as const) {
        toasts.length = 0;
        answer = refusal(status, reason);
        const { invalidated, failure } = await run(() => useCheckSsoDnsRecord('sso-1'), undefined);
        expect(hasKey(invalidated, ssoKeys.all)).toBe(true);
        expect(hasKey(invalidated, adminKeys.users())).toBe(true);
        expect(hasKey(invalidated, publicKeys.config)).toBe(true);
        expect(toasts).toEqual([`error: ${reason}`]);
        expect(wasToasted(failure)).toBe(true);
    }
});

test('a new client secret is sent for its provider and the toast says it saved', async () => {
    await run(() => useChangeSsoClientSecret('sso-1'), 'n3w');
    expect(sent).toEqual([['secret sso-1', { clientSecret: 'n3w' }]]);
    expect(toasts).toEqual(['success: Client secret saved']);
});

test('a remove leaves the step on screen alone, so the closing detail never asks for the removed provider', async () => {
    answer = ok({ record: null, guests: [] });
    const { queryClient } = trackingClient();
    const { latest, unmount } = await renderHook(() => {
        useSsoDnsStep(PROVIDER);
        return useRemoveSsoProvider();
    }, queryClient);
    answer = ok({ success: true });
    await act(async () => {
        await latest.mutateAsync('sso-1');
    });
    await unmount();
    expect(sent).toEqual([
        ['step sso-1', undefined],
        ['delete sso-1', undefined],
    ]);
});

test("a closed detail's step is dropped, so a provider added again never opens on the deleted token", async () => {
    answer = ok({ record: { name: '_eigen-sso-1.acme.com', value: 'OLD-TOKEN' }, guests: [] });
    const { queryClient } = trackingClient();
    const { unmount } = await renderHook(() => useSsoDnsStep(PROVIDER), queryClient);
    expect(queryClient.getQueryData(ssoKeys.dnsStep('sso-1'))).toBeDefined();
    await unmount();
    // A query with no observer left is dropped on the next timer turn.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(queryClient.getQueryData(ssoKeys.dnsStep('sso-1'))).toBeUndefined();
});

test('a remove reads the providers, the users and the public config again however it ends', async () => {
    for (const outcome of [ok({ success: true }), refusal(500, 'Internal Server Error')]) {
        answer = outcome;
        const { invalidated } = await run(useRemoveSsoProvider, 'sso-1');
        expect(hasKey(invalidated, ssoKeys.providers())).toBe(true);
        expect(hasKey(invalidated, adminKeys.users())).toBe(true);
        expect(hasKey(invalidated, publicKeys.config)).toBe(true);
    }
});
