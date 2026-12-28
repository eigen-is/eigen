// The images a Docs editor puts in the doc: a file picked, dropped or pasted, one from Drive or another document, and
// the picture Replace image swaps in. An inserted image goes in at once under a pending name while its file is stored
// in the doc's media folder, and swapFigureMediaName then gives it the stored one, even in a note closed by then.

import type { ChainedCommands, Editor } from '@tiptap/react';
import type { ClassifiedSvg } from '@workspace/lib/clipboard';
import { materializeClipboardSvg, needsReUpload, reUploadImage } from '@workspace/lib/clipboard';
import { PENDING_PREFIX, useCopyToMediaFolder, useMediaResolver, useUploadFile } from '@workspace/lib/drive';
import type { EigenClipboardImageItem } from '@workspace/lib/types/clipboard';
import type { DrivePath } from '@workspace/lib/types/drive';
import { isCropping, setCropping } from './extensions/figure-frame';
import { STORY_EDIT } from './extensions/story';

// What Replace image clears: the new picture takes its own size and ratio on load, and a crop was of the old one. The
// flips stay, as in Google Slides.
const NEW_PICTURE = { width: null, height: null, crop: null };

type EditorGetter = () => Editor | null;

// Editors come as getters, as an editor's own paste handler is made before the editor is. `settle` is the one that holds
// the image once its upload is done: for one put in a note, the body, as the note's may have moved on to another.
export type DocMedia = {
    mediaFolderId: string | null;
    resolveMediaPath: (mediaName: string) => DrivePath | undefined;
    uploadImage: (editor: EditorGetter, file: File, settle?: EditorGetter) => Promise<void>;
    uploadSvg: (editor: EditorGetter, paste: ClassifiedSvg, settle?: EditorGetter) => Promise<void>;
    insertFromDrive: (editor: EditorGetter, paths: DrivePath[], settle: EditorGetter) => void;
    replaceImage: (editor: EditorGetter, file: File, settle?: EditorGetter) => Promise<void>;
    replaceFromDrive: (editor: EditorGetter, paths: DrivePath[]) => Promise<void>;
    pastedMediaName: (item: EigenClipboardImageItem, settle: EditorGetter) => string;
};

export function useDocMedia(path: DrivePath): DocMedia {
    const uploadFile = useUploadFile(path.ownerId, path.mountId);
    const { mutateAsync: copyToMediaFolder } = useCopyToMediaFolder(path.ownerId, path.mountId);
    const { mediaFolderId, startUpload, resolveMediaPath } = useMediaResolver();

    const uploadWith =
        (
            place: (chain: ChainedCommands, mediaName: string) => ChainedCommands,
            swapInHistory: boolean,
        ): DocMedia['uploadImage'] =>
        async (editor, file, settle = editor) => {
            const target = editor();
            if (!mediaFolderId || !file.type.startsWith('image/') || !target) return;
            const { pendingName, promise } = startUpload(file);
            place(target.chain().focus(), pendingName).run();
            const result = await promise;
            swapFigureMediaName(settle(), pendingName, result?.name ?? null, swapInHistory);
        };
    // Out of the history, or undo after a slow upload would bring the pending name back.
    const uploadImage = uploadWith((chain, mediaName) => chain.setFigure({ mediaName }), false);

    return {
        mediaFolderId,
        resolveMediaPath,
        uploadImage,
        // A pasted SVG lands as a figure through the image-upload path. Its images are name-referenced (eigen-media:),
        // so materialize re-uploads each into our media/ and rewrites the refs before the svg is stored.
        uploadSvg: async (editor, { svg, items }, settle) => {
            if (!mediaFolderId) return;
            const file = await materializeClipboardSvg(svg, items, mediaFolderId, uploadFile.mutateAsync);
            await uploadImage(editor, file, settle);
        },
        insertFromDrive: (editor, paths, settle) => {
            if (!mediaFolderId) return;
            const copies = copyToMediaFolder({ paths, mediaFolderId }).catch(() => null);
            for (const index of paths.keys()) {
                const mediaName = pendingNameOf(
                    copies.then((results) => results?.[index]?.name ?? null),
                    settle,
                );
                editor()?.chain().focus().setFigure({ mediaName }).run();
            }
        },
        // In the history, as undo puts the old name back only over a write it tracked.
        replaceImage: uploadWith((chain, mediaName) => chain.updateFigure({ mediaName, ...NEW_PICTURE }), true),
        replaceFromDrive: async (editor, paths) => {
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
        // The name a pasted image item goes in under: a pending one while another document's file uploads into this
        // one's media/, whose figures go when that fails rather than keep a name that resolves nowhere.
        pastedMediaName: (item, settle) => {
            if (!needsReUpload(item.sourceParentId, mediaFolderId) || !mediaFolderId) return item.mediaName;
            const stored = reUploadImage(
                item.sourcePathId,
                item.sourceOwnerId,
                item.sourceMountId,
                mediaFolderId,
                uploadFile.mutateAsync,
                item.mediaName,
            );
            return pendingNameOf(
                stored.then((result) => result?.mediaName ?? null),
                settle,
            );
        },
    };
}

// A name for the figures of an image on its way into media/, which they trade for the one `stored` answers.
function pendingNameOf(stored: Promise<string | null>, settle: EditorGetter): string {
    const pendingName = `${PENDING_PREFIX}${crypto.randomUUID()}`;
    void stored.then((name) => swapFigureMediaName(settle(), pendingName, name, false));
    return pendingName;
}

// Gives the figures that wait on an upload their stored name, or takes them out when it failed: `newName` null.
export function swapFigureMediaName(
    editor: Editor | null,
    pendingName: string,
    newName: string | null,
    addToHistory: boolean,
) {
    if (!editor || editor.isDestroyed) return;
    const positions: number[] = [];
    editor.state.doc.descendants((node, pos) => {
        if (node.type.name === 'figure' && node.attrs.mediaName === pendingName) {
            positions.push(pos);
        }
        return true;
    });
    if (positions.length === 0) return;
    editor.commands.command(({ tr, dispatch }) => {
        for (const pos of positions.reverse()) {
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
        if (dispatch) dispatch(tr.setMeta(STORY_EDIT, true).setMeta('addToHistory', addToHistory));
        return true;
    });
}
