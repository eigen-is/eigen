import { afterAll, expect, mock, test } from 'bun:test';
import { installHappyDom } from '../../../happy-dom';
import { hasKey, trackingClient } from '../../../transfer-harness';

// react-dom needs a DOM to render into.
installHappyDom();

const realAuthClientModule = await import('../../../../core/auth/hooks/use-auth-client');
const realAuthContextModule = await import('../../../../core/auth/auth-context');
const realApiModule = { ...(await import('../../../../core/api')) };

type ListMembersQuery = {
    organizationId: string;
    limit?: number;
    offset?: number;
    filterField?: string;
    filterValue?: string;
};
const PAGE = 100;
const TOTAL = 103;
const calls: ListMembersQuery[] = [];
const authCalls: [string, unknown][] = [];
// The refusal the next setRole answers with, if any.
let setRoleError: { status: number; message: string } | null = null;
mock.module('../../../../core/auth/hooks/use-auth-client', () => ({
    authClient: {
        admin: {
            createUser: async (body: { email: string }) => {
                authCalls.push(['createUser', body]);
                return { data: { user: { id: 'new-user', email: body.email } }, error: null };
            },
            setRole: async (body: unknown) => {
                authCalls.push(['setRole', body]);
                return setRoleError ? { data: null, error: setRoleError } : { data: {}, error: null };
            },
        },
        organization: {
            updateMemberRole: async (body: unknown) => {
                authCalls.push(['updateMemberRole', body]);
                return { data: {}, error: null };
            },
            listMembers: async ({ query }: { query: ListMembersQuery }) => {
                if (query.filterField === 'userId') {
                    authCalls.push(['listMembers', query]);
                    return {
                        data: { members: [{ id: 'new-member', userId: query.filterValue }], total: 1 },
                        error: null,
                    };
                }
                calls.push(query);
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
// The API's answer to the next password reset, which a test may make a refusal.
let passwordReply: { data: unknown; error: unknown; status: number } = {
    data: { success: true },
    error: null,
    status: 200,
};
// The API's answer to the next SSO mark, which a test may make a refusal.
let markReply: { data: unknown; error: unknown; status: number } = {
    data: { success: true },
    error: null,
    status: 200,
};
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
        }),
        users: {
            'sso-mark': {
                put: async (body: unknown) => {
                    authCalls.push(['sso-mark', body]);
                    return markReply;
                },
            },
        },
    },
}));

afterAll(() => {
    mock.module('../../../../core/auth/hooks/use-auth-client', () => realAuthClientModule);
    mock.module('../../../../core/auth/auth-context', () => realAuthContextModule);
    mock.module('../../../../core/api', () => realApiModule);
});

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { adminKeys } = await import('../../../../core/admin/hooks/keys');
const { useAllowSso, useCreateUser, useMakeAdminWithPassword, useMembers, useResetUserPassword, useUpdateMemberRole } =
    await import('../../../../core/admin/hooks/use-members');

type Result = ReturnType<typeof useMembers>;

function Harness({ onRender }: { onRender: (r: Result) => void }) {
    onRender(useMembers('org1'));
    return null;
}

test('useMembers pages through list-members until every member is loaded', async () => {
    const seen: { latest: Result | null } = { latest: null };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => {
        root.render(
            createElement(
                QueryClientProvider,
                { client: queryClient },
                createElement(Harness, { onRender: (r) => (seen.latest = r) }),
            ),
        );
    });
    for (let i = 0; i < 50 && !seen.latest?.data; i++) await act(() => new Promise((r) => setTimeout(r, 10)));

    expect(seen.latest?.data?.length).toBe(TOTAL);
    expect(seen.latest?.data?.at(-1)).toMatchObject({ id: 'm102', userId: 'u102', email: 'u102@eigen.test' });
    expect(calls.map((c) => [c.limit, c.offset])).toEqual([
        [PAGE, 0],
        [PAGE, PAGE],
    ]);
    await act(() => root.unmount());
});

test('useCreateUser makes an admin an organization admin the way the Role select does', async () => {
    const seen: { latest: ReturnType<typeof useCreateUser> | null } = { latest: null };
    function CreateHarness() {
        seen.latest = useCreateUser('org1');
        return null;
    }
    const queryClient = new QueryClient();
    const root = createRoot(document.createElement('div'));
    await act(async () => {
        root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(CreateHarness)));
    });
    await act(async () => {
        await seen.latest?.mutateAsync({ name: 'Ada', email: 'ada@eigen.test', password: 'pw', role: 'admin' });
    });

    expect(authCalls).toEqual([
        ['createUser', { name: 'Ada', email: 'ada@eigen.test', password: 'pw' }],
        ['listMembers', { organizationId: 'org1', filterField: 'userId', filterValue: 'new-user' }],
        ['updateMemberRole', { memberId: 'new-member', role: 'admin', organizationId: 'org1' }],
        ['setRole', { userId: 'new-user', role: 'admin' }],
    ]);
    await act(() => root.unmount());
});

// Runs one mutation of a hook and records what it invalidated, and its failure if any.
async function mutate<T>(use: () => { mutateAsync: (input: T) => Promise<unknown> }, input: T) {
    authCalls.length = 0;
    const { queryClient, invalidated } = trackingClient();
    const seen: { latest: ReturnType<typeof use> | null } = { latest: null };
    function MutationHarness() {
        seen.latest = use();
        return null;
    }
    const root = createRoot(document.createElement('div'));
    await act(async () => {
        root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MutationHarness)));
    });
    let failure: unknown = null;
    await act(async () => {
        await seen.latest?.mutateAsync(input).catch((error: unknown) => (failure = error));
    });
    await act(() => root.unmount());
    return { invalidated, failure };
}

test('a role save refused after the member role was written fails, and still reads the members and users again', async () => {
    setRoleError = { status: 403, message: 'You are not allowed to change users role' };
    const update = await mutate(() => useUpdateMemberRole('org1'), {
        memberId: 'm1',
        userId: 'u1',
        role: 'admin' as const,
    });
    const updateCalls = authCalls.map(([call]) => call);
    const create = await mutate(() => useCreateUser('org1'), {
        name: 'Ada',
        email: 'ada@eigen.test',
        password: 'pw',
        role: 'admin' as const,
    });
    setRoleError = null;

    expect(updateCalls).toEqual(['updateMemberRole', 'setRole']);
    for (const { failure, invalidated } of [update, create]) {
        expect(failure).toMatchObject({ status: 403, message: 'You are not allowed to change users role' });
        expect(hasKey(invalidated, adminKeys.members('org1'))).toBe(true);
        expect(hasKey(invalidated, adminKeys.users())).toBe(true);
    }
});

test("a demotion takes the user's own admin role away first, so a refusal leaves both roles admin", async () => {
    setRoleError = { status: 403, message: 'You are not allowed to change users role' };
    const { failure } = await mutate(() => useUpdateMemberRole('org1'), {
        memberId: 'm1',
        userId: 'u1',
        role: 'member' as const,
    });
    setRoleError = null;
    expect(failure).toMatchObject({ status: 403 });
    expect(authCalls).toEqual([['setRole', { userId: 'u1', role: 'user' }]]);
});

test('useAllowSso marks exactly the given accounts and refreshes the users list', async () => {
    const { invalidated } = await mutate(useAllowSso, ['u1', 'u2']);
    expect(authCalls).toEqual([['sso-mark', { userIds: ['u1', 'u2'] }]]);
    expect(hasKey(invalidated, adminKeys.users())).toBe(true);
});

test('a refused SSO mark reads the users list again, since one account no longer qualifies', async () => {
    const reason =
        "Only members who are neither an admin nor the owner, on a proven sign-in provider's domain, can use SSO";
    markReply = { data: null, error: { status: 400, value: reason }, status: 400 };
    const { invalidated, failure } = await mutate(useAllowSso, ['u1', 'u2']);
    markReply = { data: { success: true }, error: null, status: 200 };
    expect(failure).toMatchObject({ status: 400, message: reason });
    expect(hasKey(invalidated, adminKeys.users())).toBe(true);
});

test('a password reset reads the users list again however it ends, since it ends an SSO sign-in', async () => {
    const done = await mutate(useResetUserPassword, { userId: 'u1', password: 'correct horse' });
    expect(authCalls).toEqual([['password', { userId: 'u1', password: 'correct horse' }]]);
    passwordReply = { data: null, error: { status: 500, value: 'Internal Server Error' }, status: 500 };
    const failed = await mutate(useResetUserPassword, { userId: 'u1', password: 'correct horse' });
    passwordReply = { data: { success: true }, error: null, status: 200 };
    expect(failed.failure).toMatchObject({ status: 500 });
    for (const { invalidated } of [done, failed]) expect(hasKey(invalidated, adminKeys.users())).toBe(true);
});

test('making an SSO member an admin sets the password first, then both roles', async () => {
    const { invalidated, failure } = await mutate(() => useMakeAdminWithPassword('org1'), {
        memberId: 'm1',
        userId: 'u1',
        password: 'correct horse',
    });
    expect(failure).toBeNull();
    expect(authCalls).toEqual([
        ['password', { userId: 'u1', password: 'correct horse' }],
        ['updateMemberRole', { memberId: 'm1', role: 'admin', organizationId: 'org1' }],
        ['setRole', { userId: 'u1', role: 'admin' }],
    ]);
    expect(hasKey(invalidated, adminKeys.users())).toBe(true);
    expect(hasKey(invalidated, adminKeys.members('org1'))).toBe(true);
});

test('a refused password changes no role', async () => {
    passwordReply = {
        data: null,
        error: { status: 400, value: 'The password needs at least 8 characters.' },
        status: 400,
    };
    const { failure } = await mutate(() => useMakeAdminWithPassword('org1'), {
        memberId: 'm1',
        userId: 'u1',
        password: 'short',
    });
    passwordReply = { data: { success: true }, error: null, status: 200 };
    expect(authCalls.map(([call]) => call)).toEqual(['password']);
    expect(failure).toMatchObject({ status: 400 });
});

test('a role write that fails after the password still refreshes the users list', async () => {
    setRoleError = { status: 403, message: 'You are not allowed to change users role' };
    const { invalidated, failure } = await mutate(() => useMakeAdminWithPassword('org1'), {
        memberId: 'm1',
        userId: 'u1',
        password: 'correct horse',
    });
    setRoleError = null;
    expect(failure).toMatchObject({ status: 403 });
    expect(hasKey(invalidated, adminKeys.users())).toBe(true);
});
