// Each of a team's mounts has a switch named after it, so a screen reader hears which drive it turns on or off. Mounts
// that load or failed to are never counted as none.
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import type { MountSettingsView } from '@workspace/lib/types/settings';
import { field } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const mounts: Record<string, MountSettingsView> = {
    files: { name: 'Files', storageType: 'local-key', enabled: true },
    archive: { storageType: 'local-key', enabled: false },
};
let mountRead: { data?: typeof mounts; error: Error | null } = { data: mounts, error: null };
beforeEach(() => {
    mountRead = { data: mounts, error: null };
});
const update = mock((_patch: object) => {});
const mutation = { mutate: update, mutateAsync: async () => {} };
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realSettings = { ...(await import('@workspace/lib/settings')) };
const realTeam = { ...(await import('@workspace/lib/team')) };
mock.module('@workspace/lib/settings', () => ({
    ...realSettings,
    useServerSettings: () => ({ data: undefined }),
    useCheckS3Connection: () => mutation,
    useHardenS3Bucket: () => mutation,
}));
mock.module('@workspace/lib/team', () => ({
    ...realTeam,
    useTeamMounts: () => mountRead,
    useAddTeamMount: () => mutation,
    useUpdateTeamMount: () => mutation,
    useCheckTeamMountS3: () => mutation,
    useHardenTeamMountS3: () => mutation,
}));
afterAll(() => {
    mock.module('@workspace/lib/settings', () => realSettings);
    mock.module('@workspace/lib/team', () => realTeam);
});

const { act, createElement } = await import('react');
const { TeamMountsSection } = await import('../../../components/admin/team-mounts-section');

test("a mount's switch is named after the mount and turns that one on or off", async () => {
    const { unmount } = await renderInDocument(createElement(TeamMountsSection, { teamId: 't1' }));
    expect(field('Enable Files').getAttribute('aria-checked')).toBe('true');
    await act(async () => field('Enable archive').click());
    expect(update.mock.calls).toEqual([[{ mountId: 'archive', enabled: true }]]);
    await unmount();
});

test.each([
    { read: 'loads', error: null, reason: '' },
    {
        read: 'failed',
        error: new Error('Server error (500)'),
        reason: 'Could not load mounts. Server error (500)',
    },
])('a list of mounts that $read is not called empty', async ({ error, reason }) => {
    mountRead = { error };
    const { container, unmount } = await renderInDocument(createElement(TeamMountsSection, { teamId: 't1' }));
    expect(container.querySelector('h3')?.textContent).toBe('Mounts');
    expect([...container.querySelectorAll('p')].at(-1)?.textContent ?? '').toBe(reason);
    await unmount();
});
