import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { installHappyDom } from '../../../happy-dom';

// react-dom needs a DOM to render into.
installHappyDom();

const realAuthClientModule = await import('../../../../core/auth/hooks/use-auth-client');
const realAuthContextModule = await import('../../../../core/auth/auth-context');
const realPublicModule = { ...(await import('../../../../core/public/hooks/use-public')) };

const roleCalls: unknown[] = [];
// The server's answer to the caller's role read, which a test may make a refusal.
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

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { useIsAdmin, useIsOrgOwner, useOrgRole } = await import('../../../../core/admin/hooks/use-is-admin');

beforeEach(() => {
    roleCalls.length = 0;
    roleReply = { data: { role: 'member' }, error: null };
    me = { id: 'u1', role: 'user' };
});

// Renders both hooks under one client, as a page with the top bar and an owner-only section does, and lets the
// role read settle. The client retries a failed read once, as the apps' does, only without the wait.
async function rolesOfMe(): Promise<{ admin: boolean; owner: boolean; failed: boolean }> {
    const seen = { admin: false, owner: false, failed: false };
    function Harness() {
        seen.admin = useIsAdmin();
        seen.owner = useIsOrgOwner();
        seen.failed = useOrgRole().isError;
        return null;
    }
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, retryDelay: 0 } } });
    const root = createRoot(document.createElement('div'));
    await act(async () => {
        root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(Harness)));
    });
    for (let i = 0; i < 20; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
    await act(() => root.unmount());
    return seen;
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

test('a refused read, as for an account outside the organization, is no admin and is not asked again', async () => {
    roleReply = { data: null, error: { status: 403, message: 'You are not a member of this organization' } };
    expect(await rolesOfMe()).toEqual({ admin: false, owner: false, failed: true });
    expect(roleCalls).toHaveLength(1);
});
