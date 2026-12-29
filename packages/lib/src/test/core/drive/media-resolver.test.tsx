// What a renderer reads to swap its loader for the missing look: a name that cannot resolve reads missing, one that may
// still be uploading doesn't. A comment thread reads missing the same way. And which URL a small copy of a picture, such
// as a tile in the Slides rail, draws, also while this tab uploads it.
import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { driveKeys } from '../../../core/drive/hooks/keys';
import type { DrivePath } from '../../../types/drive';
import { answerUploads } from '../../answered-upload';
import { installHappyDom } from '../../happy-dom';
import { renderHook } from '../../render-hook';
import { waitUntil } from '../../wait-until';

// react-dom needs a DOM to render the provider into.
installHappyDom();

const { act } = await import('react');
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

describe('a picture this tab uploads', () => {
    const uploads = answerUploads(mediaFile({ id: 'photo', name: 'photo.png' }));

    // A tab whose upload the server has stored, while the stored picture still loads.
    async function landedUpload() {
        const loaded = Promise.withResolvers<void>();
        uploads.answerFetch();
        const decode = spyOn(Image.prototype, 'decode').mockImplementation(() => loaded.promise);
        const revoke = spyOn(URL, 'revokeObjectURL');
        const queryClient = new QueryClient();
        const shown: { media?: ReturnType<typeof useMediaResolver>; tile?: string | null } = {};
        let name = '';
        const { unmount } = await renderHook(
            () => {
                const media = useMediaResolver();
                Object.assign(shown, { media, tile: media.resolveMediaThumbnailUrl(name) });
            },
            queryClient,
            (children) => (
                <MediaResolverProvider ownerId="owner-1" mountId="m1" mediaFolderId="media" chatFolderId={null}>
                    {children}
                </MediaResolverProvider>
            ),
        );
        name = shown.media?.startUpload(new File(['png'], 'photo.png', { type: 'image/png' }), () => {}) ?? '';
        // Lists these files, and waits until this tab has that listing, which it knows by a file of its own.
        const relist = async (files: DrivePath[]) => {
            const marker = mediaFile({ id: 'marker', name: crypto.randomUUID() });
            uploads.stored.splice(0, uploads.stored.length, ...files, marker);
            await act(async () => queryClient.invalidateQueries());
            await waitUntil(() => shown.media?.resolveMediaPath(marker.name) !== undefined, 'the listing');
        };

        await waitUntil(() => {
            uploads.land();
            return decode.mock.calls.length > 0;
        }, 'the stored picture to load');
        const stored = uploads.stored.filter((file) => file.name === name);
        expect(stored).toHaveLength(1);
        return { shown, relist, stored: stored[0], loaded, revoke, unmount };
    }

    test('draws its own file until the stored one has loaded, and then what the listing has', async () => {
        const { shown, relist, stored, loaded, revoke, unmount } = await landedUpload();
        const withThumbnail = { ...stored, thumbnail: 'photo.webp' };
        await relist([withThumbnail]);
        expect(shown.tile).toStartWith('blob:');
        expect(revoke.mock.calls).toEqual([]);
        const blobUrl = shown.tile ?? '';
        await relist([]);
        await act(async () => loaded.resolve());
        expect(shown.tile).toContain(`/file/${encodeURIComponent(stored.id)}/preview`);
        expect(revoke.mock.calls).toEqual([[blobUrl]]);
        await relist([withThumbnail]);
        expect(shown.tile).toContain('/thumb/photo.webp');
        await unmount();
    });

    test("draws the stored one's preview also when that would not load", async () => {
        const { shown, stored, loaded, unmount } = await landedUpload();
        await act(async () => loaded.reject(new Error('The source image cannot be decoded')));
        expect(shown.tile).toContain(`/file/${encodeURIComponent(stored.id)}/preview`);
        await unmount();
    });
});
