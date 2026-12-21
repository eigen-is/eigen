// A batch move, delete or permanent delete sends one request per drive, in turns of the route's cap. When the
// server refuses some, the rest still go through, the error names the ones that failed and why, and a retry with
// those sends only them. A drive whose request fails fails its own items. When every item fails, the server's own
// error comes back, and one it refused item by item counts as a refusal.
import { beforeEach, describe, expect, test } from 'bun:test';
import { MAX_BULK_IDS } from '../../../../constants/bulk';
import type { DrivePath } from '../../../../types/drive';
import { renderHook } from '../../../render-hook';
import { installTransferHarness, OWNER, toasts, trackingClient } from '../../../transfer-harness';

installTransferHarness();

// biome-ignore lint/suspicious/noExplicitAny: test-only globalThis injection
const g = globalThis as any;

const path = (id: string): DrivePath => ({
    id,
    name: `${id}.txt`,
    mountId: 'm1',
    type: 'file',
    parentId: 'folder',
    ownerId: OWNER,
    mimeType: 'text/plain',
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
});

const A = path('a');
const B = path('b');
const BAD = path('bad');

// Each request the server got: its drive's route and the ids it named. It refuses `bad`, and the mount `down`
// answers every request with an error.
const sent: { route: string; ids: string[] }[] = [];
const sentIds = () => sent.flatMap((request) => request.ids);

beforeEach(() => {
    toasts.length = 0;
    sent.length = 0;
    g.fetch = async (url: string, init?: RequestInit) => {
        const route = new URL(url).pathname;
        const ids: string[] = JSON.parse(String(init?.body)).ids;
        sent.push({ route, ids });
        if (route.includes('/down/')) return new Response('Drive is down', { status: 500 });
        const failed = ids.filter((id) => id === 'bad').map((id) => ({ id, message: 'No access' }));
        return Response.json({ failed });
    };
});

type Hooks = {
    move: (paths: readonly DrivePath[]) => Promise<unknown>;
    trash: (paths: readonly DrivePath[]) => Promise<unknown>;
    destroy: (paths: readonly DrivePath[]) => Promise<unknown>;
};

async function run(hook: keyof Hooks, paths: readonly DrivePath[]): Promise<{ result: unknown; error: unknown }> {
    const { act } = await import('react');
    const { useDeletePaths, useMovePaths } = await import('../../../../core/drive/hooks/writes');
    const { usePermanentlyDelete } = await import('../../../../core/drive/hooks/trash');
    const { queryClient } = trackingClient();
    const { latest, unmount } = await renderHook((): Hooks => {
        const move = useMovePaths();
        const trash = useDeletePaths();
        const destroy = usePermanentlyDelete();
        return {
            move: (items) => move.mutateAsync({ paths: items, targetParentId: 'elsewhere' }),
            trash: (items) => trash.mutateAsync(items),
            destroy: (items) => destroy.mutateAsync(items),
        };
    }, queryClient);
    const outcome: { result: unknown; error: unknown } = { result: null, error: null };
    await act(async () => {
        await latest[hook](paths).then(
            (result) => {
                outcome.result = result;
            },
            (error) => {
                outcome.error = error;
            },
        );
    });
    await unmount();
    return outcome;
}

describe.each([
    ['move', 'moved'],
    ['trash', 'deleted'],
    ['destroy', 'permanently deleted'],
] as const)('%s', (hook, done) => {
    test('a refused item does not stop the others, and the error names it', async () => {
        const { PartialBatchError } = await import('../../../../core/drive/hooks/writes');
        const { error } = await run(hook, [A, BAD, B]);
        expect(sentIds()).toEqual(['a', 'bad', 'b']);
        expect(error).toBeInstanceOf(PartialBatchError);
        if (!(error instanceof PartialBatchError)) return;
        expect(error.succeeded.map((p) => p.id)).toEqual(['a', 'b']);
        expect(error.failed).toEqual([BAD]);
        expect(toasts).toEqual([`error: 1 of 3 items couldn't be ${done}: No access`]);
    });

    test('a retry with the failed items sends only those', async () => {
        const { PartialBatchError } = await import('../../../../core/drive/hooks/writes');
        const first = await run(hook, [A, BAD, B]);
        if (!(first.error instanceof PartialBatchError)) throw first.error;
        sent.length = 0;
        await run(hook, first.error.failed);
        expect(sentIds()).toEqual(['bad']);
    });

    test('a batch where every item was refused rejects with a refusal, so a confirm closes', async () => {
        const { isRefusal } = await import('../../../../core/api-error');
        const { error } = await run(hook, [BAD]);
        expect(isRefusal(error)).toBe(true);
        expect(toasts).toEqual(['error: No access']);
    });

    test('a batch whose request failed rejects with the error, which is no refusal', async () => {
        const { isRefusal } = await import('../../../../core/api-error');
        const { error } = await run(hook, [{ ...path('d'), mountId: 'down' }]);
        expect(isRefusal(error)).toBe(false);
        expect(toasts).toEqual(['error: Drive is down']);
    });

    test('a batch that went through resolves with its items', async () => {
        const { result } = await run(hook, [A, B]);
        expect(Array.isArray(result) && result.map((p: DrivePath) => p.id)).toEqual(['a', 'b']);
        expect(toasts).toEqual([]);
    });

    test('one request per drive, however many items it holds', async () => {
        const other = { ...path('c'), ownerId: 'team-1', mountId: 'shared' };
        await run(hook, [A, other, B]);
        expect(sent.map((request) => request.ids)).toEqual([['a', 'b'], ['c']]);
        expect(new Set(sent.map((request) => request.route.split('/').slice(2, 4).join('/')))).toEqual(
            new Set([`${OWNER}/m1`, 'team-1/shared']),
        );
    });

    test('a selection over the cap goes in turns', async () => {
        const many = Array.from({ length: MAX_BULK_IDS + 1 }, (_, i) => path(`p${i}`));
        await run(hook, many);
        expect(sent.map((request) => request.ids.length)).toEqual([MAX_BULK_IDS, 1]);
    });

    test('a drive whose request fails fails its own items with its error, and the others go through', async () => {
        const { PartialBatchError } = await import('../../../../core/drive/hooks/writes');
        const down = { ...path('d'), mountId: 'down' };
        const { error } = await run(hook, [A, down, B]);
        if (!(error instanceof PartialBatchError)) throw error;
        expect(error.succeeded.map((p) => p.id)).toEqual(['a', 'b']);
        expect(error.failed).toEqual([down]);
        expect(toasts).toEqual([`error: 1 of 3 items couldn't be ${done}: Drive is down`]);
    });
});
