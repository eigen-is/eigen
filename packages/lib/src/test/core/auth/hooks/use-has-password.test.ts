// Whether the account has a password of its own, from its logins: a password login is better-auth's `credential`
// account, and a member who signs in only by SSO has none. Until the logins are known the answer is unknown, so a
// page hides nothing while it loads.
import { afterAll, expect, mock, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';

installHappyDom();

let logins: { providerId: string }[] = [];
const realClientModule = { ...(await import('../../../../core/auth/hooks/use-auth-client')) };
mock.module('../../../../core/auth/hooks/use-auth-client', () => ({
    authClient: {
        listAccounts: async () => ({ data: logins, error: null }),
    },
}));

const realAuthContext = { ...(await import('../../../../core/auth/auth-context')) };
mock.module('../../../../core/auth/auth-context', () => ({
    ...realAuthContext,
    useAuth: () => ({ user: { id: 'u1' } }),
}));

afterAll(() => {
    mock.module('../../../../core/auth/hooks/use-auth-client', () => realClientModule);
    mock.module('../../../../core/auth/auth-context', () => realAuthContext);
});

const { useHasPassword } = await import('../../../../core/auth/hooks/use-security');

async function hasPassword(): Promise<(boolean | undefined)[]> {
    const seen: (boolean | undefined)[] = [];
    const { unmount } = await renderHook(() => seen.push(useHasPassword().data), new QueryClient());
    while (seen.at(-1) === undefined) await new Promise((settle) => setTimeout(settle, 1));
    await unmount();
    return seen;
}

test('a password login means a password, and only SSO logins mean none; unknown until they load', async () => {
    logins = [{ providerId: 'credential' }, { providerId: 'acme' }];
    const withPassword = await hasPassword();
    expect([withPassword[0], withPassword.at(-1)]).toEqual([undefined, true]);
    logins = [{ providerId: 'acme' }];
    expect((await hasPassword()).at(-1)).toBe(false);
});
