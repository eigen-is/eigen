// The single sign-on page's hooks send what the page gives them and refresh what each write changed. A taken domain's
// 409 on add is left to the form, which shows it under Domain. A check's 409 reads the provider and its DNS step again
// and toasts the server's reason; its success also refreshes the users list, since guests went and SSO states changed.
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { renderHook } from '../../../render-hook';
import { hasKey, installTransferHarness, toasts, trackingClient } from '../../../transfer-harness';

installTransferHarness();

const PROVIDER = {
    providerId: 'sso-1',
    issuer: 'https://login.acme.com/',
    domain: 'acme.com',
    redirectUrl: 'https://eigen.test/api/auth/sso/callback/sso-1',
    domainVerified: false,
};
const ok = (data: unknown) => ({ data, error: null, status: 200 });
const refusal = (status: number, value: string) => ({ data: null, error: { status, value }, status });

// Each request the hooks send, and what the next one answers.
const sent: [string, unknown][] = [];
let answer: { data: unknown; error: unknown; status: number } = ok(PROVIDER);
const reply = (request: string, body?: unknown) => {
    sent.push([request, body]);
    return answer;
};
const realApiModule = await import('../../../../core/api');
const providers = Object.assign(
    ({ providerId }: { providerId: string }) => ({
        delete: async () => reply(`delete ${providerId}`),
        'client-secret': { put: async (body: unknown) => reply(`secret ${providerId}`, body) },
        'dns-record': Object.assign(
            { get: async () => reply(`step ${providerId}`) },
            { check: { post: async (body: unknown) => reply(`check ${providerId}`, body) } },
        ),
    }),
    { get: async () => reply('list'), post: async (body: unknown) => reply('add', body) },
);
mock.module('../../../../core/api', () => ({ ...realApiModule, settingsApi: { sso: { providers } } }));
afterAll(() => {
    mock.module('../../../../core/api', () => realApiModule);
});

const { act } = await import('react');
const { adminKeys } = await import('../../../../core/admin/hooks/keys');
const { wasToasted } = await import('../../../../core/api-error');
const { ssoKeys } = await import('../../../../core/settings/hooks/keys');
const { useAddSsoProvider, useChangeSsoClientSecret, useCheckSsoDnsRecord, useRemoveSsoProvider } = await import(
    '../../../../core/settings/hooks/use-sso-providers'
);

beforeEach(() => {
    sent.length = 0;
    toasts.length = 0;
    answer = ok(PROVIDER);
});

async function run<T>(use: () => { mutateAsync: (input: T) => Promise<unknown> }, input: T) {
    const { queryClient, invalidated } = trackingClient();
    const { latest, unmount } = await renderHook(use, queryClient);
    let failure: unknown = null;
    await act(async () => {
        await latest.mutateAsync(input).catch((error: unknown) => (failure = error));
    });
    await unmount();
    return { invalidated, failure };
}

const INPUT = { domain: 'acme.com', issuer: 'https://login.acme.com', clientId: 'eigen', clientSecret: 's3cret' };

test('Add sends what the owner typed and refreshes the providers', async () => {
    const { invalidated, failure } = await run(useAddSsoProvider, INPUT);
    expect(failure).toBeNull();
    expect(sent).toEqual([['add', INPUT]]);
    expect(hasKey(invalidated, ssoKeys.all)).toBe(true);
});

test("a taken domain's 409 is left to the form, and any other refusal is toasted", async () => {
    answer = refusal(409, 'This domain already has a sign-in provider');
    const taken = await run(useAddSsoProvider, INPUT);
    expect(taken.failure).toMatchObject({ status: 409, message: 'This domain already has a sign-in provider' });
    expect(toasts).toEqual([]);

    answer = refusal(400, 'Enter one domain, such as acme.com');
    const wrong = await run(useAddSsoProvider, INPUT);
    expect(toasts).toEqual(['error: Enter one domain, such as acme.com']);
    expect(wasToasted(wrong.failure)).toBe(true);
});

test('the check sends exactly the guests it is given, and its success refreshes the providers and the users', async () => {
    const { invalidated } = await run(() => useCheckSsoDnsRecord('sso-1'), ['g1', 'g2']);
    expect(sent).toEqual([['check sso-1', { guestIds: ['g1', 'g2'] }]]);
    expect(hasKey(invalidated, ssoKeys.all)).toBe(true);
    expect(hasKey(invalidated, adminKeys.users())).toBe(true);
});

test("a check's 409 reads the provider and its step again and toasts the server's reason", async () => {
    answer = refusal(409, 'New guests signed in on this domain. Review the list again.');
    const { invalidated, failure } = await run(() => useCheckSsoDnsRecord('sso-1'), []);
    expect(hasKey(invalidated, ssoKeys.all)).toBe(true);
    expect(hasKey(invalidated, adminKeys.users())).toBe(false);
    expect(toasts).toEqual(['error: New guests signed in on this domain. Review the list again.']);
    expect(wasToasted(failure)).toBe(true);
});

test('any other failed check reads nothing again', async () => {
    answer = refusal(403, 'Only the owner can do this');
    const { invalidated } = await run(() => useCheckSsoDnsRecord('sso-1'), []);
    expect(invalidated).toEqual([]);
    expect(toasts).toEqual(['error: Only the owner can do this']);
});

test('a new client secret is sent for its provider and the toast says it saved', async () => {
    await run(() => useChangeSsoClientSecret('sso-1'), 'n3w');
    expect(sent).toEqual([['secret sso-1', { clientSecret: 'n3w' }]]);
    expect(toasts).toEqual(['success: Client secret saved']);
});

test('a remove refreshes the providers and the users, whose marks it cleared', async () => {
    answer = ok({ success: true });
    const { invalidated } = await run(useRemoveSsoProvider, 'sso-1');
    expect(sent).toEqual([['delete sso-1', undefined]]);
    expect(hasKey(invalidated, ssoKeys.all)).toBe(true);
    expect(hasKey(invalidated, adminKeys.users())).toBe(true);
});
