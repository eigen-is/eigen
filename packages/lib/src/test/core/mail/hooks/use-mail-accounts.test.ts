// The accounts the Mail app offers: the user's own when they have a mailbox here, then each team with one, in the
// order the teams come in. The unread counts beside them come from each account's mailboxes, and the accounts that
// are not on screen are asked only once the one on screen has loaded.
import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test';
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

const { act } = await import('react');
const { homeKeys } = await import('../../../../core/home/hooks/keys');
const { publicKeys } = await import('../../../../core/public/hooks/keys');
const { emailKeys, useInboxUnread, useMailAccounts } = await import('../../../../core/mail');

const JAN = { id: 'u1', name: 'Jan', email: 'jan@example.org' };
const OWN = { ownerId: 'u1', name: 'Jan', address: 'jan@example.org' };
// An id is 32 characters.
const SALES_ID = '5a1e'.repeat(8);
const HELP_ID = '8e1f'.repeat(8);
const SALES = { ownerId: `team_${SALES_ID}`, name: 'Sales', address: 'sales@example.org' };
const TEAMS = [
    { id: SALES_ID, name: 'Sales', mailAddress: 'sales@example.org' },
    { id: 'b0a4'.repeat(8), name: 'Board', mailAddress: null },
    { id: HELP_ID, name: 'Help', mailAddress: 'help@example.org' },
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
        expect(accounts[2]).toEqual({ ownerId: `team_${HELP_ID}`, name: 'Help', address: 'help@example.org' });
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
        globalThis.fetch = Object.assign(
            async () => (failing ? new Response('Boom', { status: 500 }) : Response.json(TEAMS)),
            { preconnect: () => {} },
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

describe('useInboxUnread', () => {
    const asked: string[] = [];
    const waiting = new Map<string, () => void>();
    const answer = async (path: string) => {
        await act(async () => {
            waiting.get(path)?.();
            for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
        });
    };

    beforeEach(() => {
        asked.length = 0;
        waiting.clear();
        globalThis.fetch = Object.assign(
            (input: string | URL | Request) => {
                const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
                asked.push(path);
                const unread = path.includes(SALES.ownerId) ? 3 : 1;
                return new Promise<Response>((resolve) =>
                    waiting.set(path, () =>
                        resolve(
                            Response.json([
                                { path: 'Drafts', unread: 9 },
                                { path: 'INBOX', unread },
                            ]),
                        ),
                    ),
                );
            },
            { preconnect: () => {} },
        );
    });

    test('asks for the other accounts once the mailbox on screen has loaded', async () => {
        const queryClient = client();
        // The message list of the mailbox on screen, still on its way.
        let listed = () => {};
        const list = queryClient.fetchQuery({
            queryKey: emailKeys.list(OWN.ownerId, 'inbox'),
            queryFn: () => new Promise<null>((resolve) => (listed = () => resolve(null))),
        });
        const seen: (readonly (number | undefined)[])[] = [];
        const { unmount } = await renderHook(() => seen.push(useInboxUnread([OWN, SALES])), queryClient);
        expect(asked).toEqual(['/mail/u1/mailboxes']);

        await answer('/mail/u1/mailboxes');
        expect(asked).toEqual(['/mail/u1/mailboxes']);

        await act(async () => {
            listed();
            await list;
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(asked).toEqual(['/mail/u1/mailboxes', `/mail/${SALES.ownerId}/mailboxes`]);

        await answer(`/mail/${SALES.ownerId}/mailboxes`);
        expect(seen.at(-1)).toEqual([1, 3]);
        await unmount();
    });
});
