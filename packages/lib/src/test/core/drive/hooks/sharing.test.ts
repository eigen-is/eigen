import { beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { toast } from 'sonner';
import { driveKeys } from '../../../../core/drive/hooks/keys';
import type { DrivePath } from '../../../../types/drive';
import { PERSON_REFUSALS } from '../../../../validation';
import { renderHook } from '../../../render-hook';
import { hasKey, installTransferHarness, trackingClient } from '../../../transfer-harness';
import { waitUntil } from '../../../wait-until';

installTransferHarness();

// biome-ignore lint/suspicious/noExplicitAny: test-only globalThis injection
const g = globalThis as any;

const TEAM = 'e5f6a7b8';
// Not the harness's signed-in user: the hook takes the viewer from its caller.
const VIEWER = 'f6a7b8c9';

const path = (ownerId: string): DrivePath => ({
    id: 'doc',
    name: 'doc.txt',
    mountId: 'm2',
    type: 'file',
    parentId: 'folder',
    ownerId,
    mimeType: 'text/plain',
    size: 1,
    hash: null,
    thumbnail: null,
    acl: null,
    visibility: 'private',
    visibilityExpiresAt: null,
    sharingRestricted: false,
    details: null,
    trashedAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
});

// The route each request reached; the origin is whatever page the DOM of the moment is on.
const requests: { method: string; url: string; body: unknown }[] = [];

beforeEach(() => {
    requests.length = 0;
    g.fetch = async (url: string, init?: RequestInit) => {
        requests.push({
            method: init?.method ?? 'GET',
            url: new URL(url).pathname,
            body: init?.body ? JSON.parse(String(init.body)) : null,
        });
        if (url.endsWith('/permissions')) return Response.json({ canRead: true, canWrite: false });
        if (url.endsWith('/effective-members')) return Response.json([]);
        return Response.json({ ok: true });
    };
});

async function updateACL(target: DrivePath): Promise<readonly unknown[][]> {
    const { act } = await import('react');
    const { useUpdateACL } = await import('../../../../core/drive/hooks/sharing');
    const { queryClient, invalidated } = trackingClient();
    const { latest, unmount } = await renderHook(() => useUpdateACL(VIEWER), queryClient);
    await act(async () => {
        await latest.mutateAsync({
            path: target,
            add: [{ id: 'ada@example.com', read: true, write: false }],
            visibility: 'public-read',
            visibilityExpiresAt: new Date('2027-01-20T23:00:00Z'),
        });
    });
    await unmount();
    return invalidated;
}

describe('useUpdateACL', () => {
    test("puts the change to the path's own owner and mount, its end date included", async () => {
        await updateACL(path(TEAM));
        expect(requests).toEqual([
            {
                method: 'PUT',
                url: `/drive/${TEAM}/m2/path/doc/acl`,
                body: {
                    add: [{ id: 'ada@example.com', read: true, write: false }],
                    visibility: 'public-read',
                    visibilityExpiresAt: '2027-01-20T23:00:00.000Z',
                },
            },
        ]);
    });

    // Its own echo joins the same burst, so they refetch once.
    test("refreshes the owner's permissions and the sharer's own lists once the burst ends", async () => {
        const invalidated = await updateACL(path(TEAM));
        await Bun.sleep(400);
        expect(hasKey(invalidated, driveKeys.permissionsForOwner(TEAM))).toBe(true);
        expect(hasKey(invalidated, driveKeys.recent(VIEWER))).toBe(true);
    });

    test('a person the server refuses is left to the people field, and any other failure, a 400 too, is toasted', async () => {
        const { act } = await import('react');
        const { useUpdateACL } = await import('../../../../core/drive/hooks/sharing');
        const { wasToasted } = await import('../../../../core/api-error');
        const failures: unknown[] = [];
        for (const [status, message] of [
            [400, `new@test.eigen.is ${PERSON_REFUSALS.noAccountYet}`],
            [400, PERSON_REFUSALS.noAccount],
            [400, 'Cannot change the inside of a document'],
            [500, PERSON_REFUSALS.noAccountYet],
        ] as const) {
            g.fetch = async () => new Response(message, { status });
            const { latest, unmount } = await renderHook(() => useUpdateACL(VIEWER), trackingClient().queryClient);
            await act(async () => {
                await latest
                    .mutateAsync({ path: path(TEAM), add: [{ id: 'anna@test.eigen.is', read: true, write: true }] })
                    .catch((error) => failures.push(error));
            });
            await unmount();
        }
        expect(failures.map(wasToasted)).toEqual([false, false, true, true]);
    });
});

describe('the sharing reads', () => {
    async function read(pathId: string | undefined) {
        const { act } = await import('react');
        const { useCheckPermissions, useEffectiveMembers } = await import('../../../../core/drive/hooks/sharing');
        const { queryClient } = trackingClient();
        const { unmount } = await renderHook(() => {
            useCheckPermissions(TEAM, 'm2', pathId);
            useEffectiveMembers(TEAM, 'm2', pathId);
        }, queryClient);
        await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
        await unmount();
        return queryClient;
    }

    test("whether someone else's folder may be written in is unknown until the server answers", async () => {
        const { useCanWriteFolder } = await import('../../../../core/drive/hooks/use-drive-access');
        const seen: (boolean | undefined)[] = [];
        const { unmount } = await renderHook(() => {
            seen.push(useCanWriteFolder(TEAM, 'm2', 'folder'));
        }, trackingClient().queryClient);
        await waitUntil(() => seen.at(-1) !== undefined, 'the server to answer');
        await unmount();
        expect(seen[0]).toBeUndefined();
        expect(seen.at(-1)).toBe(false);
    });

    test('a missing path asks the server nothing', async () => {
        await read(undefined);
        expect(requests).toEqual([]);
    });

    test('a present path caches under the keys the invalidators clear', async () => {
        const queryClient = await read('doc');
        expect(requests.map((request) => request.url).sort()).toEqual([
            `/drive/${TEAM}/m2/path/doc/effective-members`,
            `/drive/${TEAM}/m2/path/doc/permissions`,
        ]);
        expect(queryClient.getQueryData(driveKeys.permissions(TEAM, 'm2', 'doc'))).toEqual({
            canRead: true,
            canWrite: false,
        });
        expect(queryClient.getQueryData(driveKeys.effectiveMembers(TEAM, 'm2', 'doc'))).toEqual([]);
    });
});

// Postfix refuses a deactivated colleague's address, so a mail to the collaborators can reach only some of them.
describe('useEmailCollaborators', () => {
    test.each<{ failedRecipients: string[]; success: string[]; error: string[] }>([
        { failedRecipients: [], success: ['Email sent'], error: [] },
        { failedRecipients: ['ada@example.com'], success: [], error: ['Delivery to ada@example.com failed'] },
    ])('tells who the mail did not reach: $failedRecipients', async ({ failedRecipients, success, error }) => {
        g.fetch = async () => Response.json({ failedRecipients });
        const succeeded = spyOn(toast, 'success').mockReturnValue('');
        const failed = spyOn(toast, 'error').mockReturnValue('');
        const { act } = await import('react');
        const { useEmailCollaborators } = await import('../../../../core/drive/hooks/sharing');
        const { latest, unmount } = await renderHook(
            () => useEmailCollaborators(TEAM, 'm2'),
            trackingClient().queryClient,
        );
        await act(async () => {
            await latest.mutateAsync({ pathId: 'doc', subject: '', message: 'Hi', sendCopyToSelf: false });
        });
        await unmount();
        expect(succeeded.mock.calls.map(([message]) => String(message))).toEqual(success);
        expect(failed.mock.calls.map(([message]) => String(message))).toEqual(error);
        succeeded.mockRestore();
        failed.mockRestore();
    });
});
