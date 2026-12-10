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

type Gate = { opened: Promise<void>; open: () => void };
function gate(): Gate {
    const g: Gate = { opened: Promise.resolve(), open: () => {} };
    g.opened = new Promise((resolve) => {
        g.open = resolve;
    });
    return g;
}

// Each request waits until the test opens its gate, so the test sees which requests run side by side and which
// answers first. rootLookup and listingLookup answer the two requests, when a test needs one to fail.
const server = {
    requested: [] as string[],
    listing: gate(),
    root: gate(),
    rootLookup: (): Response => Response.json(ROOT),
    listingLookup: (): Response => Response.json(LISTING),
    open: () => {
        server.listing.open();
        server.root.open();
    },
};

beforeEach(() => {
    server.requested = [];
    server.listing = gate();
    server.root = gate();
    server.rootLookup = () => Response.json(ROOT);
    server.listingLookup = () => Response.json(LISTING);
    g.fetch = async (input: string | URL | Request) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        server.requested.push(url.pathname);
        if (url.pathname.includes('/folder/')) {
            await server.listing.opened;
            return server.listingLookup();
        }
        await server.root.opened;
        return server.rootLookup();
    };
});

// The folder page as far as the alias goes: the alias that moves it to the root's id, else the folder's listing.
async function mountPage(
    pathId: string,
    seed?: (queryClient: QueryClient, folderKey: (id: string) => readonly string[]) => void,
) {
    const { act, createElement } = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { QueryClientProvider } = await import('@tanstack/react-query');
    const { driveKeys, useFolderContent, useRootAlias } = await import('../../../../core/drive');

    const page: { pathId: string; movedTo: DrivePath | null; error: Error | null } = {
        pathId,
        movedTo: null,
        error: null,
    };
    function Alias() {
        page.error = useRootAlias(OWNER, MOUNT, (root) => {
            page.movedTo = root;
        });
        return null;
    }
    function Folder() {
        useFolderContent(OWNER, MOUNT, page.pathId);
        return null;
    }
    const Page = () => (page.pathId === 'root' ? createElement(Alias) : createElement(Folder));
    const root = createRoot(document.createElement('div'));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const folderKey = (id: string) => driveKeys.folder(OWNER, MOUNT, id);
    seed?.(queryClient, folderKey);
    const render = () =>
        act(async () => {
            root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(Page, null)));
        });
    await render();
    return {
        page,
        queryClient,
        folderKey,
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

    test("a failed root lookup is the page's error, though the listing came in", async () => {
        server.rootLookup = () => Response.json({ message: 'Mount m2 has no root folder' }, { status: 500 });
        const { page, unmount } = await mountPage('root');
        server.open();
        await waitUntil(() => page.error instanceof Error, 'the error');
        expect(page.movedTo).toBeNull();
        await unmount();
    });

    // A drive event names the root by its id, so one that came while the alias was asked for found nothing to
    // stale: the copy keeps the listing's own age rather than a fresh one.
    test("the copy under the root's id keeps the age of the listing", async () => {
        const { page, queryClient, folderKey, unmount } = await mountPage('root');
        server.listing.open();
        await waitUntil(() => queryClient.getQueryData(folderKey('root')) !== undefined, 'the listing');
        await new Promise((resolve) => setTimeout(resolve, 20));
        server.root.open();
        await waitUntil(() => page.movedTo !== null, 'the move to the root');

        const listedAt = queryClient.getQueryState(folderKey('root'))?.dataUpdatedAt;
        expect(queryClient.getQueryState(folderKey(ROOT.id))?.dataUpdatedAt).toBe(listedAt ?? -1);
        await unmount();
    });

    test("a newer listing under the root's id is kept", async () => {
        const newer = [path('fresh', ROOT.id)];
        const { page, queryClient, folderKey, unmount } = await mountPage('root', (client, key) =>
            client.setQueryData(key(ROOT.id), newer, { updatedAt: Date.now() + 60_000 }),
        );
        server.open();
        await waitUntil(() => page.movedTo !== null, 'the move to the root');
        await waitUntil(() => queryClient.getQueryData(folderKey('root')) !== undefined, 'the listing');
        expect(queryClient.getQueryData(folderKey(ROOT.id))).toEqual(newer);
        await unmount();
    });

    test("a failed listing is the page's error, though the root came in", async () => {
        server.listingLookup = () => Response.json({ message: 'No read permission' }, { status: 403 });
        const { page, unmount } = await mountPage('root');
        server.open();
        await waitUntil(() => page.error instanceof Error, 'the error');
        await unmount();
    });
});
