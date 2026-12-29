// A guest may not mail people through the server, so Drive offers Email collaborators on a shared item
// to an editor and hides it from a guest editor. A drop the server refuses ends in its toast, not an
// unhandled rejection, and a delete that only partly goes through still updates the view for what it trashed.
// Download hands the items to the zip download once, and does nothing for a lone file, which has its own Download.
// Compress hands them to its hook, a lone file too.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { DriveActionRunner } from '../../../components/drive/drive-action-runner';
import { drivePath } from '../../drive-path';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

let isGuest = false;
const ME = 'user1'.padEnd(32, '0');
const session = { user: { id: ME, email: 'editor@example.com' } };
const realAuth = await import('@workspace/lib/auth');
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session, useIsGuest: () => isGuest }));

const zips: (readonly DrivePath[])[] = [];
const downloadPaths = (items: readonly DrivePath[]) => zips.push(items);
const compressed: (readonly DrivePath[])[] = [];
const compressPaths = { mutate: (items: readonly DrivePath[]) => compressed.push(items) };
const realDrive = { ...(await import('@workspace/lib/drive')) };
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    useDownloadPaths: () => downloadPaths,
    useCompressPaths: () => compressPaths,
}));
afterAll(() => {
    mock.module('@workspace/lib/drive', () => realDrive);
});

const { act, createElement } = await import('react');
const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { CommandPaletteProvider } = await import(
    '../../../components/layout/app/command-palette/command-palette-provider'
);
const { DRIVE_CAPABILITIES } = await import('../../../components/drive/drive-capabilities');
const { UploadProvider } = await import('../../../components/upload-provider/upload-provider');
const { useDriveActionRunner } = await import('../../../components/drive/drive-action-runner');

let unmount = async () => {};
afterEach(() => unmount());

const sharedDoc = drivePath({
    name: 'Plan.eigendoc',
    mimeType: 'application/eigendoc',
    type: 'doc',
    ownerId: ME,
    parentId: 'root',
    acl: [{ id: testRef('friend@example.com'), read: true, write: true }],
});

// biome-ignore lint/suspicious/noExplicitAny: test-only globalThis injection
const g = globalThis as any;
// The move requests sent, by path id. The server refuses every move, and the delete of `bad`.
const moves: string[] = [];
g.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith('/path/move')) {
        moves.push(...JSON.parse(String(init?.body)).ids);
        return new Response('No access', { status: 403 });
    }
    if (url.endsWith('/path/delete')) {
        const ids: string[] = JSON.parse(String(init?.body)).ids;
        return Response.json({ failed: ids.filter((id) => id === 'bad').map((id) => ({ id, message: 'No access' })) });
    }
    return Response.json([]);
};

async function renderRunner(onAfterAction?: (actionType: string, data: Record<string, unknown>) => void) {
    const seen: { runner: DriveActionRunner | null } = { runner: null };
    function Probe() {
        seen.runner = useDriveActionRunner({
            ownerId: ME,
            mountId: 'default',
            currentPath: null,
            capabilities: DRIVE_CAPABILITIES.browse,
            onOpen: () => {},
            onAfterAction,
        });
        return null;
    }
    const router = createRouter({
        routeTree: createRootRoute({
            component: () =>
                createElement(UploadProvider, null, createElement(CommandPaletteProvider, null, createElement(Probe))),
        }),
        history: createMemoryHistory(),
    });
    await router.load();
    ({ unmount } = await renderInDocument(createElement(RouterProvider, { router })));
    if (!seen.runner) throw new Error('the runner did not render');
    return seen.runner;
}

const offeredIds = async () => (await renderRunner()).actionsFor([sharedDoc]).map((action) => action.id);

test('an editor can email the collaborators', async () => {
    isGuest = false;
    expect(await offeredIds()).toContain('email-collaborators');
});

test('a guest editor can not', async () => {
    isGuest = true;
    expect(await offeredIds()).not.toContain('email-collaborators');
});

test('a drop the server refuses leaves no unhandled rejection', async () => {
    isGuest = false;
    const unhandled: unknown[] = [];
    const record = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', record);
    try {
        const runner = await renderRunner();
        // As a drop does, which keeps nothing onMove returns.
        await act(async () => {
            runner.onMove?.([sharedDoc], 'folder-1');
        });
        // The refusal settles the mutation a few ticks after the response, and an unhandled one is reported a tick later.
        await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
        expect([moves, unhandled]).toEqual([[sharedDoc.id], []]);
    } finally {
        process.off('unhandledRejection', record);
    }
});

// With a fine pointer and the viewer's own items, Move to trash runs without asking first.
test('a delete that only partly goes through runs the after-delete step for the items it trashed', async () => {
    isGuest = false;
    const after: unknown[] = [];
    const runner = await renderRunner((actionType, data) => after.push([actionType, data.id]));
    const files = ['good', 'bad', 'other'].map((id) =>
        drivePath({ id, name: `${id}.txt`, mimeType: 'text/plain', ownerId: ME, parentId: 'root' }),
    );
    await act(async () => runner.run('trash', files));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(after).toEqual([
        ['delete', 'good'],
        ['delete', 'other'],
    ]);
});

test('Download zips a folder or a selection once, and leaves a lone file to the file action', async () => {
    isGuest = false;
    const folder = drivePath({ id: 'photos', name: 'Photos', mimeType: 'folder', type: 'folder', ownerId: ME });
    const file = drivePath({ id: 'a', name: 'a.txt', mimeType: 'text/plain', ownerId: ME });
    const runner = await renderRunner();
    runner.run('download', [folder]);
    runner.run('download', [folder, file]);
    runner.run('download', [file]);
    expect(zips).toEqual([[folder], [folder, file]]);
});

test('Compress zips a file or a selection, and never a document alone', async () => {
    isGuest = false;
    const file = drivePath({ id: 'a', name: 'a.txt', mimeType: 'text/plain', ownerId: ME, parentId: 'root' });
    const runner = await renderRunner();
    runner.run('compress', [file]);
    runner.run('compress', [file, sharedDoc]);
    runner.run('compress', [sharedDoc]);
    expect(compressed).toEqual([[file], [file, sharedDoc]]);
});
