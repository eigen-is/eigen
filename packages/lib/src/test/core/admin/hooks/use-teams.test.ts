import { afterAll, expect, mock, test } from 'bun:test';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';
import { hasKey, trackingClient } from '../../../transfer-harness';
import { waitUntil } from '../../../wait-until';

// react-dom needs a DOM to render the hook into.
installHappyDom();

const realAuthClientModule = await import('../../../../core/auth/hooks/use-auth-client');
const { authClient } = realAuthClientModule;

// better-auth refuses the second user, as it does a user who is no longer in the organization.
const added: string[] = [];
mock.module('../../../../core/auth/hooks/use-auth-client', () => ({
    ...realAuthClientModule,
    authClient: {
        ...authClient,
        organization: {
            ...authClient.organization,
            addTeamMember: async ({ teamId, userId }: { teamId: string; userId: string }) => {
                if (userId === 'u2') return { data: null, error: { status: 400, message: 'User is not a member' } };
                added.push(`${teamId}:${userId}`);
                return { data: { id: `tm-${userId}` }, error: null };
            },
            listTeams: async () => ({ data: null, error: { status: 500, message: 'Server busy' } }),
            removeTeamMember: async () => ({ data: {}, error: null }),
            // The server's hook refuses the organization's default team.
            removeTeam: async () => ({
                data: null,
                error: { status: 403, message: "The organization's default team can't be deleted" },
            }),
        },
    },
}));

const realIsGuestModule = { ...(await import('../../../../core/auth/hooks/use-is-guest')) };
mock.module('../../../../core/auth/hooks/use-is-guest', () => ({ useIsGuest: () => false }));

afterAll(() => {
    mock.module('../../../../core/auth/hooks/use-is-guest', () => realIsGuestModule);
    mock.module('../../../../core/auth/hooks/use-auth-client', () => realAuthClientModule);
});

const { QueryClient } = await import('@tanstack/react-query');
const { act } = await import('react');
const { getErrorMessage, isRefusal, wasToasted } = await import('../../../../core/api-error');
const { adminKeys } = await import('../../../../core/admin/hooks/keys');
const { teamKeys } = await import('../../../../core/team/hooks/keys');
const { useAddTeamMembers, useRemoveTeam, useRemoveTeamMember, useTeams } = await import(
    '../../../../core/admin/hooks/use-teams'
);

test('adding a selection to a team adds every user it can, reports the one it could not, and refetches once', async () => {
    added.length = 0;
    const { queryClient, invalidated } = trackingClient();
    const { latest, unmount } = await renderHook(() => useAddTeamMembers(), queryClient);

    let failure: unknown = null;
    await act(async () => {
        await latest.mutateAsync({ teamId: 't1', userIds: ['u1', 'u2', 'u3'] }).catch((error) => {
            failure = error;
        });
    });

    expect(added).toEqual(['t1:u1', 't1:u3']);
    expect(isRefusal(failure)).toBe(true);
    expect(getErrorMessage(failure)).toBe('User is not a member');
    expect(wasToasted(failure)).toBe(true);
    expect(invalidated.filter((key) => key.join() === adminKeys.users().join())).toHaveLength(1);
    await unmount();
});

test('teams that fail to load are an error with its reason, not an empty list', async () => {
    const seen: { teams?: ReturnType<typeof useTeams> } = {};
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = await renderHook(() => {
        seen.teams = useTeams('org');
    }, client);
    await waitUntil(() => seen.teams?.isPending === false, 'the teams to settle');
    expect(seen.teams?.data).toBeUndefined();
    expect(seen.teams?.error?.message).toBe('Server busy');
    await unmount();
});

// The settings say whether any member has a mailbox here, so who is in the team changes them.
test('adding or removing a member reads the settings of that team again', async () => {
    const { queryClient, invalidated } = trackingClient();
    const { latest, unmount } = await renderHook(
        () => ({ add: useAddTeamMembers(), remove: useRemoveTeamMember() }),
        queryClient,
    );
    await act(async () => latest.add.mutateAsync({ teamId: 't1', userIds: ['u1'] }));
    expect(hasKey(invalidated, teamKeys.settings('t1'))).toBe(true);
    const before = invalidated.length;
    await act(async () => {
        await latest.remove.mutateAsync({ teamId: 't1', userId: 'u1' });
    });
    expect(hasKey(invalidated.slice(before), teamKeys.settings('t1'))).toBe(true);
    await unmount();
});

// The delete dialog closes on a refusal, so the error keeps the status the server refused with.
test("a team the server won't delete fails as a refusal with the server's message", async () => {
    const { latest, unmount } = await renderHook(() => useRemoveTeam('org'), new QueryClient());

    let failure: unknown = null;
    await act(async () => {
        await latest.mutateAsync('t1').catch((error) => {
            failure = error;
        });
    });

    expect(isRefusal(failure)).toBe(true);
    expect(getErrorMessage(failure)).toBe("The organization's default team can't be deleted");
    expect(wasToasted(failure)).toBe(true);
    await unmount();
});
