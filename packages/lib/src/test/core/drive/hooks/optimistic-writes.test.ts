// A rename, move, trash, restore or permanent delete shows in every cached list before the server answers, and a new
// folder as soon as it does. Once the write is answered, right or wrong, the listings refetch from the server, which
// puts back what a failed write had patched. The write and its own stream echo share one burst, so the open folder
// refetches once, and a burst that ends while this tab's write is still out waits for it.
import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { QueryObserver } from '@tanstack/react-query';
import { driveKeys } from '../../../../core/drive/hooks/keys';
import type { DrivePath } from '../../../../types/drive';
import { DRIVE_MIME_FOLDER } from '../../../../types/drive';
import type { SSEventDrive } from '../../../../types/sse';
import { SSEventType } from '../../../../types/sse';
import { renderHook } from '../../../render-hook';
import { installTransferHarness, OWNER, trackingClient } from '../../../transfer-harness';

installTransferHarness();

// biome-ignore lint/suspicious/noExplicitAny: test-only globalThis injection
const g = globalThis as any;

const MOUNT = 'default';
const PARENT = 'folder-a';
// Longer than the 250 ms a burst waits for quiet.
const BURST_MS = 400;
const { act } = await import('react');

const path = (id: string, overrides: Partial<DrivePath> = {}): DrivePath => ({
    id,
    name: `${id}.txt`,
    mountId: MOUNT,
    type: 'file',
    parentId: PARENT,
    ownerId: OWNER,
    mimeType: 'text/plain',
    size: 1,
    hash: null,
    thumbnail: null,
    acl: null,
    visibility: 'private',
    sharingRestricted: false,
    details: null,
    trashedAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
});

const [A, B, C] = ['a', 'b', 'c'].map((id) => path(id));
const NEW_FOLDER = path('new', { name: 'Plans', type: 'folder', mimeType: DRIVE_MIME_FOLDER });

// The server: the folder and the trash as it holds them, the gate every write waits on, the status writes answer with,
// the ids a bulk write refuses, and how often each list was read.
const server = {
    folder: [] as DrivePath[],
    trash: [] as DrivePath[],
    gate: Promise.resolve(),
    status: 200,
    refused: new Set<string>(),
    folderReads: 0,
    trashReads: 0,
};

beforeEach(() => {
    jest.useFakeTimers();
    Object.assign(server, {
        folder: [A, B, C],
        trash: [A, B, C].map((item) => ({ ...item, trashedAt: new Date(0) })),
        gate: Promise.resolve(),
        status: 200,
        refused: new Set(),
        folderReads: 0,
        trashReads: 0,
    });
    g.fetch = async (input: string | URL | Request, init?: RequestInit) => {
        const route = new URL(input instanceof Request ? input.url : String(input)).pathname;
        await server.gate;
        if (server.status !== 200) return Response.json({ message: 'Storage is gone' }, { status: server.status });
        if (route === `/drive/${OWNER}/${MOUNT}/folder/${PARENT}`) return Response.json(NEW_FOLDER);
        const ids: string[] = (init?.body && JSON.parse(String(init.body)).ids) ?? [];
        return Response.json({
            success: true,
            failed: ids.filter((id) => server.refused.has(id)).map((id) => ({ id, message: 'Storage is gone' })),
        });
    };
});

afterEach(() => {
    jest.useRealTimers();
});

// Runs the timers due within `ms` and lets the fetches they start answer.
async function advance(ms: number): Promise<void> {
    await act(async () => {
        jest.advanceTimersByTime(ms);
        for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
    });
}

// Writes wait until the returned function is called.
function hold(): () => void {
    const { promise, resolve } = Promise.withResolvers<void>();
    server.gate = promise;
    return resolve;
}

type Writes = {
    rename: (item: DrivePath, newName: string) => Promise<unknown>;
    move: (items: readonly DrivePath[], targetParentId: string) => Promise<unknown>;
    trash: (items: readonly DrivePath[]) => Promise<unknown>;
    restore: (items: readonly DrivePath[]) => Promise<unknown>;
    destroy: (items: readonly DrivePath[]) => Promise<unknown>;
    createFolder: (folderName: string) => Promise<unknown>;
};

// Opens the folder, the trash and the detail of `a` on screen, as Drive's views do, and renders the writes.
async function open() {
    const { useCreateFolder, useDeletePaths, useMovePaths, useRenamePath } = await import(
        '../../../../core/drive/hooks/writes'
    );
    const { usePermanentlyDelete, useRestorePaths } = await import('../../../../core/drive/hooks/trash');
    const { handleDriveSSEvent } = await import('../../../../core/drive/sse-handlers');
    const { queryClient } = trackingClient();
    const folderKey = driveKeys.folder(OWNER, MOUNT, PARENT);
    const trashKey = driveKeys.trashList(OWNER, MOUNT);
    const unsubscribes = [
        new QueryObserver(queryClient, {
            queryKey: folderKey,
            queryFn: async () => {
                server.folderReads++;
                return server.folder;
            },
            staleTime: 60_000,
        }).subscribe(() => {}),
        new QueryObserver(queryClient, {
            queryKey: trashKey,
            queryFn: async () => {
                server.trashReads++;
                return server.trash;
            },
            staleTime: 60_000,
        }).subscribe(() => {}),
        new QueryObserver(queryClient, {
            queryKey: driveKeys.path(OWNER, MOUNT, 'a'),
            queryFn: async () => server.folder.find((item) => item.id === 'a') ?? null,
            staleTime: 60_000,
        }).subscribe(() => {}),
    ];
    await advance(0);
    server.folderReads = 0;
    server.trashReads = 0;
    const { latest, unmount } = await renderHook((): Writes => {
        const rename = useRenamePath();
        const move = useMovePaths();
        const trash = useDeletePaths();
        const restore = useRestorePaths();
        const destroy = usePermanentlyDelete();
        const createFolder = useCreateFolder();
        return {
            rename: (item, newName) => rename.mutateAsync({ path: item, newName }),
            move: (items, targetParentId) => move.mutateAsync({ paths: items, targetParentId }),
            trash: (items) => trash.mutateAsync(items),
            restore: (items) => restore.mutateAsync(items),
            destroy: (items) => destroy.mutateAsync(items),
            createFolder: (folderName) =>
                createFolder.mutateAsync({ ownerId: OWNER, mountId: MOUNT, parentId: PARENT, folderName }),
        };
    }, queryClient);
    // Starts a write and lets its patch land, without waiting for the answer, which comes back wrapped: an async
    // function would wait for a promise it returns.
    const start = async (run: (writes: Writes) => Promise<unknown>): Promise<{ written: Promise<unknown> }> => {
        let written: Promise<unknown> = Promise.resolve();
        await act(async () => {
            written = run(latest).catch(() => {});
        });
        await advance(0);
        return { written };
    };
    // Waits for a write's answer and for the burst after it.
    const settle = async (written: Promise<unknown>) => {
        await act(async () => {
            await written;
        });
        await advance(BURST_MS);
    };
    return {
        queryClient,
        start,
        settle,
        hear: (type: SSEventDrive['type'], item: DrivePath) =>
            handleDriveSSEvent({ type, path: item }, queryClient, OWNER),
        folder: () => (queryClient.getQueryData<DrivePath[]>(folderKey) ?? []).map((item) => item.name),
        trash: () => (queryClient.getQueryData<DrivePath[]>(trashKey) ?? []).map((item) => item.id),
        detailName: () => queryClient.getQueryData<DrivePath>(driveKeys.path(OWNER, MOUNT, 'a'))?.name,
        close: async () => {
            for (const unsubscribe of unsubscribes) unsubscribe();
            await unmount();
        },
    };
}

test('a rename shows the new name in the listing and the open detail before the request answers', async () => {
    const view = await open();
    const release = hold();
    const { written } = await view.start((writes) => writes.rename(A, 'Minutes.txt'));
    expect([view.folder(), view.detailName()]).toEqual([['Minutes.txt', 'b.txt', 'c.txt'], 'Minutes.txt']);
    server.folder = [{ ...A, name: 'Minutes.txt' }, B, C];
    release();
    await view.settle(written);
    expect([view.folder(), server.folderReads]).toEqual([['Minutes.txt', 'b.txt', 'c.txt'], 1]);
    await view.close();
});

test('a move takes the rows out of their folder before the request answers', async () => {
    const view = await open();
    const release = hold();
    const { written } = await view.start((writes) => writes.move([A, B], 'archive'));
    expect(view.folder()).toEqual(['c.txt']);
    server.folder = [C];
    release();
    await view.settle(written);
    expect([view.folder(), server.folderReads]).toEqual([['c.txt'], 1]);
    await view.close();
});

test('a trash of three takes them out of their folder before the request answers', async () => {
    const view = await open();
    const release = hold();
    const { written } = await view.start((writes) => writes.trash([A, B, C]));
    expect(view.folder()).toEqual([]);
    server.folder = [];
    release();
    await view.settle(written);
    expect([view.folder(), server.folderReads]).toEqual([[], 1]);
    await view.close();
});

test.each([
    ['restore', (writes: Writes) => writes.restore([A, B])],
    ['permanent delete', (writes: Writes) => writes.destroy([A, B])],
] as const)('a %s takes the rows out of the trash before the request answers', async (_, run) => {
    const view = await open();
    const release = hold();
    const { written } = await view.start(run);
    expect(view.trash()).toEqual(['c']);
    server.trash = server.trash.filter((item) => item.id === 'c');
    release();
    await view.settle(written);
    expect([view.trash(), server.trashReads]).toEqual([['c'], 1]);
    await view.close();
});

// The form shows why the name is taken, and the row and the open detail go back to the name the server kept.
test('a rename refused as taken shows the old name again once the listing refetches', async () => {
    const view = await open();
    server.status = 409;
    const { written } = await view.start((writes) => writes.rename(A, 'b.txt'));
    await view.settle(written);
    expect([view.folder(), view.detailName()]).toEqual([['a.txt', 'b.txt', 'c.txt'], 'a.txt']);
    await view.close();
});

test('a trash that fails as a whole brings the rows back with one refetch', async () => {
    const view = await open();
    const release = hold();
    server.status = 500;
    const { written } = await view.start((writes) => writes.trash([A, B, C]));
    expect(view.folder()).toEqual([]);
    release();
    await view.settle(written);
    expect([view.folder(), server.folderReads]).toEqual([['a.txt', 'b.txt', 'c.txt'], 1]);
    await view.close();
});

test('a trash where one item is refused brings that one back with one refetch', async () => {
    const view = await open();
    server.refused.add('b');
    server.folder = [B];
    const { written } = await view.start((writes) => writes.trash([A, B, C]));
    await view.settle(written);
    expect([view.folder(), server.folderReads]).toEqual([['b.txt'], 1]);
    await view.close();
});

// An open preview of a file the server kept must still show it.
test.each([
    ['trash', (writes: Writes) => writes.trash([A, B])],
    ['permanent delete', (writes: Writes) => writes.destroy([A, B])],
] as const)('a %s the server refuses for one item keeps that item’s detail', async (_, run) => {
    const view = await open();
    server.refused.add('a');
    const { written } = await view.start(run);
    await view.settle(written);
    expect(view.detailName()).toBe('a.txt');
    await view.close();
});

test('a moved row shows in its open destination folder after the burst', async () => {
    const view = await open();
    const archiveKey = driveKeys.folder(OWNER, MOUNT, 'archive');
    let archive: DrivePath[] = [];
    const unsubscribe = new QueryObserver(view.queryClient, {
        queryKey: archiveKey,
        queryFn: async () => archive,
        staleTime: 60_000,
    }).subscribe(() => {});
    await advance(0);
    const { written } = await view.start((writes) => writes.move([A], 'archive'));
    server.folder = [B, C];
    archive = [{ ...A, parentId: 'archive' }];
    await view.settle(written);
    const shown = view.queryClient.getQueryData<DrivePath[]>(archiveKey) ?? [];
    expect([view.folder(), shown.map((item) => item.name)]).toEqual([['b.txt', 'c.txt'], ['a.txt']]);
    unsubscribe();
    await view.close();
});

test('a renamed folder shows its new name in the breadcrumb below it after the burst', async () => {
    const view = await open();
    const folder = path('reports', { name: 'Reports', type: 'folder', mimeType: DRIVE_MIME_FOLDER });
    const crumbKey = driveKeys.breadcrumb(OWNER, MOUNT, 'a');
    let crumbs = ['Reports', 'a.txt'];
    const unsubscribe = new QueryObserver(view.queryClient, {
        queryKey: crumbKey,
        queryFn: async () => crumbs,
        staleTime: 60_000,
    }).subscribe(() => {});
    await advance(0);
    const { written } = await view.start((writes) => writes.rename(folder, 'Minutes'));
    crumbs = ['Minutes', 'a.txt'];
    await view.settle(written);
    expect(view.queryClient.getQueryData(crumbKey)).toEqual(['Minutes', 'a.txt']);
    unsubscribe();
    await view.close();
});

// The server's event about the write reaches the tab that made it too.
test.each([
    ['before', true],
    ['after', false],
] as const)('a rename and its echo heard %s the answer refetch the folder once', async (_, echoFirst) => {
    const view = await open();
    const release = hold();
    const { written } = await view.start((writes) => writes.rename(A, 'Minutes.txt'));
    const renamed = { ...A, name: 'Minutes.txt' };
    server.folder = [renamed, B, C];
    if (echoFirst) view.hear(SSEventType.DRIVE_PATH_RENAMED, renamed);
    release();
    await act(async () => {
        await written;
    });
    await advance(50);
    if (!echoFirst) view.hear(SSEventType.DRIVE_PATH_RENAMED, renamed);
    await view.settle(written);
    expect(server.folderReads).toBe(1);
    await view.close();
});

// A listing read before the write lands would bring back the row the write took out.
test('a burst that ends while this tab’s write is out refetches once the write is answered', async () => {
    const view = await open();
    const release = hold();
    const { written } = await view.start((writes) => writes.trash([A]));
    view.hear(SSEventType.DRIVE_FILE_UPLOADED, path('upload'));
    await advance(BURST_MS);
    expect([view.folder(), server.folderReads]).toEqual([['b.txt', 'c.txt'], 0]);
    server.folder = [B, C];
    release();
    await view.settle(written);
    expect([view.folder(), server.folderReads]).toEqual([['b.txt', 'c.txt'], 1]);
    await view.close();
});

test('a new folder shows in its parent once the server answers, before the listing refetches', async () => {
    const view = await open();
    const { written } = await view.start((writes) => writes.createFolder('Plans'));
    await act(async () => {
        await written;
    });
    expect([view.folder(), server.folderReads]).toEqual([['a.txt', 'b.txt', 'c.txt', 'Plans'], 0]);
    server.folder = [A, B, C, NEW_FOLDER];
    await view.settle(written);
    expect([view.folder(), server.folderReads]).toEqual([['a.txt', 'b.txt', 'c.txt', 'Plans'], 1]);
    await view.close();
});

test('a move the server refuses puts the row back in its source folder', async () => {
    const view = await open();
    const release = hold();
    server.status = 500;
    const { written } = await view.start((writes) => writes.move([A], 'archive'));
    expect(view.folder()).toEqual(['b.txt', 'c.txt']);
    release();
    await view.settle(written);
    expect([view.folder(), server.folderReads]).toEqual([['a.txt', 'b.txt', 'c.txt'], 1]);
    await view.close();
});

// Another open listing, such as a team's folder or a document's media folder, read through `rows`.
function openListing(
    view: Awaited<ReturnType<typeof open>>,
    queryKey: readonly unknown[],
    rows: () => Promise<DrivePath[]>,
) {
    let reads = 0;
    const unsubscribe = new QueryObserver(view.queryClient, {
        queryKey,
        queryFn: () => {
            reads++;
            return rows();
        },
        staleTime: 60_000,
    }).subscribe(() => {});
    return {
        reads: () => reads,
        shown: () => (view.queryClient.getQueryData<DrivePath[]>(queryKey) ?? []).map((item) => item.id),
        unsubscribe,
    };
}

test('one burst carrying the events of two owners refetches both owners’ listings', async () => {
    const view = await open();
    const TEAM = 'team-1';
    const team = openListing(view, driveKeys.folder(TEAM, MOUNT, 'shared'), async () => []);
    await advance(0);
    view.hear(SSEventType.DRIVE_FILE_UPLOADED, path('upload'));
    view.hear(SSEventType.DRIVE_FILE_UPLOADED, path('report', { ownerId: TEAM, parentId: 'shared' }));
    await advance(BURST_MS);
    expect([server.folderReads, team.reads()]).toEqual([1, 2]);
    team.unsubscribe();
    await view.close();
});

// The rename's burst names only its own folder, so a cancelled refetch of the other would never come back.
test('a rename leaves the refetch of another open folder on its way, so its answer still shows', async () => {
    const view = await open();
    const otherKey = driveKeys.folder(OWNER, MOUNT, 'folder-g');
    let served = [path('x', { parentId: 'folder-g' })];
    let gate = Promise.resolve();
    const other = openListing(view, otherKey, async () => {
        const rows = served;
        await gate;
        return rows;
    });
    await advance(0);
    const { promise, resolve } = Promise.withResolvers<void>();
    gate = promise;
    served = [...served, path('upload', { parentId: 'folder-g' })];
    await act(async () => {
        void view.queryClient.invalidateQueries({ queryKey: otherKey });
    });
    const { written } = await view.start((writes) => writes.rename(A, 'Minutes.txt'));
    resolve();
    await view.settle(written);
    expect(other.shown()).toEqual(['x', 'upload']);
    other.unsubscribe();
    await view.close();
});

// What was below a trashed folder left the lists of a type when it was trashed, and the stream's echo names the folder.
test('a permanent delete of a folder refetches no list of a type by itself', async () => {
    const view = await open();
    const images = openListing(view, driveKeys.mountMime(OWNER, MOUNT, 'image'), async () => []);
    await advance(0);
    const folder = { ...NEW_FOLDER, trashedAt: new Date(0) };
    const { written } = await view.start((writes) => writes.destroy([folder]));
    await view.settle(written);
    expect(images.reads()).toBe(1);
    images.unsubscribe();
    await view.close();
});
