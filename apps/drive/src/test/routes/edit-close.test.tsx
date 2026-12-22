// Closing a text file returns to its folder, or to Shared with me when the file was shared on its own and the viewer
// can't read that folder (the file then heads its own breadcrumb chain). A file they may not open offers to ask for
// access. A file still loading shows that, one that is gone is not found, and a load that failed says why and offers
// another try.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_MIME_FOLDER } from '@workspace/lib/types/drive';
import { drivePath } from '@workspace/ui/test/drive-path';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom().happyDOM.setViewport({ width: 1440, height: 900 });

// The route's data, stubbed: one object per hook, so the component's effects see stable data across renders.
const OWNER = 'editcloseowner'.padEnd(32, '0');
const session = { user: { id: OWNER, email: 'me@test.eigen.is', name: 'Me' } };
const root = { data: drivePath({ id: 'root', name: 'My Drive', type: 'folder', mimeType: 'inode/directory' }) };
const file = drivePath({
    id: 'file-1',
    ownerId: OWNER,
    parentId: 'folder-1',
    mountId: 'mount-1',
    name: 'notes.md',
    mimeType: 'text/markdown',
});
const pathInfo: {
    data?: DrivePath | null;
    isSuccess: boolean;
    isError: boolean;
    error: Error | null;
    refetch: () => void;
} = {
    data: file,
    isSuccess: true,
    isError: false,
    error: null,
    refetch: () => {},
};
const folder = drivePath({
    id: 'folder-1',
    ownerId: OWNER,
    mountId: 'mount-1',
    type: 'folder',
    name: 'Notes',
    mimeType: DRIVE_MIME_FOLDER,
});
const breadcrumb: { data: DrivePath[] } = { data: [] };
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realDrive = { ...(await import('@workspace/lib/drive')) };
const realTextFilePage = { ...(await import('../../components/editor/text-file-page')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session, useIsGuest: () => false }));
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    useRootFolder: () => root,
    usePathInfo: () => pathInfo,
    useBreadcrumb: () => breadcrumb,
}));
// The viewer is tested on its own; here it is the Close button the route hands its onClose to.
mock.module('../../components/editor/text-file-page', () => ({
    ...realTextFilePage,
    TextFilePage: ({ onClose }: { onClose: () => void }) => (
        <button type="button" onClick={onClose}>
            Close
        </button>
    ),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/drive', () => realDrive);
    mock.module('../../components/editor/text-file-page', () => realTextFilePage);
});

const { AppError } = await import('@workspace/lib/api-error');
const { act } = await import('react');
const { createMemoryHistory, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { CommandPaletteProvider } = await import('@workspace/ui/components/layout/app');
const { PreviewProvider } = await import('@workspace/ui/components/preview-provider');
const { UploadProvider } = await import('@workspace/ui/components/upload-provider');
const { routeTree } = await import('../../routeTree.gen');

const auth = {
    isAuthenticated: true,
    isLoading: false,
    user: { ...session.user, emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
    login: async () => ({ success: true }),
    logout: async () => {},
};

let unmount = async () => {};
afterEach(async () => {
    await unmount();
    pathInfo.data = file;
    pathInfo.isSuccess = true;
    pathInfo.isError = false;
    pathInfo.error = null;
});

const refusal = (status: number, value: string) => new AppError({ error: { status, value }, status });

async function openFile() {
    const router = createRouter({
        routeTree,
        history: createMemoryHistory({ initialEntries: [`/edit/${OWNER}/mount-1/file-1`] }),
        context: { auth },
    });
    await router.load();
    // Drive's New menu, its previews and its palette actions go through the providers every app mounts.
    const rendered = await renderInDocument(
        <UploadProvider>
            <PreviewProvider>
                <CommandPaletteProvider>
                    <RouterProvider router={router} />
                </CommandPaletteProvider>
            </PreviewProvider>
        </UploadProvider>,
    );
    unmount = rendered.unmount;
    return { container: rendered.container, router };
}

// Opens the file, clicks Close, and answers where the app went.
async function closeFile(): Promise<string> {
    const { container, router } = await openFile();
    const close = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Close');
    if (!close) throw new Error('the edit route rendered no viewer');
    await act(async () => close.click());
    return router.state.location.pathname;
}

test('closing a file in a readable folder goes to that folder', async () => {
    breadcrumb.data = [folder, file];
    expect(await closeFile()).toBe(`/fs/${OWNER}/mount-1/folder-1`);
});

test('closing a file shared on its own goes to Shared with me', async () => {
    breadcrumb.data = [file];
    expect(await closeFile()).toBe('/shared/with-me');
});

test('a file the viewer may not open offers to ask for access', async () => {
    pathInfo.data = undefined;
    pathInfo.isSuccess = false;
    pathInfo.isError = true;
    pathInfo.error = refusal(403, 'No read permission');
    const { container } = await openFile();
    expect(container.textContent).toContain('You need access');
});

test('a file still loading shows that it loads', async () => {
    pathInfo.data = undefined;
    pathInfo.isSuccess = false;
    const { container } = await openFile();
    expect(container.querySelector('main [aria-label="Loading"]')).not.toBeNull();
});

test('a file that is gone is not found, as the server answers no file rather than an error', async () => {
    pathInfo.data = null;
    const { container } = await openFile();
    expect(container.textContent).toContain('This file could not be found.');
});

test('a load that failed says why, and offers to try again', async () => {
    pathInfo.data = undefined;
    pathInfo.isSuccess = false;
    pathInfo.isError = true;
    pathInfo.error = refusal(500, 'The server is busy');
    pathInfo.refetch = mock(() => {});
    const { container } = await openFile();
    expect(container.textContent).toContain('The server is busy');
    const again = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Try again');
    await act(async () => again?.click());
    expect(pathInfo.refetch).toHaveBeenCalledTimes(1);
});

test('a file that is open stays open when a later read is refused', async () => {
    pathInfo.isSuccess = false;
    pathInfo.isError = true;
    pathInfo.error = refusal(403, 'No read permission');
    breadcrumb.data = [file];
    expect(await closeFile()).toBe('/shared/with-me');
});
