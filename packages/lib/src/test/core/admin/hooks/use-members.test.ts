import { afterAll, expect, mock, test } from 'bun:test';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';
import { hasKey, trackingClient } from '../../../transfer-harness';
import { waitUntil } from '../../../wait-until';

// react-dom needs a DOM to render into.
installHappyDom();

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuthClientModule = { ...(await import('../../../../core/auth/hooks/use-auth-client')) };
const realAuthContextModule = { ...(await import('../../../../core/auth/auth-context')) };
const realApiModule = { ...(await import('../../../../core/api')) };
const realPublicModule = { ...(await import('../../../../core/public/hooks/use-public')) };
const realSonner = { ...(await import('sonner')) };

type ListMembersQuery = { organizationId: string; limit?: number; offset?: number };
const PAGE = 100;
const TOTAL = 103;
const calls: ListMembersQuery[] = [];
const authCalls: [string, unknown][] = [];
// better-auth's answer to a member list read, which a test may make a refusal.
let listRefusal: { status: number; message: string } | null = null;
mock.module('../../../../core/auth/hooks/use-auth-client', () => ({
    authClient: {
        organization: {
            listMembers: async ({ query }: { query: ListMembersQuery }) => {
                calls.push(query);
                if (listRefusal) return { data: null, error: listRefusal };
                // better-auth serves 100 rows when no limit is given
                const offset = query.offset ?? 0;
                const limit = query.limit ?? PAGE;
                const members = Array.from({ length: TOTAL }, (_, i) => ({
                    id: `m${i}`,
                    userId: `u${i}`,
                    role: i === 0 ? 'owner' : 'member',
                    createdAt: '2026-09-08T00:00:00.000Z',
                    user: { email: `u${i}@eigen.test`, name: `User ${i}` },
                })).slice(offset, offset + limit);
                return { data: { members, total: TOTAL }, error: null };
            },
        },
    },
}));
mock.module('../../../../core/auth/auth-context', () => ({
    useAuth: () => ({ user: { id: 'u0', role: 'member' } }),
}));
mock.module('../../../../core/public/hooks/use-public', () => ({
    ...realPublicModule,
    usePublicConfig: () => ({ data: { orgId: 'org1' } }),
}));
type Reply = { data: unknown; error: unknown; status: number };
const OK: Reply = { data: { success: true }, error: null, status: 200 };
// The API's answers to the next write of each kind, which a test may make a refusal.
let passwordReply = OK;
let twoFactorReply = OK;
let signInsReply = OK;
let activeReply = OK;
let markReply = OK;
let roleReply = OK;
let createReply: Reply = { data: { id: 'new-user' }, error: null, status: 200 };
mock.module('../../../../core/api', () => ({
    ...realApiModule,
    settingsApi: {
        user: ({ userId }: { userId: string }) => ({
            password: {
                put: async (body: { password: string }) => {
                    authCalls.push(['password', { userId, ...body }]);
                    return passwordReply;
                },
            },
            role: {
                put: async (body: unknown) => {
                    authCalls.push(['role', { userId, body }]);
                    return roleReply;
                },
            },
            'two-factor': {
                delete: async () => {
                    authCalls.push(['two-factor', { userId }]);
                    return twoFactorReply;
                },
            },
            'sign-ins': {
                delete: async () => {
                    authCalls.push(['sign-ins', { userId }]);
                    return signInsReply;
                },
            },
            active: {
                put: async (body: unknown) => {
                    authCalls.push(['active', { userId, body }]);
                    return activeReply;
                },
            },
        }),
        users: {
            post: async (body: unknown) => {
                authCalls.push(['create', body]);
                return createReply;
            },
            'sso-mark': {
                put: async (body: unknown) => {
                    authCalls.push(['sso-mark', body]);
                    return markReply;
                },
            },
        },
    },
}));

const toasts: string[] = [];
mock.module('sonner', () => ({
    ...realSonner,
    toast: { ...realSonner.toast, success: (message: string) => toasts.push(message) },
}));

afterAll(() => {
    mock.module('sonner', () => realSonner);
    mock.module('../../../../core/auth/hooks/use-auth-client', () => realAuthClientModule);
    mock.module('../../../../core/auth/auth-context', () => realAuthContextModule);
    mock.module('../../../../core/api', () => realApiModule);
    mock.module('../../../../core/public/hooks/use-public', () => realPublicModule);
});

const { act } = await import('react');
const { QueryClient, useQuery } = await import('@tanstack/react-query');
const { adminKeys } = await import('../../../../core/admin/hooks/keys');
const { teamKeys } = await import('../../../../core/team/hooks/keys');
const { wasToasted } = await import('../../../../core/api-error');
const {
    useAllowSso,
    useCreateUser,
    useMembers,
    useRemoveTwoFactor,
    useResetUserPassword,
    useSetMemberRole,
    useSetUserActive,
    useSignOutEverywhere,
} = await import('../../../../core/admin/hooks/use-members');

// Renders useMembers and waits until its read has settled.
async function readMembers(): Promise<ReturnType<typeof useMembers> | null> {
    const seen: { latest: ReturnType<typeof useMembers> | null } = { latest: null };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = await renderHook(() => {
        seen.latest = useMembers();
    }, queryClient);
    await waitUntil(() => seen.latest?.isPending === false, 'the member list to settle');
    await unmount();
    return seen.latest;
}

test('useMembers pages through list-members until every member is loaded', async () => {
    calls.length = 0;
    const members = await readMembers();
    expect(members?.data?.length).toBe(TOTAL);
    expect(members?.data?.at(-1)).toMatchObject({ id: 'm102', userId: 'u102', email: 'u102@eigen.test' });
    expect(calls.map((c) => [c.limit, c.offset])).toEqual([
        [PAGE, 0],
        [PAGE, PAGE],
    ]);
});

test('a refused member list read fails, rather than showing no members', async () => {
    listRefusal = { status: 403, message: 'You are not a member of this organization' };
    const members = await readMembers();
    listRefusal = null;
    expect(members?.isError).toBe(true);
    expect(members?.error).toMatchObject({ status: 403 });
});

// Runs one mutation of a hook and records what it invalidated, and its failure if any.
async function mutate<T>(use: () => { mutateAsync: (input: T) => Promise<unknown> }, input: T) {
    authCalls.length = 0;
    const { queryClient, invalidated } = trackingClient();
    const { latest, unmount } = await renderHook(use, queryClient);
    let failure: unknown = null;
    await act(async () => {
        await latest.mutateAsync(input).catch((error: unknown) => (failure = error));
    });
    await unmount();
    return { invalidated, failure };
}

const refusal = (status: number, value: string): Reply => ({ data: null, error: { status, value }, status });

test('useCreateUser creates the account with its role in one request, and reads the members and users again', async () => {
    const input = { name: 'Ada', email: 'ada@eigen.test', password: 'correct horse', role: 'admin' as const };
    calls.length = 0;
    const done = await mutate(useCreateUser, input);
    expect(authCalls).toEqual([['create', input]]);
    expect(calls).toEqual([]);
    createReply = refusal(400, 'Password must be at least 8 characters');
    const failed = await mutate(useCreateUser, input);
    createReply = { data: { id: 'new-user' }, error: null, status: 200 };
    expect(failed.failure).toMatchObject({ status: 400, message: 'Password must be at least 8 characters' });
    expect(wasToasted(failed.failure)).toBe(true);
    for (const { invalidated } of [done, failed]) {
        expect(hasKey(invalidated, adminKeys.members('org1'))).toBe(true);
        expect(hasKey(invalidated, adminKeys.users())).toBe(true);
    }
});

test('a taken address is no toast, since the dialog shows it under its field', async () => {
    createReply = refusal(409, 'An account with this address already exists');
    const { failure } = await mutate(useCreateUser, {
        name: 'Ada',
        email: 'ada@eigen.test',
        password: 'correct horse',
        role: 'member' as const,
    });
    createReply = { data: { id: 'new-user' }, error: null, status: 200 };
    expect(failure).toMatchObject({ status: 409, message: 'An account with this address already exists' });
    expect(wasToasted(failure)).toBe(false);
});

test('useSetMemberRole sends one role write, with the password when one is given', async () => {
    await mutate(() => useSetMemberRole(), { userId: 'u1', role: 'member' as const });
    expect(authCalls).toEqual([['role', { userId: 'u1', body: { role: 'member' } }]]);
    await mutate(() => useSetMemberRole(), { userId: 'u1', role: 'admin' as const, password: 'correct horse' });
    expect(authCalls).toEqual([['role', { userId: 'u1', body: { role: 'admin', password: 'correct horse' } }]]);
});

test('a role write reads the members and users again however it ends, since a failure may follow the password', async () => {
    const done = await mutate(() => useSetMemberRole(), { userId: 'u1', role: 'admin' as const });
    roleReply = refusal(409, 'This person is no longer a member of the organization');
    const failed = await mutate(() => useSetMemberRole(), { userId: 'u1', role: 'admin' as const });
    roleReply = OK;
    expect(done.failure).toBeNull();
    expect(failed.failure).toMatchObject({ status: 409 });
    for (const { invalidated } of [done, failed]) {
        expect(hasKey(invalidated, adminKeys.members('org1'))).toBe(true);
        expect(hasKey(invalidated, adminKeys.users())).toBe(true);
    }
});

test("a role write refreshes the caller's own role, as when an admin changes their own", async () => {
    const { queryClient } = trackingClient();
    const myRole = adminKeys.memberRole('org1', 'u0');
    queryClient.setQueryData(myRole, 'admin');
    const { latest, unmount } = await renderHook(() => useSetMemberRole(), queryClient);
    await act(async () => {
        await latest.mutateAsync({ userId: 'u0', role: 'member' });
    });
    await unmount();
    expect(queryClient.getQueryState(myRole)?.isInvalidated).toBe(true);
});

test('useAllowSso marks exactly the given accounts and refreshes the users list', async () => {
    const { invalidated } = await mutate(useAllowSso, ['u1', 'u2']);
    expect(authCalls).toEqual([['sso-mark', { userIds: ['u1', 'u2'] }]]);
    expect(hasKey(invalidated, adminKeys.users())).toBe(true);
});

test('a refused SSO mark reads the users list again, since one account no longer qualifies', async () => {
    const reason =
        "Only members who are neither an admin nor the owner, on a proven sign-in provider's domain, can use SSO";
    markReply = refusal(400, reason);
    const { invalidated, failure } = await mutate(useAllowSso, ['u1', 'u2']);
    markReply = OK;
    expect(failure).toMatchObject({ status: 400, message: reason });
    expect(hasKey(invalidated, adminKeys.users())).toBe(true);
});

test('a password reset reads the users list again however it ends, since it ends an SSO sign-in', async () => {
    const done = await mutate(useResetUserPassword, { userId: 'u1', password: 'correct horse' });
    expect(authCalls).toEqual([['password', { userId: 'u1', password: 'correct horse' }]]);
    passwordReply = refusal(500, 'Internal Server Error');
    const failed = await mutate(useResetUserPassword, { userId: 'u1', password: 'correct horse' });
    passwordReply = OK;
    expect(failed.failure).toMatchObject({ status: 500 });
    for (const { invalidated } of [done, failed]) expect(hasKey(invalidated, adminKeys.users())).toBe(true);
});

test("Remove 2FA removes exactly this user's and reads the users list again however it ends", async () => {
    const done = await mutate(useRemoveTwoFactor, 'u1');
    expect(authCalls).toEqual([['two-factor', { userId: 'u1' }]]);
    twoFactorReply = refusal(
        400,
        "The owner's 2FA comes off only in Space with the owner's password, or on the server with ./eigen reset-2fa",
    );
    const failed = await mutate(useRemoveTwoFactor, 'u1');
    twoFactorReply = OK;
    expect(failed.failure).toMatchObject({ status: 400 });
    expect(wasToasted(failed.failure)).toBe(true);
    for (const { invalidated } of [done, failed]) expect(hasKey(invalidated, adminKeys.users())).toBe(true);
});

test('Sign out everywhere signs out exactly this user, says so, and reads the users list again however it ends', async () => {
    toasts.length = 0;
    const done = await mutate(useSignOutEverywhere, 'u1');
    expect(authCalls).toEqual([['sign-ins', { userId: 'u1' }]]);
    expect(toasts).toEqual(['Signed out everywhere']);
    signInsReply = refusal(400, 'Only the owner signs out their own devices, in Space');
    const failed = await mutate(useSignOutEverywhere, 'u1');
    signInsReply = OK;
    expect(failed.failure).toMatchObject({ status: 400 });
    expect(wasToasted(failed.failure)).toBe(true);
    for (const { invalidated } of [done, failed]) expect(hasKey(invalidated, adminKeys.users())).toBe(true);
});

test('Deactivate and Reactivate each send one write, toast nothing, and read the users list again however they end', async () => {
    toasts.length = 0;
    const deactivated = await mutate(useSetUserActive, { userId: 'u1', active: false });
    expect(authCalls).toEqual([['active', { userId: 'u1', body: { active: false } }]]);
    const reactivated = await mutate(useSetUserActive, { userId: 'u1', active: true });
    expect(authCalls).toEqual([['active', { userId: 'u1', body: { active: true } }]]);
    expect(toasts).toEqual([]);
    activeReply = refusal(400, "The owner's account can't be deactivated");
    const failed = await mutate(useSetUserActive, { userId: 'u1', active: false });
    activeReply = OK;
    expect(failed.failure).toMatchObject({ status: 400 });
    expect(wasToasted(failed.failure)).toBe(true);
    for (const { invalidated } of [deactivated, reactivated, failed]) {
        expect(hasKey(invalidated, adminKeys.usersList())).toBe(true);
        expect(hasKey(invalidated, adminKeys.guests())).toBe(true);
    }
});

// The question closes as the write settles and gives the focus to the button the new row draws, such as Edit.
test('Deactivate settles once the shown list has been read again, and leaves the stored sizes alone', async () => {
    const queryClient = new QueryClient();
    let answer = (_rows: unknown[]) => {};
    let sizings = 0;
    const { latest, unmount } = await renderHook(() => {
        useQuery({
            queryKey: adminKeys.usersList(),
            queryFn: () => new Promise<unknown[]>((resolve) => (answer = resolve)),
            initialData: [],
            staleTime: Number.POSITIVE_INFINITY,
        });
        useQuery({
            queryKey: adminKeys.usersUsage(),
            queryFn: () => ++sizings,
            initialData: 0,
            staleTime: Number.POSITIVE_INFINITY,
        });
        return useSetUserActive();
    }, queryClient);
    let settled = false;
    const write = latest.mutateAsync({ userId: 'u1', active: false }).then(() => (settled = true));
    await waitUntil(() => queryClient.isFetching() > 0, 'the list to be read again');
    await act(async () => {});
    expect(settled).toBe(false);
    await act(async () => {
        answer([]);
        await write;
    });
    await unmount();
    expect(sizings).toBe(0);
});

// The settings say whether any active member has a mailbox here, and a person may be in any team.
test("Deactivate and Reactivate read every team's settings again", async () => {
    for (const active of [false, true]) {
        const { queryClient } = trackingClient();
        for (const teamId of ['t1', 't2']) queryClient.setQueryData(teamKeys.settings(teamId), {});
        const { latest, unmount } = await renderHook(() => useSetUserActive(), queryClient);
        await act(async () => {
            await latest.mutateAsync({ userId: 'u1', active });
        });
        await unmount();
        for (const teamId of ['t1', 't2']) {
            expect(queryClient.getQueryState(teamKeys.settings(teamId))?.isInvalidated).toBe(true);
        }
    }
});
