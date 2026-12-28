// The images a Docs editor puts in the doc: a file picked, dropped or pasted, one from Drive or another document, and
// the picture Replace image swaps in. A file or an image pasted from another doc goes in at once, under the name it is
// then stored by in the doc's media folder, and comes out again when that fails, even from a note closed by then. An
// image from Drive, and the pictures of a pasted drawing, are stored there first.

import type { ChainedCommands, Editor } from '@tiptap/react';
import type { ClassifiedSvg } from '@workspace/lib/clipboard';
import { materializeClipboardSvg, needsReUpload, reUploadImage } from '@workspace/lib/clipboard';
import { useCopyToMediaFolder, useMediaResolver, useUploadFile } from '@workspace/lib/drive';
import type { EigenClipboardImageItem } from '@workspace/lib/types/clipboard';
import type { DrivePath } from '@workspace/lib/types/drive';
import { newMediaName } from '@workspace/lib/validation';

// What Replace image clears: the new picture takes its own size and ratio on load, and a crop was of the old one. The
// flips stay, as in Google Slides.
const NEW_PICTURE = { width: null, height: null, crop: null };

type EditorGetter = () => Editor | null;

// Editors come as getters, as an editor's own paste handler is made before the editor is. `settle` is the one a failed
// upload is taken out of: for an image put in a note, the body, as the note's may have moved on to another.
export type DocMedia = {
    mediaFolderId: string | null;
    resolveMediaPath: (mediaName: string) => DrivePath | undefined;
    uploadImage: (editor: EditorGetter, file: File, settle?: EditorGetter) => void;
    uploadSvg: (editor: EditorGetter, paste: ClassifiedSvg, settle?: EditorGetter) => Promise<void>;
    insertFromDrive: (editor: EditorGetter, paths: DrivePath[]) => Promise<void>;
    replaceImage: (editor: EditorGetter, file: File, settle?: EditorGetter) => void;
    replaceFromDrive: (editor: EditorGetter, paths: DrivePath[]) => Promise<void>;
    pastedMediaName: (item: EigenClipboardImageItem, settle: EditorGetter) => string;
};

export function useDocMedia(path: DrivePath): DocMedia {
    const uploadFile = useUploadFile(path.ownerId, path.mountId);
    const { mutateAsync: copyToMediaFolder } = useCopyToMediaFolder(path.ownerId, path.mountId);
    const { mediaFolderId, startUpload, removeUnlessStored, resolveMediaPath } = useMediaResolver();

    const uploadWith =
        (place: (chain: ChainedCommands, mediaName: string) => ChainedCommands): DocMedia['uploadImage'] =>
        (editor, file, settle = editor) => {
            const target = editor();
            if (!mediaFolderId || !file.type.startsWith('image/') || !target) return;
            const mediaName = startUpload(file, (name) => deleteFigures(settle(), name));
            place(target.chain().focus(), mediaName).run();
        };
    const uploadImage = uploadWith((chain, mediaName) => chain.setFigure({ mediaName }));

    return {
        mediaFolderId,
        resolveMediaPath,
        uploadImage,
        // A pasted SVG lands as a figure through the image-upload path. Its images are name-referenced (eigen-media:),
        // so materialize re-uploads each into our media/ and rewrites the refs before the svg is stored.
        uploadSvg: async (editor, { svg, items }, settle) => {
            if (!mediaFolderId) return;
            const file = await materializeClipboardSvg(svg, items, mediaFolderId, uploadFile.mutateAsync);
            uploadImage(editor, file, settle);
        },
        insertFromDrive: async (editor, paths) => {
            if (!mediaFolderId) return;
            const results = await copyToMediaFolder({ paths, mediaFolderId }).catch(() => null);
            const settled = editor();
            if (!results || !settled || settled.isDestroyed) return;
            for (const result of results) {
                settled.chain().focus().setFigure({ mediaName: result.name }).run();
            }
        },
        replaceImage: uploadWith((chain, mediaName) => chain.updateFigure({ mediaName, ...NEW_PICTURE })),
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
        // The name a pasted image item goes in under: a new one while another document's file uploads into this one's
        // media/, whose figures go when it didn't get there rather than keep a name that resolves nowhere.
        pastedMediaName: (item, settle) => {
            if (!needsReUpload(item.sourceParentId, mediaFolderId) || !mediaFolderId) return item.mediaName;
            const mediaName = newMediaName(item.mediaName);
            void reUploadImage(
                item.sourcePathId,
                item.sourceOwnerId,
                item.sourceMountId,
                mediaFolderId,
                uploadFile.mutateAsync,
                mediaName,
            ).then((stored) => {
                if (!stored) return removeUnlessStored(mediaName, (name) => deleteFigures(settle(), name));
            });
            return mediaName;
        },
    };
}

// Every figure of a picture whose upload failed, copies included. Always an undo step: a new figure can take over an old
// one's Yjs element, and undo brings the old one back only over writes it tracked.
function deleteFigures(editor: Editor | null, mediaName: string) {
    if (!editor || editor.isDestroyed) return;
    const { doc, tr } = editor.state;
    doc.descendants((node, pos) => {
        if (node.type.name !== 'figure' || node.attrs.mediaName !== mediaName) return;
        tr.delete(tr.mapping.map(pos), tr.mapping.map(pos + node.nodeSize));
    });
    if (tr.docChanged) editor.view.dispatch(tr);
}
