// When Copy to… or Move to… gets only part of a selection through, the picker stays open, and confirming
// again sends only the items that failed, so a copy doesn't land twice and a moved item isn't moved again.
// The Move to… picker starts in its item's drive, and a move into another drive is refused under the location, with
// the picker left open.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_MIME_FOLDER } from '@workspace/lib/types/drive';
import { drivePath } from '../../drive-path';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const session = { user: { id: 'user1000000000000000000000000000', email: 'editor@example.com' } };
const realAuth = await import('@workspace/lib/auth');
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session, useIsGuest: () => false }));
// A copy, because mock.module rewrites the loaded module in place, and afterAll puts the original back for the
// field's own test.
const realLocationField = { ...(await import('../../../components/drive/drive-location-field')) };
// The drive the picker shows, and the way to pick another, both read from the field it draws.
type Location = { ownerId: string; mountId: string; folderId: string };
const field: { ownerId: string; error?: string; pick: (location: Location) => void } = { ownerId: '', pick: () => {} };
mock.module('../../../components/drive/drive-location-field', () => ({
    DriveLocationField: ({
        value,
        onChange,
        error,
    }: {
        value: Location;
        onChange: (location: Location) => void;
        error?: string;
    }) => {
        field.ownerId = value.ownerId;
        field.error = error;
        field.pick = onChange;
        return null;
    },
}));
afterAll(() => mock.module('../../../components/drive/drive-location-field', () => realLocationField));

// biome-ignore lint/suspicious/noExplicitAny: test-only globalThis injection
const g = globalThis as any;

// The source ids the copy or move route was asked for, in order. The source `bad` always fails.
const posted: string[] = [];
// The picker confirms the root of its drive, so every drive here has one.
const root = drivePath({ id: 'root', name: 'Drive', mimeType: DRIVE_MIME_FOLDER, type: 'folder' });
g.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!/\/path\/(?:copy|move)$/.test(url)) return Response.json(url.endsWith('/root') ? root : []);
    const ids: string[] = JSON.parse(String(init?.body)).ids;
    posted.push(...ids);
    return Response.json({
        failed: ids.filter((id) => id === 'bad').map((id) => ({ id, message: 'No access' })),
        copies: ids
            .filter((id) => id !== 'bad')
            .map((id) => drivePath({ id: `copy-of-${id}`, name: 'copy.txt', mimeType: 'text/plain' })),
    });
};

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

const items = ['good', 'bad', 'other'].map((id) =>
    drivePath({
        id,
        name: `${id}.txt`,
        mimeType: 'text/plain',
        ownerId: 'user1000000000000000000000000000',
        parentId: 'root',
    }),
);

let run: (id: 'copy-to' | 'move-to', items: DrivePath[]) => void = () => {};

function Probe() {
    const runner = useDriveActionRunner({
        ownerId: 'user1000000000000000000000000000',
        mountId: 'default',
        currentPath: null,
        capabilities: DRIVE_CAPABILITIES.browse,
        onOpen: () => {},
    });
    run = (id, items) => runner.run(id, items);
    return runner.dialogs;
}

async function confirm(label: string) {
    const button = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === label);
    if (!button) throw new Error(`no ${label} button`);
    await act(async () => {
        button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
}

async function openPicker(id: 'copy-to' | 'move-to', picked: DrivePath[]) {
    posted.length = 0;
    const router = createRouter({
        routeTree: createRootRoute({
            component: () =>
                createElement(UploadProvider, null, createElement(CommandPaletteProvider, null, createElement(Probe))),
        }),
        history: createMemoryHistory(),
    });
    await router.load();
    ({ unmount } = await renderInDocument(createElement(RouterProvider, { router })));
    await act(async () => run(id, picked));
    // The root loads.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

test.each([
    ['copy-to', 'Copy here'],
    ['move-to', 'Move here'],
] as const)('%s: confirming again after a partial failure sends only the failed item', async (id, label) => {
    await openPicker(id, items);
    await confirm(label);
    expect(posted).toEqual(['good', 'bad', 'other']);
    posted.length = 0;
    await confirm(label);
    expect(posted).toEqual(['bad']);
});

// A view can list another drive's items, as a document app's index lists a team's. A move never leaves the
// item's own drive, so its picker starts there, while a copy starts in the drive the view shows.
const teamItem = drivePath({
    id: 'team-item',
    name: 'Plan.txt',
    mimeType: 'text/plain',
    ownerId: 'team-1',
    parentId: 'team-root',
});

test.each([
    ['move-to', 'team-1'],
    ['copy-to', 'user1000000000000000000000000000'],
] as const)('%s: the picker for an item of another drive starts in the drive of %s', async (id, ownerId) => {
    await openPicker(id, [teamItem]);
    expect(field.ownerId).toBe(ownerId);
});

test('move-to: a folder of another drive is refused under the location, and the picker stays open', async () => {
    await openPicker('move-to', [teamItem]);
    await act(async () =>
        field.pick({ ownerId: 'user1000000000000000000000000000', mountId: 'default', folderId: 'root' }),
    );
    await confirm('Move here');
    expect(posted).toEqual([]);
    expect(field.error).toBe('Moving across drives isn’t supported yet. Use Copy to… instead.');
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe('Move to');

    await act(async () => field.pick({ ownerId: 'team-1', mountId: 'default', folderId: 'team-root' }));
    expect(field.error).toBeUndefined();
});
