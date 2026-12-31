// Delete history refreshes the document's version list, so the menu shows what is left. Versions count against the Drive
// limit, so every change to them refreshes the storage bar too.
import { expect, test } from 'bun:test';
import { homeKeys } from '../../../../core/home/hooks/keys';
import { invalidateVersions, versionsKeys } from '../../../../core/versioning/hooks/keys';
import { invalidatedBy } from '../../../invalidation';
import { renderHook } from '../../../render-hook';
import { hasKey, installTransferHarness, OWNER, toasts, trackingClient } from '../../../transfer-harness';

installTransferHarness();

// biome-ignore lint/suspicious/noExplicitAny: test-only globalThis injection
const g = globalThis as any;

test('Delete history sends the delete and refreshes the version list', async () => {
    const { act } = await import('react');
    const { useDeleteVersions } = await import('../../../../core/versioning/hooks/use-versions');
    const requests: string[] = [];
    g.fetch = async (url: string, init?: RequestInit) => {
        requests.push(`${init?.method} ${url}`);
        return Response.json({ success: true });
    };
    const { queryClient, invalidated } = trackingClient();
    const { latest, unmount } = await renderHook(() => useDeleteVersions(OWNER, 'm1', 'doc-1'), queryClient);

    await act(async () => {
        await latest.mutateAsync();
    });
    await unmount();

    expect(requests).toEqual([expect.stringMatching(/^DELETE .*\/drive\/a1b2c3d4\/m1\/file\/doc-1\/versions$/)]);
    expect(hasKey(invalidated, versionsKeys.container(OWNER, 'm1', 'doc-1'))).toBe(true);
    expect(toasts.at(-1)).toBe('success: Version history deleted');
});

test('a change to the versions refreshes the version list and the home size', () => {
    const keys = invalidatedBy((queryClient) => invalidateVersions(queryClient, OWNER, 'm1', 'doc-1'));

    expect(hasKey(keys, versionsKeys.container(OWNER, 'm1', 'doc-1'))).toBe(true);
    expect(hasKey(keys, homeKeys.size(OWNER))).toBe(true);
});
