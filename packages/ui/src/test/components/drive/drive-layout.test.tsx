// Which item a Drive listing's detail column shows: the open row at once, before the item's own answer is there, and
// that answer once it is, in the same column. Another item gets a column of its own. A folder shows only its own rows,
// and a feed also an item its link names but it doesn't list.
import { afterAll, expect, mock, test } from 'bun:test';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_MIME_FOLDER } from '@workspace/lib/types/drive';
import { drivePath } from '../../drive-path';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const folder = drivePath({ id: 'folder', name: 'Projects', type: 'folder', mimeType: DRIVE_MIME_FOLDER });
const row = drivePath({ id: 'plan', name: 'plan.txt', mimeType: 'text/plain' });
const answer = drivePath({ ...row, name: 'renamed.txt' });
const nextRow = drivePath({ id: 'report', name: 'report.txt', mimeType: 'text/plain' });
const elsewhere = drivePath({ id: 'memo', name: 'memo.txt', mimeType: 'text/plain' });

const realDrive = { ...(await import('@workspace/lib/drive')) };
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    useDriveViewPreferences: () => ({ mode: 'list', sortKey: 'name', sortDir: 'asc' }),
}));
const parts = [
    '../../../components/drive/drive-action-runner',
    '../../../components/drive/drive-list',
    '../../../components/drive/drive-detail',
];
const realParts = await Promise.all(parts.map(async (part) => ({ ...(await import(part)) })));
// Only the choice of the item is under test, not what the list and the detail draw.
mock.module(parts[0], () => ({ ...realParts[0], useDriveActionRunner: () => ({ dialogs: null }) }));
mock.module(parts[1], () => ({ ...realParts[1], DriveList: () => null, DriveListToolbar: () => null }));
mock.module(parts[2], () => ({
    ...realParts[2],
    DriveDetail: ({ path }: { path: DrivePath }) => <p data-detail>{path.name}</p>,
}));
afterAll(() => {
    mock.module('@workspace/lib/drive', () => realDrive);
    parts.forEach((part, index) => {
        mock.module(part, () => realParts[index]);
    });
});

const { act, useState } = await import('react');
const { DRIVE_CAPABILITIES } = await import('../../../components/drive/drive-capabilities');
const { DriveLayout } = await import('../../../components/drive/drive-layout');
const { LayoutContext, useLayout } = await import('../../../components/layout/app/layout-context');

type Opened = { pid?: string; selectedPath?: DrivePath; currentPath?: DrivePath };

function Page({ opened, isMobile = false }: { opened: Opened; isMobile?: boolean }) {
    const layout = useLayout();
    return (
        <LayoutContext.Provider value={{ ...layout, isMobile }}>
            <DriveLayout
                {...opened}
                ownerId="owner-1"
                mountId="default"
                folderContents={[row, nextRow]}
                isLoading={false}
                error={null}
                onRowSelect={() => {}}
                onRowActivate={() => {}}
                capabilities={DRIVE_CAPABILITIES.readOnly}
            />
        </LayoutContext.Provider>
    );
}

const detail = () => document.querySelector('[data-detail]');

async function shownDetail(isMobile: boolean, opened: Opened): Promise<string | undefined> {
    await renderInDocument(<Page opened={opened} isMobile={isMobile} />);
    return detail()?.textContent ?? undefined;
}

test.each<[string, Opened, string | undefined]>([
    ['the open row before its answer is there', { pid: 'plan', currentPath: folder }, 'plan.txt'],
    ["the open row's answer once it is there", { pid: 'plan', selectedPath: answer }, 'renamed.txt'],
    ['in a feed, an item it does not list', { pid: 'memo', selectedPath: elsewhere }, 'memo.txt'],
    ['nothing for an item nobody found', { pid: 'gone' }, undefined],
    ['nothing with no row open', { currentPath: folder }, undefined],
])('the detail shows %s', async (_, opened, name) => {
    expect(await shownDetail(false, opened)).toBe(name);
});

test('a file moved out of the folder closes its detail', async () => {
    expect(await shownDetail(false, { pid: 'memo', selectedPath: elsewhere, currentPath: folder })).toBeUndefined();
});

test('a tapped row opens at once on a phone', async () => {
    expect(await shownDetail(true, { pid: 'plan', currentPath: folder })).toBe('plan.txt');
});

test("another item opens at the top of a column of its own, and an item's answer keeps the one it has", async () => {
    let open = (_opened: Opened) => {};
    function Browsing() {
        const [opened, setOpened] = useState<Opened>({ pid: 'plan', currentPath: folder });
        open = setOpened;
        return <Page opened={opened} />;
    }
    await renderInDocument(<Browsing />);
    const column = detail();
    await act(async () => open({ pid: 'plan', selectedPath: answer, currentPath: folder }));
    expect(detail() === column).toBe(true);
    await act(async () => open({ pid: 'report', currentPath: folder }));
    expect(detail()?.textContent).toBe('report.txt');
    expect(detail() === column).toBe(false);
});
