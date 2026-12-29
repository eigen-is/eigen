// What a renderer reads to swap its loader for the missing look: a name that cannot resolve reads missing, one that may
// still be uploading doesn't. A comment thread reads missing the same way. And which URL a small copy of a picture, such
// as a tile in the Slides rail, draws. For a picture on its way: how long a tab looks for it, what the uploading tab draws,
// and that only a listing without the file takes it out of the document.
import { afterEach, beforeEach, describe, expect, jest, mock, spyOn, test } from 'bun:test';
import type { DrivePath } from '../../../types/drive';
import { newMediaName } from '../../../validation';
import { answerUploads } from '../../answered-upload';
import { installHappyDom } from '../../happy-dom';
import { renderHook } from '../../render-hook';
import { waitUntil } from '../../wait-until';

// react-dom needs a DOM to render the provider into, and react-query polls only where it finds a window as it loads.
installHappyDom();

const { act, useState } = await import('react');
const { QueryClient } = await import('@tanstack/react-query');
const { driveKeys } = await import('../../../core/drive/hooks/keys');
const { MediaResolverProvider, useMediaResolver } = await import('../../../core/drive/media-resolver');

afterEach(() => {
    mock.restore();
});

// A document without a media folder: nothing it names can resolve, and nothing is fetched.
async function resolverWithoutMediaFolder() {
    return renderHook(useMediaResolver, new QueryClient(), (children) => (
        <MediaResolverProvider ownerId="owner-1" mountId="m1" mediaFolderId={null} chatFolderId={null}>
            {children}
        </MediaResolverProvider>
    ));
}

describe('isMediaMissing', () => {
    test('a document with no media folder reads every picture missing', async () => {
        const { latest, unmount } = await resolverWithoutMediaFolder();
        expect(latest.isMediaMissing('photo.png')).toBe(true);
        await unmount();
    });
});

describe('isChatMissing', () => {
    test('a thread the listing lacks reads missing once the folder was asked again', async () => {
        spyOn(globalThis, 'fetch').mockImplementation(
            Object.assign(async () => Response.json([]), { preconnect: fetch.preconnect }),
        );
        const missing: boolean[] = [];
        const { unmount } = await renderHook(
            () => {
                const media = useMediaResolver();
                media.resolveChatId('thread-1.eigenchat');
                missing.push(media.isChatMissing('thread-1.eigenchat'));
            },
            new QueryClient(),
            (children) => (
                <MediaResolverProvider ownerId="owner-1" mountId="m1" mediaFolderId={null} chatFolderId="chat-1">
                    {children}
                </MediaResolverProvider>
            ),
        );
        await waitUntil(() => missing.at(-1) === true, 'the missing look');
        expect(missing[0]).toBe(false);
        await unmount();
    });

    test('a document with no chat folder reads every thread missing', async () => {
        const { latest, unmount } = await resolverWithoutMediaFolder();
        expect(latest.isChatMissing('thread-1.eigenchat')).toBe(true);
        await unmount();
    });

    test('a thread the listing holds never reads missing', async () => {
        const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY } } });
        queryClient.setQueryData(driveKeys.folder('owner-1', 'm1', 'chat-1'), [
            mediaFile({ id: 'chat-a', name: 'thread-1.eigenchat', parentId: 'chat-1' }),
        ]);
        const { latest, unmount } = await renderHook(useMediaResolver, queryClient, (children) => (
            <MediaResolverProvider ownerId="owner-1" mountId="m1" mediaFolderId={null} chatFolderId="chat-1">
                {children}
            </MediaResolverProvider>
        ));
        expect(latest.resolveChatId('thread-1.eigenchat')).toBe('chat-a');
        expect(latest.isChatMissing('thread-1.eigenchat')).toBe(false);
        await unmount();
    });
});

function mediaFile(over: Partial<DrivePath> & Pick<DrivePath, 'id' | 'name'>): DrivePath {
    return {
        mountId: 'm1',
        type: 'file',
        parentId: 'media-1',
        ownerId: 'owner-1',
        mimeType: 'image/gif',
        size: 1,
        hash: null,
        thumbnail: null,
        acl: null,
        visibility: 'private',
        visibilityExpiresAt: null,
        sharingRestricted: false,
        details: null,
        trashedAt: null,
        createdAt: new Date(0),
        updatedAt: new Date(0),
        ...over,
    };
}

// A document whose media folder is already listed, so nothing is fetched.
async function resolverOver(files: DrivePath[]) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY } } });
    queryClient.setQueryData(driveKeys.folder('owner-1', 'm1', 'media-1'), files);
    return renderHook(useMediaResolver, queryClient, (children) => (
        <MediaResolverProvider ownerId="owner-1" mountId="m1" mediaFolderId="media-1" chatFolderId={null}>
            {children}
        </MediaResolverProvider>
    ));
}

describe('resolveMediaThumbnailUrl', () => {
    test('a picture with a thumbnail draws its still thumbnail', async () => {
        const { latest, unmount } = await resolverOver([
            mediaFile({ id: 'gif-1', name: 'party.gif', thumbnail: 'gif-1.webp' }),
        ]);
        expect(latest.resolveMediaThumbnailUrl('party.gif')).toContain('/drive/owner-1/m1/thumb/gif-1.webp');
        await unmount();
    });

    test('a picture without one yet draws its preview', async () => {
        const { latest, unmount } = await resolverOver([mediaFile({ id: 'gif-1', name: 'party.gif' })]);
        expect(latest.resolveMediaThumbnailUrl('party.gif')).toBe(latest.resolveMediaUrl('party.gif'));
        expect(latest.resolveMediaThumbnailUrl('party.gif')).toContain('/file/gif-1/preview');
        await unmount();
    });
});

describe('a picture on its way', () => {
    const uploads = answerUploads(mediaFile({ id: 'photo', name: 'photo.png' }));
    const picture = new File(['png'], 'photo.png', { type: 'image/png' });
    const PREVIEW = expect.stringContaining('/preview');

    const tabs: (() => Promise<void>)[] = [];
    beforeEach(() => {
        uploads.stored.length = 0;
        // Any other request is a pasted picture's download.
        uploads.answerFetch(async () => new Response(picture));
    });
    afterEach(async () => {
        for (const close of tabs.splice(0)) await close();
        jest.useRealTimers();
        uploads.listing.fails = false;
    });

    // A tab with the document open. `drawn` is what each of the document's pictures shows there: its URL, a loader, or
    // that it is missing.
    async function openTab(...pictures: string[]) {
        const queryClient = new QueryClient();
        const seen: { media?: ReturnType<typeof useMediaResolver>; drawn: string[] } = { drawn: [] };
        let setNames: (names: string[]) => void = () => {};
        const { unmount } = await renderHook(
            () => {
                const media = useMediaResolver();
                const [names, set] = useState(pictures);
                setNames = set;
                const draw = (name: string) =>
                    media.resolveMediaThumbnailUrl(name) ?? (media.isMediaMissing(name) ? 'missing' : 'loader');
                Object.assign(seen, { media, drawn: names.map(draw) });
            },
            queryClient,
            (children) => (
                <MediaResolverProvider ownerId="owner-1" mountId="m1" mediaFolderId="media" chatFolderId={null}>
                    {children}
                </MediaResolverProvider>
            ),
        );
        tabs.push(unmount);
        const { media } = seen;
        if (!media) throw new Error('no resolver');
        const show = (...names: string[]) => act(async () => setNames(names));
        return { media, show, queryClient, drawn: () => seen.drawn };
    }

    const store = (name: string) => uploads.stored.push(mediaFile({ id: `id-${name}`, name }));

    // Lets time pass on the fake clock, and then what it started, such as a refetch, come in.
    const nextTurn = setImmediate;
    async function pass(ms: number) {
        await act(async () => void jest.advanceTimersByTime(ms));
        for (let turn = 0; turn < 5; turn++)
            await act(async () => {
                await new Promise((resolve) => nextTurn(resolve));
                jest.advanceTimersByTime(1);
            });
    }

    async function expectNoMoreAsked() {
        const { asked } = uploads.listing;
        await pass(5 * 60_000);
        expect(uploads.listing.asked).toBe(asked);
    }

    describe('in a tab that hears of no upload', () => {
        beforeEach(() => {
            jest.useFakeTimers();
        });

        // The other picture never comes, and nobody waits for it.
        test.each([
            ['at once is there within seconds', 0, 3_000],
            ['after minutes is there within half a minute', 2 * 60_000, 30_000],
        ])('one that lands %s, and then the tab asks no more', async (_, takes, wait) => {
            const name = newMediaName('photo.png');
            const { drawn } = await openTab('gone.png', name);
            await pass(takes);
            store(name);
            expect(drawn()).toEqual(['missing', 'loader']);
            await pass(wait);
            expect(drawn()).toEqual(['missing', PREVIEW]);
            await expectNoMoreAsked();
        });

        test('one that landed before the document told of it takes one look, and no more', async () => {
            const { show, drawn } = await openTab('gone.png');
            await pass(0);
            const name = newMediaName('photo.png');
            store(name);
            const { asked } = uploads.listing;
            await show('gone.png', name);
            await pass(0);
            expect(drawn()).toEqual(['missing', PREVIEW]);
            expect(uploads.listing.asked).toBe(asked + 1);
            await expectNoMoreAsked();
        });

        test('one that is there shows once a look succeeds after the first ones failed', async () => {
            uploads.listing.fails = true;
            const name = newMediaName('photo.png');
            store(name);
            const { drawn } = await openTab(name);
            // Every look asks twice, a second apart.
            for (let second = 0; second < 5; second++) await pass(1_000);
            expect(drawn()).toEqual(['loader']);
            uploads.listing.fails = false;
            await pass(3_000);
            expect(drawn()).toEqual([PREVIEW]);
        });

        test('one that never comes is looked for less often after a minute, and for an hour', async () => {
            const name = newMediaName('photo.png');
            const { drawn } = await openTab(name);
            await pass(61_000);
            const { asked } = uploads.listing;
            for (let second = 0; second < 15; second += 3) await pass(3_000);
            expect(uploads.listing.asked - asked).toBeLessThanOrEqual(1);
            await pass(58 * 60_000);
            expect(drawn()).toEqual(['loader']);
            await pass(60_000);
            await expectNoMoreAsked();
            const lateOpener = await openTab(name);
            await pass(0);
            expect(lateOpener.drawn()).toEqual(['missing']);
        });
    });

    describe('that this tab uploads', () => {
        type Tab = Awaited<ReturnType<typeof openTab>>;
        const removed = mock((_name: string) => {});
        beforeEach(() => {
            removed.mockClear();
        });

        const start = async ({ media, show }: Tab) => {
            const name = newMediaName('photo.png');
            media.startUpload(picture, name, removed);
            await show(name);
            return name;
        };
        const paste = async ({ media, show }: Tab) => {
            const name = newMediaName('photo.png');
            const source = { sourcePathId: 'p', sourceParentId: 'elsewhere', sourceOwnerId: 'o', sourceMountId: 'm' };
            const item = { type: 'image' as const, mediaName: 'photo.png', ...source, width: 120, height: 40 };
            void media.uploadPasted(item, name, removed);
            await show(name);
            return name;
        };

        // A stored picture whose answer got lost stays, as others may have it in their copies.
        test.each([
            ['new', 'lose', start],
            ['new', 'fail', start],
            ['pasted', 'lose', paste],
            ['pasted', 'fail', paste],
        ] as const)(
            'a %s one whose upload seems to fail (%s) goes only once a listing says it is not stored',
            async (_, answer, put) => {
                jest.useFakeTimers();
                const tab = await openTab();
                await pass(0);
                const name = await put(tab);
                await pass(0);
                uploads.listing.fails = true;
                const { asked } = uploads.listing;
                await act(async () => uploads[answer]());
                // Two looks five seconds apart, and each asks twice, a second apart.
                for (const wait of [1_000, 1_000, 5_000, 1_000]) await pass(wait);
                expect(uploads.listing.asked).toBeGreaterThanOrEqual(asked + 4);
                expect(removed.mock.calls).toEqual([]);
                // Only a new one has its file in this tab.
                expect(tab.drawn()).toEqual([put === start ? expect.stringMatching(/^blob:/) : 'loader']);

                uploads.listing.fails = false;
                await pass(5_000);
                expect(removed.mock.calls).toEqual(answer === 'fail' ? [[name]] : []);
                if (answer === 'lose') expect(tab.drawn()).toEqual([PREVIEW]);
            },
        );

        test('one whose upload failed stays when no listing can be read for an hour, and then the tab asks no more', async () => {
            jest.useFakeTimers();
            const tab = await openTab();
            await pass(0);
            await start(tab);
            uploads.listing.fails = true;
            await act(async () => uploads.fail());
            // The first look and the last, which each ask twice, a second apart.
            for (const wait of [1_000, 60 * 60_000, 1_000, 1_000]) await pass(wait);
            await expectNoMoreAsked();
            expect(removed.mock.calls).toEqual([]);
        });

        // A tab whose upload the server has stored, while the stored picture still loads.
        async function landedUpload() {
            const loaded = Promise.withResolvers<void>();
            const decode = spyOn(Image.prototype, 'decode').mockImplementation(() => loaded.promise);
            const revoke = spyOn(URL, 'revokeObjectURL');
            const tab = await openTab();
            const name = await start(tab);
            await tab.show(name, 'marker.png');
            // Lists these files, and waits until this tab has that listing, which it knows by a file of its own.
            const relist = async (files: DrivePath[]) => {
                const marker = mediaFile({ id: crypto.randomUUID(), name: 'marker.png' });
                uploads.stored.splice(0, uploads.stored.length, ...files, marker);
                await act(async () => tab.queryClient.invalidateQueries());
                await waitUntil(() => tab.drawn()[1].includes(marker.id), 'the listing');
            };

            await waitUntil(() => {
                uploads.land();
                return decode.mock.calls.length > 0;
            }, 'the stored picture to load');
            const stored = uploads.stored.filter((file) => file.name === name);
            expect(stored).toHaveLength(1);
            return { shown: () => tab.drawn()[0], relist, stored: stored[0], loaded, revoke };
        }

        test('draws its own file until the stored one has loaded, and then what the listing has', async () => {
            const { shown, relist, stored, loaded, revoke } = await landedUpload();
            const withThumbnail = { ...stored, thumbnail: 'photo.webp' };
            await relist([withThumbnail]);
            const blobUrl = shown();
            expect(blobUrl).toStartWith('blob:');
            expect(revoke.mock.calls).toEqual([]);
            await relist([]);
            await act(async () => loaded.resolve());
            expect(shown()).toContain(`/file/${encodeURIComponent(stored.id)}/preview`);
            expect(revoke.mock.calls).toEqual([[blobUrl]]);
            await relist([withThumbnail]);
            expect(shown()).toContain('/thumb/photo.webp');
        });

        test("draws the stored one's preview also when that would not load", async () => {
            const { shown, stored, loaded } = await landedUpload();
            await act(async () => loaded.reject(new Error('The source image cannot be decoded')));
            expect(shown()).toContain(`/file/${encodeURIComponent(stored.id)}/preview`);
        });
    });
});
