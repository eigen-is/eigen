// A dialog the Drive action runner opens for a set of items keeps those items while it closes: the delete dialog
// still names how many it moves to trash, never "0 items", and Email collaborators fades out like the others
// instead of vanishing at once. Share follows the item while it is open, and asks nothing once it closed.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { DriveActionId } from '@workspace/lib/types/drive-actions';
import type { SSEventDrive } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { closingDialog, holdClosingDialogs } from '../../closing-dialog';
import { drivePath } from '../../drive-path';
import { installHappyDom } from '../../happy-dom';
import { testRef } from '../../reference';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const ME = 'user1'.padEnd(32, '0');
const session = { user: { id: ME, email: 'editor@example.com' } };
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realMedia = { ...(await import('@workspace/lib/media')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session, useIsGuest: () => false }));
// On touch a delete asks first, which is what opens the dialog here.
mock.module('@workspace/lib/media', () => ({ ...realMedia, useIsCoarsePointer: () => true }));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/media', () => realMedia);
});

// biome-ignore lint/suspicious/noExplicitAny: test-only globalThis injection
const g = globalThis as any;
// The path ids the delete route was asked for, in order. The server refuses `bad`.
const deleted: string[] = [];
// What the server answers for the shared document, and how often it was asked.
let answerPath = () => new Response('No read permission', { status: 403 });
let pathReads = 0;
g.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith(`/path/${sharedDoc.id}`)) {
        pathReads++;
        return answerPath();
    }
    if (!url.endsWith('/path/delete')) return Response.json([]);
    const ids: string[] = JSON.parse(String(init?.body)).ids;
    deleted.push(...ids);
    return Response.json({ failed: ids.filter((id) => id === 'bad').map((id) => ({ id, message: 'No access' })) });
};

const { act, createElement, useState } = await import('react');
const { useQueryClient } = await import('@tanstack/react-query');
const { driveKeys, handleDriveSSEvent, usePathInfo } = await import('@workspace/lib/drive');
const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { CommandPaletteProvider } = await import(
    '../../../components/layout/app/command-palette/command-palette-provider'
);
const { DRIVE_CAPABILITIES } = await import('../../../components/drive/drive-capabilities');
const { UploadProvider } = await import('../../../components/upload-provider/upload-provider');
const { useDriveActionRunner } = await import('../../../components/drive/drive-action-runner');

let unmount = async () => {};
let release = () => {};
afterEach(async () => {
    await unmount();
    release();
});

const files = ['a', 'b', 'c'].map((id) =>
    drivePath({ id, name: `${id}.txt`, mimeType: 'text/plain', ownerId: ME, parentId: 'root' }),
);
const sharedDoc = drivePath({
    name: 'Plan.eigendoc',
    mimeType: 'application/eigendoc',
    type: 'doc',
    ownerId: ME,
    parentId: 'root',
    acl: [{ id: testRef('friend@example.com'), read: true, write: true }],
});

let run: (id: DriveActionId, items: DrivePath[]) => void = () => {};
// An event of the shared document reaches the page, which draws its list again.
let hear: (type: SSEventDrive['type']) => void = () => {};
// Whether the last read of the shared document is answered and drawn, a refusal it will ask again after included.
let isAnswered = () => false;

function Probe() {
    const queryClient = useQueryClient();
    const [, setHeard] = useState(0);
    hear = (type) => {
        handleDriveSSEvent({ type, path: sharedDoc }, queryClient, ME);
        setHeard((count) => count + 1);
    };
    const { data: drawn, failureCount } = usePathInfo(ME, 'default', sharedDoc.id, false);
    isAnswered = () => {
        const read = queryClient.getQueryState(driveKeys.path(ME, 'default', sharedDoc.id));
        if (!read || (read.fetchStatus !== 'idle' && read.fetchFailureCount === 0)) return false;
        return read.data === drawn && read.fetchFailureCount === failureCount;
    };
    const runner = useDriveActionRunner({
        ownerId: ME,
        mountId: 'default',
        currentPath: null,
        capabilities: DRIVE_CAPABILITIES.browse,
        onOpen: () => {},
    });
    run = (id, items) => runner.run(id, items);
    return runner.dialogs;
}

async function openDialogOf(id: DriveActionId, items: DrivePath[]) {
    release = holdClosingDialogs();
    const router = createRouter({
        routeTree: createRootRoute({
            component: () =>
                createElement(UploadProvider, null, createElement(CommandPaletteProvider, null, createElement(Probe))),
        }),
        history: createMemoryHistory(),
    });
    await router.load();
    ({ unmount } = await renderInDocument(createElement(RouterProvider, { router })));
    await act(async () => run(id, items));
}

async function click(label: string) {
    const button = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === label);
    if (!button) throw new Error(`no ${label} button`);
    await act(async () => button.dispatchEvent(new MouseEvent('click', { bubbles: true })));
}

// Runs the action, cancels the dialog it opens, and returns that dialog as it fades out.
async function cancelDialogOf(id: DriveActionId, items: DrivePath[], cancel = 'Cancel') {
    await openDialogOf(id, items);
    await click(cancel);
    return closingDialog();
}

test('the delete dialog keeps its count and its text while it closes', async () => {
    const dialog = await cancelDialogOf('trash', files);
    expect(dialog?.querySelector('h2')?.textContent).toBe('Move 3 items to trash');
    expect(dialog?.querySelector('p')?.textContent).toStartWith('This will move 3 items to the trash.');
});

test('after a partial failure the delete dialog asks about the failed item, again and while it closes', async () => {
    const items = ['good', 'bad', 'other'].map((id) =>
        drivePath({ id, name: `${id}.txt`, mimeType: 'text/plain', ownerId: ME, parentId: 'root' }),
    );
    await openDialogOf('trash', items);
    deleted.length = 0;
    await click('Move to trash');
    expect(deleted).toEqual(['good', 'bad', 'other']);
    deleted.length = 0;
    await click('Move to trash');
    expect(deleted).toEqual(['bad']);
    await click('Cancel');
    expect(closingDialog()?.querySelector('h2')?.textContent).toBe('Move to trash');
});

test('Email collaborators stays mounted while it closes', async () => {
    // The settings with the signature are still loading here, so the dialog offers Close alone.
    const dialog = await cancelDialogOf('email-collaborators', [sharedDoc], 'Close');
    expect(dialog?.querySelector('h2')?.textContent).toBe('Email collaborators');
});

async function openShare() {
    answerPath = () => Response.json(sharedDoc);
    await openDialogOf('share', [sharedDoc]);
    await waitUntil(() => isAnswered(), 'the document');
}
async function hearAnswer(type: SSEventDrive['type'], answer: () => Response) {
    answerPath = answer;
    await act(async () => hear(type));
    await waitUntil(() => isAnswered(), 'the document again');
}
const dialogText = () => document.querySelector('[role="dialog"]')?.textContent;

test('Share shows what another sharer changes while it is open, and asks nothing once it closed', async () => {
    await openShare();
    expect(dialogText()).toContain('friend@example.com');
    const theirs = { ...sharedDoc, acl: [{ id: testRef('new@example.com'), read: true, write: false }] };
    await hearAnswer(SSEventType.DRIVE_ACL_UPDATED, () => Response.json(theirs));
    expect(dialogText()).toContain('new@example.com');
    expect(dialogText()).not.toContain('friend@example.com');

    await click('Cancel');
    expect(closingDialog()?.textContent).toContain('new@example.com');
    const asked = pathReads;
    await hearAnswer(SSEventType.DRIVE_ACL_UPDATED, () => Response.json(sharedDoc));
    expect(pathReads).toBe(asked);
});

test.each([
    { name: 'trashed can only be looked at', answer: () => Response.json({ ...sharedDoc, trashedAt: new Date() }) },
    // The route's null is an empty body.
    { name: 'deleted for good stays as it was opened', answer: () => new Response(''), keepsForm: true },
    {
        name: 'the viewer lost stays as it was opened',
        answer: () => new Response('No read permission', { status: 403 }),
        keepsForm: true,
    },
])('Share open on an item $name', async ({ answer, keepsForm = false }) => {
    await openShare();
    await hearAnswer(SSEventType.DRIVE_PATH_TRASHED, answer);
    expect(dialogText()).toContain("Share 'Plan'");
    expect(!!document.querySelector('[role="dialog"] input')).toBe(keepsForm);
});
