// The Drive details panel is a detail column: X and Esc close it. Its Location row shows the drive and the folders
// down to the item's parent, read from the parent's breadcrumb, the one the open folder reads, as a link to that
// folder. A plain click opens the folder the way a row does, and a modified click is the browser's. A sharee who can't
// read the folders above sees the owner as the drive, as plain text, and so does a visitor without a login, who sees
// no sharing section either, and on a lone file no X.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { getDriveItemUrl } from '@workspace/lib/api';
import { teamOwnerId } from '@workspace/lib/types';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_MIME_FOLDER } from '@workspace/lib/types/drive';
import { drivePath } from '../../drive-path';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const folder = (id: string, name: string, parentId: string | null, ownerId = 'owner-1', mountId = 'default') =>
    drivePath({ id, name, parentId, ownerId, mountId, type: 'folder', mimeType: DRIVE_MIME_FOLDER });

const TEAM_ID = 't1'.padEnd(32, '0');
const root = folder('root', 'Drive', null);
const projects = folder('projects', 'Projects', 'root');
const year = folder('year', '2026', 'projects');
const teamRoot = folder('team-root', 'Shared files', null, teamOwnerId(TEAM_ID), 'm1');

const plan = drivePath({ id: 'plan', name: 'plan.txt', mimeType: 'text/plain', parentId: 'year' });
const brief = drivePath({
    id: 'brief',
    name: 'brief.txt',
    mimeType: 'text/plain',
    parentId: 'team-root',
    ownerId: teamOwnerId(TEAM_ID),
    mountId: 'm1',
});
// Public, and a visitor's chain is cut at the public folder, which keeps the id of the private folder above it.
const holiday = folder('holiday', 'Holiday', 'hidden', 'alice');
const beach = drivePath({
    id: 'beach',
    name: 'beach.jpg',
    mimeType: 'image/jpeg',
    parentId: 'holiday',
    ownerId: 'alice',
});
const memo = drivePath({ id: 'memo', name: 'memo.txt', mimeType: 'text/plain', parentId: 'hidden', ownerId: 'alice' });

// The breadcrumb of each parent, or for a visitor of the item, as the server trims it for this viewer, and the ids the
// panel asked for.
const chains = new Map<string, DrivePath[]>([
    ['year', [root, projects, year]],
    ['team-root', [teamRoot]],
    ['hidden', []],
    ['memo', [memo]],
    ['beach', [holiday, beach]],
]);
const breadcrumbReads: (string | undefined)[] = [];

const session: { user: { id: string } | null } = { user: { id: 'owner-1' } };
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realDrive = { ...(await import('@workspace/lib/drive')) };
const realHome = { ...(await import('@workspace/lib/home')) };
const realPublic = { ...(await import('@workspace/lib/public')) };
const panelParts = [
    '../../../components/drive/drive-preview',
    '../../../components/drive/drive-access-list',
    '../../../components/drive/recent-activity',
    '../../../components/layout/toolbar/watch-toggle-button',
    '../../../components/drive/use-drive-file-action-runner',
];
const realParts = await Promise.all(panelParts.map(async (part) => ({ ...(await import(part)) })));
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session }));
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    usePathInfo: () => ({ isFetched: true }),
    useBreadcrumb: (_ownerId: string, _mountId: string, pathId: string | undefined) => {
        breadcrumbReads.push(pathId);
        return { data: pathId ? chains.get(pathId) : undefined, isError: false };
    },
}));
mock.module('@workspace/lib/home', () => ({
    ...realHome,
    useMyTeams: () => ({ data: [{ id: TEAM_ID, name: 'Design', mounts: [{ id: 'm1', name: 'Design files' }] }] }),
}));
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePerson: () => ({ displayName: 'Alice Example' }),
}));
// The rest of the panel reads the server; only the details are under test.
mock.module(panelParts[0], () => ({ ...realParts[0], DrivePreview: () => null }));
mock.module(panelParts[1], () => ({ ...realParts[1], DriveAccessList: () => null }));
mock.module(panelParts[2], () => ({ ...realParts[2], RecentActivity: () => null }));
mock.module(panelParts[3], () => ({ ...realParts[3], WatchToggleButton: () => null }));
mock.module(panelParts[4], () => ({
    ...realParts[4],
    useDriveFileActionRunner: () => ({ actions: [], run: () => {}, dialogs: null }),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/drive', () => realDrive);
    mock.module('@workspace/lib/home', () => realHome);
    mock.module('@workspace/lib/public', () => realPublic);
    panelParts.forEach((part, index) => {
        mock.module(part, () => realParts[index]);
    });
});

const { act, createElement } = await import('react');
const { DRIVE_CAPABILITIES } = await import('../../../components/drive/drive-capabilities');
const { DriveDetail } = await import('../../../components/drive/drive-detail');

const onClose = mock(() => {});
let unmount = async () => {};
afterEach(async () => {
    await unmount();
    breadcrumbReads.length = 0;
    runs.length = 0;
    onClose.mockClear();
});

// The actions the panel ran, by id and the items' ids.
const runs: string[] = [];
const actions = {
    capabilities: DRIVE_CAPABILITIES.readOnly,
    actionsFor: () => [],
    run: (id: string, items: readonly DrivePath[]) => {
        runs.push(`${id} ${items.map((item) => item.id).join(',')}`);
    },
    onCreateEigenDoc: {},
    dialogs: null,
};

async function location(path: DrivePath): Promise<Element> {
    ({ unmount } = await renderInDocument(createElement(DriveDetail, { path, siblings: [path], actions, onClose })));
    const label = [...document.querySelectorAll('dt')].find((dt) => dt.textContent === 'Location');
    if (!label?.nextElementSibling) throw new Error('no Location row');
    return label.nextElementSibling;
}

test('a file two folders deep shows the drive and both folders, as a link to its parent', async () => {
    const value = await location(plan);
    expect(new Set(breadcrumbReads)).toEqual(new Set(['year']));
    expect(value.textContent).toBe('Drive › Projects › 2026');
    expect(value.querySelector('a')?.getAttribute('href')).toBe(getDriveItemUrl(year) ?? null);
});

test('a plain click on the location opens the folder in the view, and a cmd-click leaves it to the browser', async () => {
    const link = (await location(plan)).querySelector('a');
    if (!link) throw new Error('no link');
    const plain = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(plain);
    const withCommand = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true });
    link.dispatchEvent(withCommand);
    expect(runs).toEqual(['open year']);
    expect([plain.defaultPrevented, withCommand.defaultPrevented]).toEqual([true, false]);
});

test('a file at the root of a team drive shows the drive by its sidebar name', async () => {
    const value = await location(brief);
    expect(value.textContent).toBe('Design files');
    expect(value.querySelector('a')?.getAttribute('href')).toBe(getDriveItemUrl(teamRoot) ?? null);
});

test('a file shared without its folders shows its owner as the drive, and no link', async () => {
    const value = await location(memo);
    expect(value.textContent).toBe('Alice Example');
    expect(value.querySelector('a')).toBeNull();
});

test('a visitor sees the public folder below its owner, and no sharing section', async () => {
    session.user = null;
    const value = await location(beach);
    expect(value.textContent).toBe('Alice Example › Holiday');
    expect([...document.querySelectorAll('h3')].map((label) => label.textContent)).toEqual(['Details']);
    session.user = { id: 'owner-1' };
});

// The server refuses a visitor the private folder around the file, so the panel never asks for it.
test('a visitor on a lone public file sees its owner, and nothing asks for the folder around it', async () => {
    session.user = null;
    const value = await location(memo);
    expect(value.textContent).toBe('Alice Example');
    expect(new Set(breadcrumbReads)).toEqual(new Set(['memo']));
    session.user = { id: 'owner-1' };
});

test('X and Esc close the panel', async () => {
    ({ unmount } = await renderInDocument(
        createElement(DriveDetail, { path: plan, siblings: [plan], actions, onClose }),
    ));
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.click());
    await act(async () => {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(2);
});

test('a lone file with nothing to close back to draws no X and ignores Esc', async () => {
    ({ unmount } = await renderInDocument(createElement(DriveDetail, { path: plan, siblings: [plan], actions })));
    expect(document.querySelector('button[aria-label="Close"]')).toBeNull();
    await act(async () => {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onClose).not.toHaveBeenCalled();
});
