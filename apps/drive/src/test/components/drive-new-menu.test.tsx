// The New button of Drive's sidebar: greyed out only in a folder the viewer may not write in. Before the folder or the
// viewer's access to it is known, the button opens its menu, whose rows are greyed until New has a folder to create in.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import type { DrivePath } from '@workspace/lib/types/drive';
import { drivePath } from '@workspace/ui/test/drive-path';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

const window = installHappyDom();
window.happyDOM.setViewport({ width: 1440, height: 900 });

const ME = 'newmenuviewer'.padEnd(32, '0');
const SHARER = 'new-menu-sharer';
const TEAM = 'team_newmenuteam';

// The page's data, stubbed: one object per hook, so the effects that depend on them settle.
const session = { user: { id: ME, email: 'me@test.eigen.is', name: 'Me' } };
const root = {
    data: drivePath({ id: 'my-root', ownerId: ME, name: 'My Drive', type: 'folder', mimeType: 'inode/directory' }),
};
const teamRoot = {
    data: drivePath({ id: 'team-root', ownerId: TEAM, name: 'Team', type: 'folder', mimeType: 'inode/directory' }),
};
// Whether the team's root has loaded; until then its query has no data, as while the alias resolves or after it failed.
const teamRootLoaded = { value: false };
const sharedFolder = {
    data: drivePath({ id: 'shared', ownerId: SHARER, name: 'Shared', type: 'folder', mimeType: 'inode/directory' }),
    isLoading: false,
};
const sharedFolderLoaded = { value: true };
const folderContent = { data: [], isLoading: false, error: null };
// Undefined until the server has said.
const permissions: { canWrite: boolean | undefined } = { canWrite: false };
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realDrive = { ...(await import('@workspace/lib/drive')) };
const realUiDrive = { ...(await import('@workspace/ui/components/drive')) };
// The folder New uploads into, as the menu hands it to the upload hook.
const uploads: { target: DrivePath | null } = { target: null };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session, useIsGuest: () => false }));
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    useRootFolder: (ownerId: string) =>
        ownerId !== TEAM ? root : teamRootLoaded.value ? teamRoot : { data: undefined },
    useFolderContent: () => folderContent,
    // The alias page moves to the team root's id once it loads, and the menu then reads that path.
    usePathInfo: (_ownerId: string, _mountId: string, pathId?: string) =>
        pathId === 'team-root' ? teamRoot : sharedFolderLoaded.value ? sharedFolder : { data: undefined },
    useCanWriteFolder: (ownerId: string) => ownerId === ME || ownerId === TEAM || permissions.canWrite,
}));
mock.module('@workspace/ui/components/drive', () => ({
    ...realUiDrive,
    useDriveUploadFiles: (folder: DrivePath | null, onAfterAction?: () => void) => {
        uploads.target = folder;
        return realUiDrive.useDriveUploadFiles(folder, onAfterAction);
    },
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/drive', () => realDrive);
    mock.module('@workspace/ui/components/drive', () => realUiDrive);
});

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
    sharedFolderLoaded.value = true;
    await unmount();
});

async function newButton(
    ownerId: string,
    canWrite: boolean | undefined,
    pathId: string = 'shared',
): Promise<HTMLButtonElement | undefined> {
    permissions.canWrite = canWrite;
    const router = createRouter({
        routeTree,
        history: createMemoryHistory({ initialEntries: [`/fs/${ownerId}/default/${pathId}`] }),
        context: { auth },
    });
    await router.load();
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
    return [...rendered.container.querySelectorAll('button')].find((button) => button.textContent === 'New');
}

// Opens the menu, and tells of each row whether it is greyed.
async function greyedRows(button: HTMLButtonElement | undefined): Promise<boolean[]> {
    await act(async () => {
        button?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    return [...document.querySelectorAll('[role="menuitem"]')].map((row) => row.hasAttribute('data-disabled'));
}

test.each([
    ['the folder is unknown', false, true],
    ["the viewer's access is unknown", true, undefined],
])('while %s, New opens its menu with every row greyed', async (_what, folderLoaded, canWrite) => {
    sharedFolderLoaded.value = folderLoaded;
    const button = await newButton(SHARER, canWrite);
    expect(button?.disabled).toBe(false);
    const rows = await greyedRows(button);
    expect(rows).toContain(true);
    expect(rows).not.toContain(false);
});

test('New is greyed out in a folder shared to view only', async () => {
    expect((await newButton(SHARER, false))?.disabled).toBe(true);
});

test('New stays in a shared folder the viewer may edit, and its rows work', async () => {
    const button = await newButton(SHARER, true);
    expect(button?.disabled).toBe(false);
    const rows = await greyedRows(button);
    expect(rows).toContain(false);
    expect(rows).not.toContain(true);
});

test("New stays in the viewer's own folder", async () => {
    expect((await newButton(ME, false))?.disabled).toBe(false);
});

test("New on a team's root alias waits for the team's root, and never targets the viewer's own", async () => {
    teamRootLoaded.value = false;
    expect(await greyedRows(await newButton(TEAM, false, 'root'))).not.toContain(false);
    expect(uploads.target?.ownerId).not.toBe(ME);
    await unmount();

    teamRootLoaded.value = true;
    expect((await newButton(TEAM, false, 'root'))?.disabled).toBe(false);
    expect(uploads.target?.id).toBe('team-root');
});
