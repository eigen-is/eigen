// Turns the media names a document stores into URLs. A document keeps its pictures and attachments in a media folder
// of its own and stores only their names, so a renderer such as a canvas image or a chat embed asks this provider for
// the URL. It also uploads a new picture under a name the document can store at once, shows it from a local blob URL
// until the server's copy is there, and finds a comment's thread by name in the document's chat folder.

import type { ReactNode } from 'react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { DrivePath } from '../../types/drive';
import { mayStillUpload, newMediaName } from '../../validation';
import { getDrivePreviewUrl, getDriveThumbnailUrl } from '../api';
import { useFolderLookup } from './hooks/reads';
import { useUploadFile } from './hooks/writes';

// For a file a copy or an upload just returned: a lookup by name reads the media folder's listing, which doesn't hold
// that file yet.
function resolveMediaUrlByPath(path: DrivePath): string {
    return getDrivePreviewUrl(path.ownerId, path.mountId, path.id, path.updatedAt);
}

type MediaResolverValue = {
    resolveMediaUrl: (name: string) => string | null;
    // The still thumbnail, for a small copy of a picture such as a tile in the Slides rail. A picture without one yet
    // gets its preview.
    resolveMediaThumbnailUrl: (name: string) => string | null;
    resolveMediaUrlByPath: (path: DrivePath) => string;
    resolveMediaPath: (name: string) => DrivePath | undefined;
    // True once a name is known not to resolve, so a renderer swaps its loader for a missing look. A picture another tab
    // may still be uploading is not missing.
    isMediaMissing: (name: string) => boolean;
    resolveChatId: (name: string) => string | null;
    // True once a comment thread's name is known not to resolve, as isMediaMissing is for a picture.
    isChatMissing: (name: string) => boolean;
    mediaFolderId: string | null;
    // `mediaName` resolves at once and is the name the file is stored under. `stored` turns false when the upload failed,
    // and the caller then takes the name out of its document.
    startUpload: (file: File) => { mediaName: string; stored: Promise<boolean> };
};

const MediaResolverContext = createContext<MediaResolverValue>({
    resolveMediaUrl: () => null,
    resolveMediaThumbnailUrl: () => null,
    resolveMediaUrlByPath,
    resolveMediaPath: () => undefined,
    isMediaMissing: () => false,
    resolveChatId: () => null,
    isChatMissing: () => false,
    mediaFolderId: null,
    startUpload: () => {
        throw new Error('startUpload called outside MediaResolverProvider');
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
    // This tab's uploads by name: a blob URL until the server's copy has loaded, then the path the upload returned. A
    // ref, not state, so the start of an upload doesn't render every image again, but its landing does.
    const uploads = useRef(new Map<string, string | DrivePath>());
    const [landed, setLanded] = useState(0);

    useEffect(() => {
        const started = uploads.current;
        return () => {
            for (const upload of started.values()) if (typeof upload === 'string') URL.revokeObjectURL(upload);
        };
    }, []);

    const startUpload = useCallback(
        (picked: File) => {
            if (!mediaFolderId) return { mediaName: '', stored: Promise.resolve(false) };
            const mediaName = newMediaName(picked.name);
            const file = new File([picked], mediaName, { type: picked.type });
            const blobUrl = URL.createObjectURL(file);
            uploads.current.set(mediaName, blobUrl);
            const stored = uploadMutateAsync({ parentId: mediaFolderId, file })
                .then(async (path) => {
                    // The server's copy loads before the image changes to it, so the image doesn't flash.
                    const probe = new Image();
                    probe.src = resolveMediaUrlByPath(path);
                    await probe.decode().catch(() => {});
                    uploads.current.set(mediaName, path);
                    setLanded((count) => count + 1);
                    return true;
                })
                .catch(() => {
                    uploads.current.delete(mediaName);
                    return false;
                })
                .finally(() => URL.revokeObjectURL(blobUrl));
            return { mediaName, stored };
        },
        [mediaFolderId, uploadMutateAsync],
    );

    // The listing goes before what an upload returned, because it knows the thumbnail the server made since.
    const resolveMediaPath = useCallback(
        (name: string): DrivePath | undefined => {
            const upload = uploads.current.get(name);
            return typeof upload === 'string' ? undefined : (media.findByName(name) ?? upload);
        },
        [media, landed],
    );

    const resolveMediaUrl = useCallback(
        (name: string): string | null => {
            const upload = uploads.current.get(name);
            if (typeof upload === 'string') return upload;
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
            resolveMediaUrlByPath,
            resolveMediaPath,
            // The editor routes mount this only after the document's listing loaded, so a null
            // folder id means the document has no such folder, not that it is still unknown.
            isMediaMissing: (name: string) => !mayStillUpload(name) && (!mediaFolderId || media.isMissing(name)),
            resolveChatId: (name: string) => chat.findByName(name)?.id ?? null,
            isChatMissing: (name: string) => !chatFolderId || chat.isMissing(name),
            mediaFolderId,
            startUpload,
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
        ],
    );

    return <MediaResolverContext value={value}>{children}</MediaResolverContext>;
}
