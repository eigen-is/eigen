// Compress asks the items' drive for one zip beside them. It can take minutes, so a toast says that it runs until the
// server names the zip or refuses.
import { beforeEach, expect, test } from 'bun:test';
import type { DrivePath } from '../../../../types/drive';
import { DRIVE_MIME_DOC, DRIVE_MIME_FOLDER } from '../../../../types/drive';
import { renderHook } from '../../../render-hook';
import {
    fetchCalls,
    hasKey,
    installTransferHarness,
    OWNER,
    served,
    toasts,
    trackingClient,
} from '../../../transfer-harness';

installTransferHarness();

beforeEach(() => {
    toasts.length = 0;
    fetchCalls.length = 0;
    served.status = 200;
});

const item = (p: Pick<DrivePath, 'id' | 'type' | 'mimeType'>): DrivePath => ({
    name: p.id,
    mountId: 'm1',
    parentId: 'folder',
    ownerId: OWNER,
    size: 1,
    hash: null,
    thumbnail: null,
    acl: null,
    visibility: 'private',
    visibilityExpiresAt: null,
    endedVisibility: null,
    sharingRestricted: false,
    details: null,
    trashedAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...p,
});
const folder = item({ id: 'Photos', type: 'folder', mimeType: DRIVE_MIME_FOLDER });
const file = item({ id: 'note.md', type: 'file', mimeType: 'text/markdown' });
const doc = item({ id: 'Plan', type: 'doc', mimeType: DRIVE_MIME_DOC });

async function compress(items: DrivePath[]): Promise<readonly unknown[][]> {
    const { act } = await import('react');
    const { useCompressPaths } = await import('../../../../core/drive/hooks/writes');
    const { queryClient, invalidated } = trackingClient();
    const { latest, unmount } = await renderHook(() => useCompressPaths(), queryClient);
    await act(async () => {
        await latest.mutateAsync(items).catch(() => {});
    });
    await unmount();
    return invalidated;
}

test('one request zips the items, the toast ends with the name the server gave, and the folder refreshes', async () => {
    served.importResponse = item({ id: 'Archive (2).zip', type: 'file', mimeType: 'application/zip' });
    const invalidated = await compress([folder, file]);
    expect(fetchCalls.map(({ body }) => body)).toEqual([JSON.stringify({ ids: ['Photos', 'note.md'] })]);
    expect(fetchCalls[0].url).toEndWith(`/drive/${OWNER}/m1/path/compress`);
    expect(toasts).toEqual(['loading: Compressing 2 items', 'success: "Archive (2).zip" created']);
    expect(hasKey(invalidated, ['drive', OWNER, 'folder', 'm1', 'folder'])).toBe(true);
});

test('a picked document is counted as left out, in a toast on top of the running one', async () => {
    served.importResponse = item({ id: 'Archive.zip', type: 'file', mimeType: 'application/zip' });
    await compress([folder, doc]);
    expect(toasts).toEqual([
        'loading: Compressing "Photos"',
        "info: 1 item can't go in a zip and is left out",
        'success: "Archive.zip" created',
    ]);
});

test('a refusal takes the running toast away and shows the reason', async () => {
    served.status = 507;
    served.importResponse = { message: 'Not enough storage left' };
    await compress([folder]);
    expect(toasts).toEqual([
        'loading: Compressing "Photos"',
        'dismiss: loading: Compressing "Photos"',
        'error: Not enough storage left',
    ]);
});
