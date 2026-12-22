// A change to a team's drive can fail after the server saved it, when the drive then doesn't open. So the list is read
// again after a failure too, and the error is toasted.
import { afterAll, expect, mock, test } from 'bun:test';
import { renderHook } from '../../../render-hook';
import { hasKey, installTransferHarness, toasts, trackingClient } from '../../../transfer-harness';

installTransferHarness();

const TEAM = 't'.repeat(32);
const realApiModule = { ...(await import('../../../../core/api')) };
mock.module('../../../../core/api', () => ({
    ...realApiModule,
    teamApi: () => ({
        mount: () => ({
            put: async () => ({ data: null, error: { status: 500, value: 'It could not open' }, status: 500 }),
        }),
    }),
}));
afterAll(() => {
    mock.module('../../../../core/api', () => realApiModule);
});

const { act } = await import('react');
const { teamKeys } = await import('../../../../core/team/hooks/keys');
const { useUpdateTeamMount } = await import('../../../../core/team/hooks/use-team-mounts');

test('a drive that fails to open is toasted, and the list shows what was saved', async () => {
    const { queryClient, invalidated } = trackingClient();
    const { latest, unmount } = await renderHook(() => useUpdateTeamMount(TEAM), queryClient);
    await act(async () => {
        await latest.mutateAsync({ mountId: 'files', enabled: true }).catch(() => {});
    });
    await unmount();

    expect(toasts).toEqual(['error: It could not open']);
    expect(hasKey(invalidated, teamKeys.mounts(TEAM))).toBe(true);
});
