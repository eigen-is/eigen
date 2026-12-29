// The Drive details panel is a detail column: X and Esc close it. Its Location row shows the drive and the folders
// down to the item's parent, read from the parent's breadcrumb, the one the open folder reads, as a link to that
// folder. A plain click opens the folder the way a row does, and a modified click is the browser's. A sharee who can't
// read the folders above sees the owner as the drive, as plain text, and so does a visitor without a login, who sees
// no sharing section either, and on a lone file no X.
import { afterAll, afterEach, expect, mock, spyOn, test } from 'bun:test';
import { getDriveItemUrl } from '@workspace/lib/api';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { teamOwnerId } from '@workspace/lib/types';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_MIME_FOLDER } from '@workspace/lib/types/drive';
import type { DriveAction } from '@workspace/lib/types/drive-actions';
import { UserRoundPlus } from 'lucide-react';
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
// The sharing list asks the server for the same chain.
const answerChain = async (id: string) => Response.json(chains.get(id));
let chainAnswer = answerChain;
const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
        async (input: RequestInfo | URL) => {
            const url = input instanceof Request ? input.url : String(input);
            const id = url.match(/path\/([^/]+)\/breadcrumb/)?.[1];
            return id ? chainAnswer(id) : Response.json([]);
        },
        { preconnect: fetch.preconnect },
    ),
);
let isAnswered = true;
const breadcrumbReads: (string | undefined)[] = [];

const session: { user: { id: string } | null } = { user: { id: 'owner-1' } };
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realDrive = { ...(await import('@workspace/lib/drive')) };
const realHome = { ...(await import('@workspace/lib/home')) };
const realPublic = { ...(await import('@workspace/lib/public')) };
const panelParts = [
    '../../../components/drive/drive-preview',
    '../../../components/drive/recent-activity',
    '../../../components/layout/toolbar/watch-toggle-button',
    '../../../components/drive/use-drive-file-action-runner',
];
const realParts = await Promise.all(panelParts.map(async (part) => ({ ...(await import(part)) })));
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session }));
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    usePathInfo: () => ({ isFetched: isAnswered }),
    useBreadcrumb: (...asked: Parameters<typeof realDrive.useBreadcrumb>) => {
        breadcrumbReads.push(asked[2]);
        return realDrive.useBreadcrumb(...asked);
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
// The rest of the panel reads the server; only the details and the sharing are under test.
mock.module(panelParts[0], () => ({ ...realParts[0], DrivePreview: () => null }));
mock.module(panelParts[1], () => ({ ...realParts[1], RecentActivity: () => null }));
mock.module(panelParts[2], () => ({
    ...realParts[2],
    WatchToggleButton: () => createElement('button', { 'aria-label': 'Watch' }),
}));
mock.module(panelParts[3], () => ({
    ...realParts[3],
    useDriveFileActionRunner: () => ({ actions: [], run: () => {}, dialogs: null }),
}));
afterAll(() => {
    fetchSpy.mockRestore();
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/drive', () => realDrive);
    mock.module('@workspace/lib/home', () => realHome);
    mock.module('@workspace/lib/public', () => realPublic);
    panelParts.forEach((part, index) => {
        mock.module(part, () => realParts[index]);
    });
});

const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { act, createElement } = await import('react');
const { DRIVE_CAPABILITIES } = await import('../../../components/drive/drive-capabilities');
const { DriveDetail } = await import('../../../components/drive/drive-detail');

const onClose = mock(() => {});
let unmount = async () => {};
afterEach(async () => {
    await unmount();
    isAnswered = true;
    chainAnswer = answerChain;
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

const share: DriveAction = {
    id: 'share',
    label: 'Share',
    icon: UserRoundPlus,
    group: 'collaborate',
    applies: () => true,
};

async function location(path: DrivePath): Promise<Element> {
    ({ unmount } = await renderInDocument(createElement(DriveDetail, { path, siblings: [path], actions, onClose })));
    const label = [...document.querySelectorAll('dt')].find((dt) => dt.textContent === 'Location');
    const value = label?.nextElementSibling;
    if (!value) throw new Error('no Location row');
    await waitUntil(() => value.textContent !== '', 'the folders above');
    return value;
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

test('the bell stands just left of Share in the bar, as in a document', async () => {
    const withShare = { ...actions, actionsFor: () => [share] };
    ({ unmount } = await renderInDocument(
        createElement(DriveDetail, { path: plan, siblings: [plan], actions: withShare, onClose }),
    ));
    const names = [...document.querySelectorAll('button[aria-label]')].map((button) =>
        button.getAttribute('aria-label'),
    );
    expect(names.slice(0, 4)).toEqual(['Watch', 'Share', 'More actions', 'Close']);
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

const generalAccess = () =>
    [...document.querySelectorAll('h4')].find((title) => title.textContent === 'General access')?.parentElement
        ?.textContent;

const NOTHING = 'General access';
const RESTRICTED = 'General accessRestrictedOnly people with access';
const inPublic = { ...plan, parentId: 'public' };

async function openSharing(path: DrivePath) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const panel = createElement(DriveDetail, { path, siblings: [path], actions, onClose });
    ({ unmount } = await renderInDocument(createElement(QueryClientProvider, { client }, panel)));
}

test('General access names the folder that opens the file', async () => {
    chains.set('public', [root, { ...projects, id: 'public', visibility: 'link' }]);
    await openSharing(inPublic);
    await waitUntil(() => generalAccess() !== NOTHING, 'the folders above');
    expect(generalAccess()).toBe(
        'General accessAnyone with the linkNo sign-in needed · (inherited from /Projects)Viewer',
    );
});

test('General access claims nothing before the item has answered, nor while its folders load', async () => {
    isAnswered = false;
    await openSharing(inPublic);
    expect(generalAccess()).toBe(NOTHING);
    await unmount();

    isAnswered = true;
    chainAnswer = () => new Promise(() => {});
    await openSharing(inPublic);
    expect(generalAccess()).toBe(NOTHING);
});

test('General access says so when the folders above fail to load', async () => {
    chainAnswer = async () => Response.json('broken', { status: 500 });
    await openSharing(inPublic);
    await waitUntil(() => generalAccess() !== NOTHING, 'the failed folders');
    expect(generalAccess()).toBe('General accessRestrictedCould not load what the folders above give');
});

test('a file shared without its folder, and an item with no folder above it, read Restricted', async () => {
    for (const path of [memo, root]) {
        await openSharing(path);
        await waitUntil(() => generalAccess() !== NOTHING, 'the folders above');
        expect(generalAccess()).toBe(RESTRICTED);
        await unmount();
    }
});
