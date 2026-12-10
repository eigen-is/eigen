// "root" in a Drive URL names the root of the URL's own owner and mount. The page asks for the root and for its
// listing at once, and once both are in, the listing waits under the root's id for the page to move there, so that
// page fetches nothing again and the alias leaves no second copy of the folder behind.
import { beforeEach, describe, expect, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { DrivePath } from '../../../../types/drive';
import { installHappyDom } from '../../../happy-dom';
import { waitUntil } from '../../../wait-until';

installHappyDom();

// biome-ignore lint/suspicious/noExplicitAny: test-only globalThis injection
const g = globalThis as any;

const OWNER = 'team_t1';
const MOUNT = 'm2';

const path = (id: string, parentId: string | null): DrivePath => ({
    id,
    name: id,
    mountId: MOUNT,
    type: 'folder',
    parentId,
    ownerId: OWNER,
    mimeType: 'application/x-folder',
    size: 0,
    hash: null,
    thumbnail: null,
    acl: null,
    visibility: 'private',
    sharingRestricted: false,
    details: null,
    trashedAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
});

const ROOT = path('r2', null);
const LISTING = [path('child', ROOT.id)];

// Each request waits until the test opens the gate, so the test sees which requests run side by side.
const server: { requested: string[]; open: () => void; gate: Promise<void> } = {
    requested: [],
    open: () => {},
    gate: Promise.resolve(),
};

beforeEach(() => {
    server.requested = [];
    server.gate = new Promise((resolve) => {
        server.open = resolve;
    });
    g.fetch = async (input: string | URL | Request) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        server.requested.push(url.pathname);
        await server.gate;
        return Response.json(url.pathname.includes('/folder/') ? LISTING : ROOT);
    };
});

// The folder page as far as the alias goes: its listing, and the alias that moves it to the root's id.
async function mountPage(pathId: string) {
    const { act, createElement } = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { QueryClientProvider } = await import('@tanstack/react-query');
    const { driveKeys, useFolderContent, useRootAlias } = await import('../../../../core/drive');

    const page: { pathId: string; movedTo: DrivePath | null } = { pathId, movedTo: null };
    function Page() {
        useFolderContent(OWNER, MOUNT, page.pathId);
        useRootAlias(OWNER, MOUNT, page.pathId, (root) => {
            page.movedTo = root;
        });
        return null;
    }
    const root = createRoot(document.createElement('div'));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const render = () =>
        act(async () => {
            root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(Page, null)));
        });
    await render();
    return {
        page,
        queryClient,
        folderKey: (id: string) => driveKeys.folder(OWNER, MOUNT, id),
        moveTo: async (id: string) => {
            page.pathId = id;
            await render();
        },
        unmount: () => act(() => root.unmount()),
    };
}

describe('useRootAlias', () => {
    test("asks for the root of the URL's owner and mount and its listing side by side", async () => {
        const { page, unmount } = await mountPage('root');

        await waitUntil(() => server.requested.length === 2, 'both requests before either answers');
        expect(server.requested.sort()).toEqual([
            `/drive/${OWNER}/${MOUNT}/folder/root`,
            `/drive/${OWNER}/${MOUNT}/root`,
        ]);

        server.open();
        await waitUntil(() => page.movedTo !== null, 'the move to the root');
        expect(page.movedTo?.id).toBe(ROOT.id);
        await unmount();
    });

    test("the root's own page shows the listing without a fetch, and the alias keeps no copy", async () => {
        const { page, queryClient, folderKey, moveTo, unmount } = await mountPage('root');
        server.open();
        await waitUntil(() => page.movedTo !== null, 'the move to the root');

        await moveTo(ROOT.id);
        await waitUntil(() => queryClient.getQueryData(folderKey('root')) === undefined, 'the alias entry to go');
        expect(queryClient.getQueryData(folderKey(ROOT.id))).toEqual(LISTING);
        expect(server.requested).not.toContain(`/drive/${OWNER}/${MOUNT}/folder/${ROOT.id}`);
        await unmount();
    });

    test('a real folder id asks for no root', async () => {
        const { unmount } = await mountPage('f1');
        server.open();
        await waitUntil(() => server.requested.length === 1, 'the listing');
        expect(server.requested).toEqual([`/drive/${OWNER}/${MOUNT}/folder/f1`]);
        await unmount();
    });
});
