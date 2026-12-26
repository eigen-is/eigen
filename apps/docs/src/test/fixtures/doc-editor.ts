// What the tests that mount a real docs editor share, such as the body's and band's and a peer's edit: the editor as
// the page builds it, on a Y.Doc of the test's, with uploads that do nothing. Import after happy-dom is installed: the
// editor loads with this file.

import { Editor } from '@tiptap/react';
import type * as Y from 'yjs';
import { docEditorOptions } from '../../components/docs/doc-editor';

type Options = Parameters<typeof docEditorOptions>[0];

const NO_MEDIA: ReturnType<Options['media']> = {
    mediaFolderId: 'media',
    resolveMediaPath: () => undefined,
    uploadImage: async () => {},
    uploadSvg: async () => {},
    insertFromDrive: async () => {},
    replaceImage: async () => {},
    replaceFromDrive: async () => {},
    pastedMediaName: async () => null,
};

const editors: Editor[] = [];

export function mountDocEditor(yDoc: Y.Doc, target: Options['target'], media: Partial<typeof NO_MEDIA> = {}): Editor {
    const editor: Editor = new Editor({
        element: document.body.appendChild(document.createElement('div')),
        ...docEditorOptions({
            yDoc,
            editable: true,
            target,
            caret: null,
            coarsePointer: false,
            media: () => ({ ...NO_MEDIA, ...media }),
            editor: () => editor,
        }),
    });
    editors.push(editor);
    return editor;
}

// For afterEach: every editor the test mounted.
export function destroyDocEditors() {
    for (const editor of editors.splice(0)) editor.destroy();
}
