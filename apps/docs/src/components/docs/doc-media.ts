// The images a Docs editor puts in the doc: a file picked, dropped or pasted, one from Drive, and the picture Replace
// image swaps in. A file is drawn at once under a pending name while it uploads into the doc's media folder, and
// swapFigureMediaName then gives it the stored one. An image from Drive is copied there first. The Insert menu and the
// Image panel use this, and so does every editor's paste and drop.

import type { Editor } from '@tiptap/react';
import type { ClassifiedSvg } from '@workspace/lib/clipboard';
import { materializeClipboardSvg, needsReUpload, reUploadImage } from '@workspace/lib/clipboard';
import { useCopyToMediaFolder, useMediaResolver, useUploadFile } from '@workspace/lib/drive';
import type { EigenClipboardImageItem } from '@workspace/lib/types/clipboard';
import type { DrivePath } from '@workspace/lib/types/drive';
import { isCropping, setCropping } from './extensions/figure-frame';
import { STORY_EDIT } from './extensions/story';

// What Replace image clears: the new picture takes its own size and ratio on load, and a crop was of the old one. The
// flips stay, as in Google Slides.
const NEW_PICTURE = { width: null, height: null, crop: null };

// The image paths every docs editor shares. Each takes the editor it acts on as a getter, read again once an upload
// settles: the body's editor is built anew when its handlers change, so the name swaps in whichever holds the doc then.
export function useDocMedia(path: DrivePath) {
    const uploadFile = useUploadFile(path.ownerId, path.mountId);
    const { mutateAsync: copyToMediaFolder } = useCopyToMediaFolder(path.ownerId, path.mountId);
    const { mediaFolderId, startUpload, resolveMediaPath } = useMediaResolver();

    // `settle` holds the doc's fragment once the upload lands: for an image put in a note, the body, which holds every
    // note, open or not, as the note's editor may have moved on to another.
    const uploadImage = async (editor: () => Editor | null, file: File, settle = editor) => {
        const target = editor();
        if (!mediaFolderId || !file.type.startsWith('image/') || !target) return;
        const { pendingName, promise } = startUpload(file);
        target.chain().focus().setFigure({ mediaName: pendingName }).run();
        const result = await promise;
        const settled = settle();
        if (settled && !settled.isDestroyed) swapFigureMediaName(settled, pendingName, result?.name ?? null);
    };

    return {
        mediaFolderId,
        resolveMediaPath,
        uploadImage,
        // A pasted SVG lands as a figure through the image-upload path. Its images are name-referenced (eigen-media:),
        // so materialize re-uploads each into our media/ and rewrites the refs before the svg is stored.
        uploadSvg: async (editor: () => Editor | null, { svg, items }: ClassifiedSvg, settle = editor) => {
            if (!mediaFolderId) return;
            const file = await materializeClipboardSvg(svg, items, mediaFolderId, uploadFile.mutateAsync);
            await uploadImage(editor, file, settle);
        },
        insertFromDrive: async (editor: () => Editor | null, paths: DrivePath[]) => {
            if (!mediaFolderId) return;
            const results = await copyToMediaFolder({ paths, mediaFolderId }).catch(() => null);
            const settled = editor();
            if (!results || !settled || settled.isDestroyed) return;
            for (const result of results) {
                settled.chain().focus().setFigure({ mediaName: result.name }).run();
            }
        },
        replaceImage: async (editor: () => Editor | null, file: File, settle = editor) => {
            const target = editor();
            if (!mediaFolderId || !file.type.startsWith('image/') || !target) return;
            const { pendingName, promise } = startUpload(file);
            target
                .chain()
                .focus()
                .updateFigure({ mediaName: pendingName, ...NEW_PICTURE })
                .run();
            const result = await promise;
            const settled = settle();
            if (settled && !settled.isDestroyed) swapFigureMediaName(settled, pendingName, result?.name ?? null);
        },
        replaceFromDrive: async (editor: () => Editor | null, paths: DrivePath[]) => {
            const target = editor();
            if (!mediaFolderId || !target || paths.length === 0) return;
            const replaced = target.getAttributes('figure').mediaName;
            const result = await copyToMediaFolder({ paths: [paths[0]], mediaFolderId }).catch(() => null);
            const settled = editor();
            // The selection may have left the figure during the copy. The copied file then stays in media/, unused.
            if (result?.[0] && settled && !settled.isDestroyed && settled.isActive('figure', { mediaName: replaced })) {
                settled
                    .chain()
                    .focus()
                    .updateFigure({ mediaName: result[0].name, ...NEW_PICTURE })
                    .run();
            }
        },
        // The name a pasted image item is stored under: another document's file is re-uploaded into this
        // one's media/ first, and skipped if that fails rather than falling back to an unresolvable name.
        pastedMediaName: async (item: EigenClipboardImageItem): Promise<string | null> => {
            if (!needsReUpload(item.sourceParentId, mediaFolderId) || !mediaFolderId) return item.mediaName;
            const result = await reUploadImage(
                item.sourcePathId,
                item.sourceOwnerId,
                item.sourceMountId,
                mediaFolderId,
                uploadFile.mutateAsync,
                item.mediaName,
            );
            return result?.mediaName ?? null;
        },
    };
}

export type DocMedia = ReturnType<typeof useDocMedia>;

// Gives the figures that wait on an upload their stored name, or takes them out when it failed: `newName` null.
export function swapFigureMediaName(editor: Editor, pendingName: string, newName: string | null) {
    const positions: number[] = [];
    editor.state.doc.descendants((node, pos) => {
        if (node.type.name === 'figure' && node.attrs.mediaName === pendingName) {
            positions.push(pos);
        }
        return true;
    });
    if (positions.length === 0) return;
    editor.commands.command(({ tr, dispatch }) => {
        // Iterate in reverse so earlier positions stay valid after later deletes
        for (let i = positions.length - 1; i >= 0; i--) {
            const pos = positions[i];
            const node = tr.doc.nodeAt(pos);
            if (!node) continue;
            if (newName === null) {
                tr.delete(pos, pos + node.nodeSize);
            } else {
                tr.setNodeAttribute(pos, 'mediaName', newName);
                // Crop mode knows its picture by name.
                if (isCropping(editor.state) && pos === tr.selection.from) setCropping(tr, newName);
            }
        }
        // A story's image takes its name too, a change to a story the body otherwise never makes.
        if (dispatch) dispatch(tr.setMeta(STORY_EDIT, true));
        return true;
    });
}
