// What a row of a Drive listing opens, through the layout and the route wiring together. The full-screen preview pages
// through the files in the order the list draws them, not the server's, whether a second click, Space or the row
// menu's Open opened it. On a phone the first tap opens a folder or a document, and a file's details. No test signs in,
// so the viewer is a visitor.
import { afterAll, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { present } from '@workspace/lib/test/present';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_MIME_FOLDER } from '@workspace/lib/types/drive';
import type { FileSubject } from '@workspace/lib/types/file-subject';
import { contextMenuEvent } from '../../context-menu-event';
import { drivePath } from '../../drive-path';
import { installHappyDom } from '../../happy-dom';
import { rowLabel } from '../../menu-rows';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(async () => Response.json([]), { preconnect: fetch.preconnect }),
);
// happy-dom lays nothing out, and the virtualizer draws no row in a scroller 0 px tall. Its windows share one
// HTMLElement class, so afterAll puts the getter back.
const elementPrototype = HTMLElement.prototype;
const clientHeight = Object.getOwnPropertyDescriptor(elementPrototype, 'clientHeight');
Object.defineProperty(elementPrototype, 'clientHeight', { configurable: true, get: () => 600 });

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realApi = { ...(await import('@workspace/lib/api')) };
const realDrive = { ...(await import('@workspace/lib/drive')) };
const realDetail = { ...(await import('../../../components/drive/drive-detail')) };
const byName = { mode: 'list', sortKey: 'name', sortDir: 'asc', setMode: () => {}, setSort: () => {} };
const openDocument = mock((_path: DrivePath) => {});
mock.module('@workspace/lib/api', () => ({ ...realApi, openDocument }));
mock.module('@workspace/lib/drive', () => ({ ...realDrive, useDriveViewPreferences: () => byName }));
mock.module('../../../components/drive/drive-detail', () => ({
    ...realDetail,
    DriveDetail: ({ path }: { path: DrivePath }) => <p data-detail>{path.name}</p>,
}));
afterAll(() => {
    fetchSpy.mockRestore();
    if (clientHeight) Object.defineProperty(elementPrototype, 'clientHeight', clientHeight);
    mock.module('@workspace/lib/api', () => realApi);
    mock.module('@workspace/lib/drive', () => realDrive);
    mock.module('../../../components/drive/drive-detail', () => realDetail);
});

const { act, useState } = await import('react');
const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { AuthProvider } = await import('@workspace/lib/auth');
const { DRIVE_CAPABILITIES } = await import('../../../components/drive/drive-capabilities');
const { DriveLayout } = await import('../../../components/drive/drive-layout');
const { useDriveListRoute } = await import('../../../components/drive/use-drive-list-route');
const { CommandPaletteProvider } = await import(
    '../../../components/layout/app/command-palette/command-palette-provider'
);
const { LayoutContext, useLayout } = await import('../../../components/layout/app/layout-context');
const { PreviewContext } = await import('../../../components/preview-provider/preview-context');
const { UploadProvider } = await import('../../../components/upload-provider/upload-provider');

const zip = (name: string) => drivePath({ id: name, name, mimeType: 'application/zip' });
const folder = drivePath({ id: 'Plans', name: 'Plans', type: 'folder', mimeType: DRIVE_MIME_FOLDER });
const report = drivePath({ id: 'Report', name: 'Report', type: 'doc', mimeType: 'application/eigendoc' });
const note = drivePath({ id: 'note.txt', name: 'note.txt', mimeType: 'text/plain' });
const SERVER_ORDER = [zip('c.zip'), zip('a.zip'), folder, note, report, zip('b.zip')];
const LIST_ORDER = ['Plans', 'a.zip', 'b.zip', 'c.zip', 'note.txt', 'Report'];

const openPreview = mock((_subject: FileSubject, _siblings?: FileSubject[]) => {});
const onOpenFolder = mock((_path: DrivePath) => {});
const preview = { openPreview, updatePreview: () => {}, closePreview: () => {}, isPreviewOpen: false };
beforeEach(() => {
    openPreview.mockClear();
    onOpenFolder.mockClear();
    openDocument.mockClear();
});

function Listing() {
    const [pid, setPid] = useState<string>();
    const handlers = useDriveListRoute({
        capabilities: DRIVE_CAPABILITIES.readOnly,
        onOpenFolder,
        pid,
        setSelectedItem: (path) => setPid(path?.id),
    });
    return (
        <DriveLayout
            {...handlers}
            pid={pid}
            ownerId="owner-1"
            mountId="default"
            folderContents={SERVER_ORDER}
            isLoading={false}
            error={null}
            capabilities={DRIVE_CAPABILITIES.readOnly}
        />
    );
}

function Page({ isMobile }: { isMobile: boolean }) {
    const layout = useLayout();
    return (
        <LayoutContext.Provider value={{ ...layout, isMobile }}>
            <Listing />
        </LayoutContext.Provider>
    );
}

async function open({ isMobile = false } = {}) {
    const router = createRouter({
        routeTree: createRootRoute({ component: () => <Page isMobile={isMobile} /> }),
        history: createMemoryHistory(),
    });
    await router.load();
    await renderInDocument(
        <AuthProvider>
            <UploadProvider>
                <PreviewContext.Provider value={preview}>
                    <CommandPaletteProvider>
                        <RouterProvider router={router} />
                    </CommandPaletteProvider>
                </PreviewContext.Provider>
            </UploadProvider>
        </AuthProvider>,
    );
}

const rowOf = (name: string) =>
    present(
        [...document.querySelectorAll('[role="row"].eigen-list-item')].find((row) => row.textContent?.includes(name)),
        `the row of ${name}`,
    );

const detail = () => document.querySelector('[data-detail]')?.textContent;

const click = (name: string) =>
    act(async () => {
        rowOf(name).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });

// Each preview opened: its file, then the files it pages through.
const previews = () =>
    openPreview.mock.calls.map(([subject, siblings]) => [
        subject.drive?.name,
        siblings?.map((sibling) => sibling.drive?.name),
    ]);

test('a second click on a row previews its file among the others in the order of the list', async () => {
    await open();
    await click('b.zip');
    expect(previews()).toEqual([]);
    await click('b.zip');
    expect(previews()).toEqual([['b.zip', LIST_ORDER]]);
});

// The menu offers Open on what has a page of its own, and only for a visitor does a text file there open in the preview.
test("a visitor's Open on a text file previews it among the others in the order of the list", async () => {
    await open();
    await act(async () => {
        rowOf('note.txt').dispatchEvent(contextMenuEvent('right-click'));
    });
    const menuRow = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (row) => rowLabel(row) === 'Open',
    );
    await act(async () => present(menuRow, 'the Open row').click());
    expect(previews()).toEqual([['note.txt', LIST_ORDER]]);
});

test('Space previews a file or a document among the others in the order of the list, and never a folder', async () => {
    await open();
    for (const name of ['Plans', 'b.zip', 'Report']) {
        await click(name);
        await act(async () => {
            rowOf(name).dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
        });
    }
    expect(previews()).toEqual([
        ['b.zip', LIST_ORDER],
        ['Report', LIST_ORDER],
    ]);
});

test('on a phone a tapped folder or document opens, and a tapped file opens its details', async () => {
    await open({ isMobile: true });
    await click('Plans');
    expect(onOpenFolder.mock.calls).toEqual([[folder]]);
    await click('Report');
    expect(openDocument.mock.calls).toEqual([[report]]);
    expect(detail()).toBeUndefined();
    await click('b.zip');
    expect(detail()).toBe('b.zip');
    expect(previews()).toEqual([]);
});
