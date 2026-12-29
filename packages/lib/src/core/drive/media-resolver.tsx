// Turns the media names a document stores into URLs. A document keeps its pictures and attachments in a media folder
// of its own and stores only their names, so a renderer such as a canvas image or a chat embed asks this provider for
// the URL. It also uploads a new picture under a name the document can store at once, shows it from a local blob URL
// until the server's copy is there, and has a picture taken out of the document only when its file is not stored. It
// finds a comment's thread by name in the document's chat folder too.

import type { ReactNode } from 'react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { EigenClipboardImageItem } from '../../types/clipboard';
import type { DrivePath } from '../../types/drive';
import { mayStillUpload, newMediaName } from '../../validation';
import { getDrivePreviewUrl, getDriveThumbnailUrl } from '../api';
import { reUploadImage } from '../clipboard';
import { useFolderLookup } from './hooks/reads';
import { useUploadFile } from './hooks/writes';

const LISTING_RETRY_MS = 5_000;

// For a file a copy or an upload just returned: a lookup by name reads the media folder's listing, which doesn't hold
// that file yet.
export function resolveMediaUrlByPath(path: DrivePath): string {
    return getDrivePreviewUrl(path.ownerId, path.mountId, path.id, path.updatedAt);
}

type MediaResolverValue = {
    resolveMediaUrl: (name: string) => string | null;
    // The still thumbnail, for a small copy of a picture such as a tile in the Slides rail. A picture without one yet
    // gets its preview.
    resolveMediaThumbnailUrl: (name: string) => string | null;
    resolveMediaPath: (name: string) => DrivePath | undefined;
    // True once a name is known not to resolve, so a renderer swaps its loader for a missing look. A picture another tab
    // may still be uploading is not missing.
    isMediaMissing: (name: string) => boolean;
    resolveChatId: (name: string) => string | null;
    // True once a comment thread's name is known not to resolve, as isMediaMissing is for a picture.
    isChatMissing: (name: string) => boolean;
    mediaFolderId: string | null;
    // Returns the name the file is stored under, which resolves at once. `remove` takes it out of the caller's document.
    startUpload: (file: File, remove: (mediaName: string) => void) => string;
    // Copies an image pasted from another document into this one's media folder, under a name the document holds already.
    uploadPasted: (
        item: EigenClipboardImageItem,
        mediaName: string,
        remove: (mediaName: string) => void,
    ) => Promise<void>;
};

const MediaResolverContext = createContext<MediaResolverValue>({
    resolveMediaUrl: () => null,
    resolveMediaThumbnailUrl: () => null,
    resolveMediaPath: () => undefined,
    isMediaMissing: () => false,
    resolveChatId: () => null,
    isChatMissing: () => false,
    mediaFolderId: null,
    startUpload: () => {
        throw new Error('startUpload called outside MediaResolverProvider');
    },
    uploadPasted: () => {
        throw new Error('uploadPasted called outside MediaResolverProvider');
    },
});

export function useMediaResolver(): MediaResolverValue {
    return useContext(MediaResolverContext);
}

export function MediaResolverProvider({
    ownerId,
    mountId,
    mediaFolderId,
    chatFolderId,
    children,
}: {
    ownerId: string;
    mountId: string;
    mediaFolderId: string | null;
    chatFolderId: string | null;
    children: ReactNode;
}) {
    const media = useFolderLookup(ownerId, mountId, mediaFolderId);
    const chat = useFolderLookup(ownerId, mountId, chatFolderId);
    // mutateAsync keeps its identity across renders. The whole mutation object doesn't, and depending on it would
    // rebuild startUpload, and with it the context value, on every render.
    const { mutateAsync: uploadMutateAsync } = useUploadFile(ownerId, mountId);
    // The blob URL of each picture this tab is uploading. A ref, not state, so the start of an upload doesn't render every
    // image again, but its end does.
    const blobUrls = useRef(new Map<string, string>());
    const [landed, setLanded] = useState<ReadonlyMap<string, DrivePath | undefined>>(() => new Map());

    useEffect(() => {
        const started = blobUrls.current;
        return () => {
            for (const blobUrl of started.values()) URL.revokeObjectURL(blobUrl);
        };
    }, []);

    // The connection can drop after the server stored the file, and others may have the picture in their copies by then.
    // So it goes only when the listing says the file is not there. A server that restarts can't list it yet, so the tab
    // asks until it does.
    const { refetch } = media;
    const removeUnlessStored = useCallback(
        async (mediaName: string, remove: (mediaName: string) => void): Promise<DrivePath | undefined> => {
            let listing = await refetch();
            while (!listing.isSuccess && mayStillUpload(mediaName)) {
                await new Promise((resolve) => setTimeout(resolve, LISTING_RETRY_MS));
                listing = await refetch();
            }
            if (!listing.isSuccess) return undefined;
            const path = listing.data.find((file) => file.name === mediaName);
            if (!path) remove(mediaName);
            return path;
        },
        [refetch],
    );

    const startUpload = useCallback(
        (picked: File, remove: (mediaName: string) => void): string => {
            if (!mediaFolderId) return '';
            const mediaName = newMediaName(picked.name);
            const file = new File([picked], mediaName, { type: picked.type });
            const blobUrl = URL.createObjectURL(file);
            blobUrls.current.set(mediaName, blobUrl);
            void uploadMutateAsync({ parentId: mediaFolderId, file })
                .catch(() => removeUnlessStored(mediaName, remove))
                .then(async (path) => {
                    if (path) {
                        // The server's copy loads before the image changes to it, so the image doesn't flash.
                        const probe = new Image();
                        probe.src = resolveMediaUrlByPath(path);
                        await probe.decode().catch(() => {});
                    }
                    blobUrls.current.delete(mediaName);
                    setLanded((paths) => new Map(paths).set(mediaName, path));
                    URL.revokeObjectURL(blobUrl);
                });
            return mediaName;
        },
        [mediaFolderId, uploadMutateAsync, removeUnlessStored],
    );

    const uploadPasted = useCallback(
        async (item: EigenClipboardImageItem, mediaName: string, remove: (mediaName: string) => void) => {
            if (!mediaFolderId) return;
            const stored = await reUploadImage(item, mediaFolderId, uploadMutateAsync, mediaName);
            if (!stored) await removeUnlessStored(mediaName, remove);
        },
        [mediaFolderId, uploadMutateAsync, removeUnlessStored],
    );

    // The listing goes before what an upload returned, because it knows the thumbnail the server made since.
    const resolveMediaPath = useCallback(
        (name: string): DrivePath | undefined =>
            blobUrls.current.has(name) ? undefined : (media.findByName(name) ?? landed.get(name)),
        [media, landed],
    );

    const resolveMediaUrl = useCallback(
        (name: string): string | null => {
            const blobUrl = blobUrls.current.get(name);
            if (blobUrl) return blobUrl;
            const path = resolveMediaPath(name);
            return path ? resolveMediaUrlByPath(path) : null;
        },
        [resolveMediaPath],
    );

    const resolveMediaThumbnailUrl = useCallback(
        (name: string): string | null => {
            const path = resolveMediaPath(name);
            return path?.thumbnail
                ? getDriveThumbnailUrl(ownerId, mountId, path.thumbnail, path.updatedAt)
                : resolveMediaUrl(name);
        },
        [ownerId, mountId, resolveMediaPath, resolveMediaUrl],
    );

    const value = useMemo<MediaResolverValue>(
        () => ({
            resolveMediaUrl,
            resolveMediaThumbnailUrl,
            resolveMediaPath,
            // The editor routes mount this only after the document's listing loaded, so a null
            // folder id means the document has no such folder, not that it is still unknown.
            isMediaMissing: (name: string) => !mayStillUpload(name) && (!mediaFolderId || media.isMissing(name)),
            resolveChatId: (name: string) => chat.findByName(name)?.id ?? null,
            isChatMissing: (name: string) => !chatFolderId || chat.isMissing(name),
            mediaFolderId,
            startUpload,
            uploadPasted,
        }),
        [
            resolveMediaUrl,
            resolveMediaThumbnailUrl,
            resolveMediaPath,
            media,
            chat,
            mediaFolderId,
            chatFolderId,
            startUpload,
            uploadPasted,
        ],
    );

    return <MediaResolverContext value={value}>{children}</MediaResolverContext>;
}
