// The accounts the Mail app offers: the user's own when they have a mailbox here, then each team with one, in the
// order the teams come in.
import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';
import { waitUntil } from '../../../wait-until';

installHappyDom();

const session: { user: { id: string; name: string; email: string; role?: string } | null } = { user: null };
const realAuthContextModule = { ...(await import('../../../../core/auth/auth-context')) };
mock.module('../../../../core/auth/auth-context', () => ({ ...realAuthContextModule, useAuth: () => session }));
afterAll(() => {
    mock.module('../../../../core/auth/auth-context', () => realAuthContextModule);
});

const { homeKeys } = await import('../../../../core/home/hooks/keys');
const { publicKeys } = await import('../../../../core/public/hooks/keys');
const { useMailAccounts } = await import('../../../../core/mail');

const JAN = { id: 'u1', name: 'Jan', email: 'jan@example.org' };
const OWN = { ownerId: 'u1', name: 'Jan', address: 'jan@example.org', aliases: [] };
// An id is 32 characters.
const SALES_ID = '5a1e'.repeat(8);
const HELP_ID = '8e1f'.repeat(8);
const TEAMS = [
    { id: SALES_ID, name: 'Sales', mailAddress: 'sales@example.org', mailAliases: [] },
    { id: 'b0a4'.repeat(8), name: 'Board', mailAddress: null, mailAliases: [] },
    {
        id: HELP_ID,
        name: 'Help',
        mailAddress: 'help@example.org',
        mailAliases: ['contact@example.org', 'press@example.org'],
    },
];

function client({ mailEnabled = true, teams }: { mailEnabled?: boolean; teams?: object[] } = {}): QueryClient {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(publicKeys.config, { mailEnabled, mailDomain: 'example.org' });
    if (teams) queryClient.setQueryData(homeKeys.myTeams(JAN.id), teams);
    return queryClient;
}

async function read(queryClient: QueryClient) {
    const { latest, unmount } = await renderHook(() => useMailAccounts(), queryClient);
    await unmount();
    return latest;
}

beforeEach(() => {
    session.user = JAN;
});

describe('useMailAccounts', () => {
    test('lists the own account, then each team with a mailbox in the order they come', async () => {
        const { accounts, isPending } = await read(client({ teams: TEAMS }));
        expect(isPending).toBe(false);
        expect(accounts.map((account) => account.name)).toEqual(['Jan', 'Sales', 'Help']);
        expect(accounts[0]).toEqual(OWN);
        expect(accounts[2]).toEqual({
            ownerId: `team_${HELP_ID}`,
            name: 'Help',
            address: 'help@example.org',
            aliases: ['contact@example.org', 'press@example.org'],
        });
    });

    test('leaves the own account out when its address is elsewhere', async () => {
        session.user = { ...JAN, email: 'jan@acme.com' };
        const { accounts } = await read(client({ teams: TEAMS }));
        expect(accounts.map((account) => account.name)).toEqual(['Sales', 'Help']);
    });

    test('has the own account at once, and says the teams are still loading', async () => {
        const { accounts, isPending } = await read(client());
        expect(accounts).toEqual([OWN]);
        expect(isPending).toBe(true);
    });

    test('names no account before the config says who has one', async () => {
        const { accounts, isPending } = await read(new QueryClient());
        expect(accounts).toEqual([]);
        expect(isPending).toBe(true);
    });

    test('keeps the own account when the teams fail to load, and says so until a retry brings them', async () => {
        let failing = true;
        const server = spyOn(globalThis, 'fetch').mockImplementation(
            Object.assign(async () => (failing ? new Response('Boom', { status: 500 }) : Response.json(TEAMS)), {
                preconnect: fetch.preconnect,
            }),
        );
        const seen: ReturnType<typeof useMailAccounts>[] = [];
        const { unmount } = await renderHook(() => seen.push(useMailAccounts()), client());
        await waitUntil(() => seen.at(-1)?.isPending === false, 'the teams to fail');
        expect(seen.at(-1)?.accounts).toEqual([OWN]);
        expect(seen.at(-1)?.error).toBeInstanceOf(Error);

        failing = false;
        seen.at(-1)?.refetch();
        await waitUntil(() => seen.at(-1)?.accounts.length === 3, 'the teams to load');
        expect(seen.at(-1)?.error).toBeNull();
        await unmount();
        server.mockRestore();
    });

    test('has none on a server without mail, and waits for nothing', async () => {
        expect(await read(client({ mailEnabled: false, teams: TEAMS }))).toMatchObject({
            accounts: [],
            isPending: false,
            error: null,
        });
        expect(await read(client({ mailEnabled: false }))).toMatchObject({
            accounts: [],
            isPending: false,
            error: null,
        });
    });

    test('has none for a guest or with nobody signed in', async () => {
        session.user = { ...JAN, email: 'guest@acme.com', role: 'guest' };
        expect(await read(client())).toMatchObject({ accounts: [], isPending: false, error: null });
        session.user = null;
        expect(await read(client())).toMatchObject({ accounts: [], isPending: false, error: null });
    });
});
