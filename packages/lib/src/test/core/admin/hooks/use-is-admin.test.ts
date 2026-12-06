import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';
import { waitUntil } from '../../../wait-until';

// react-dom needs a DOM to render into.
installHappyDom();

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuthClientModule = { ...(await import('../../../../core/auth/hooks/use-auth-client')) };
const realAuthContextModule = { ...(await import('../../../../core/auth/auth-context')) };
const realPublicModule = { ...(await import('../../../../core/public/hooks/use-public')) };

const roleCalls: unknown[] = [];
// The server's answer to the caller's role read, which a test may make a failure.
let roleReply: { data: { role: string } | null; error: { status: number; message: string } | null } = {
    data: { role: 'member' },
    error: null,
};
let me: { id: string; role: string } = { id: 'u1', role: 'user' };
mock.module('../../../../core/auth/hooks/use-auth-client', () => ({
    authClient: {
        organization: {
            getActiveMemberRole: async (options: unknown) => {
                roleCalls.push(options);
                return roleReply;
            },
        },
    },
}));
mock.module('../../../../core/auth/auth-context', () => ({ useAuth: () => ({ user: me }) }));
mock.module('../../../../core/public/hooks/use-public', () => ({
    ...realPublicModule,
    usePublicConfig: () => ({ data: { orgId: 'org1' } }),
}));
afterAll(() => {
    mock.module('../../../../core/auth/hooks/use-auth-client', () => realAuthClientModule);
    mock.module('../../../../core/auth/auth-context', () => realAuthContextModule);
    mock.module('../../../../core/public/hooks/use-public', () => realPublicModule);
});

const { QueryClient } = await import('@tanstack/react-query');
const { useIsAdmin, useIsOrgOwner, useOrgRole } = await import('../../../../core/admin/hooks/use-is-admin');

beforeEach(() => {
    roleCalls.length = 0;
    roleReply = { data: { role: 'member' }, error: null };
    me = { id: 'u1', role: 'user' };
});

// Renders both hooks under one client, as a page with the top bar and an owner-only section does, and lets the
// role read settle. The client retries a failed read once, as the apps' does, only without the wait.
async function rolesOfMe(): Promise<{ admin: boolean; owner: boolean; failed: boolean }> {
    const seen = { admin: false, owner: false, failed: false, fetching: true };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, retryDelay: 0 } } });
    const { unmount } = await renderHook(() => {
        const role = useOrgRole();
        seen.admin = useIsAdmin();
        seen.owner = useIsOrgOwner();
        seen.failed = role.isError;
        seen.fetching = role.isFetching;
    }, queryClient);
    await waitUntil(() => !seen.fetching, 'the role read to settle');
    await unmount();
    return { admin: seen.admin, owner: seen.owner, failed: seen.failed };
}

test("useIsAdmin and useIsOrgOwner read the caller's org role with one request", async () => {
    roleReply = { data: { role: 'owner' }, error: null };
    expect(await rolesOfMe()).toMatchObject({ admin: true, owner: true });
    expect(roleCalls).toEqual([{ query: { organizationId: 'org1' } }]);
    roleReply = { data: { role: 'admin' }, error: null };
    expect(await rolesOfMe()).toMatchObject({ admin: true, owner: false });
});

test('a member, or a role list, is neither admin nor owner', async () => {
    expect(await rolesOfMe()).toEqual({ admin: false, owner: false, failed: false });
    expect(roleCalls).toHaveLength(1);
    roleCalls.length = 0;
    roleReply = { data: { role: 'admin,member' }, error: null };
    expect(await rolesOfMe()).toEqual({ admin: false, owner: false, failed: false });
    expect(roleCalls).toHaveLength(1);
});

test("the session's own role makes no admin", async () => {
    me = { id: 'u1', role: 'admin' };
    expect(await rolesOfMe()).toMatchObject({ admin: false, owner: false });
});

test('a guest asks nothing and is no admin', async () => {
    me = { id: 'u1', role: 'guest' };
    expect(await rolesOfMe()).toMatchObject({ admin: false, owner: false });
    expect(roleCalls).toEqual([]);
});

test('a failed read is no admin', async () => {
    roleReply = { data: null, error: { status: 500, message: 'Internal Server Error' } };
    expect(await rolesOfMe()).toEqual({ admin: false, owner: false, failed: true });
});
