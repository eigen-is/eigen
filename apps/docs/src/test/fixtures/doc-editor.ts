// What the tests that mount a real docs editor share, such as the body's and band's and a peer's edit: the editor as
// the page builds it, on a Y.Doc of the test's, with uploads that do nothing. Import after happy-dom is installed: the
// editor loads with this file.

import { Editor } from '@tiptap/react';
import * as Y from 'yjs';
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

// Two tabs on one doc: each hears the other's changes at once, through `deliver`.
export function linkedDocs(deliver = (to: Y.Doc, update: Uint8Array) => Y.applyUpdate(to, update, 'peer')) {
    const [mine, theirs] = [new Y.Doc(), new Y.Doc()];
    const send = (to: Y.Doc) => (update: Uint8Array, origin: unknown) => {
        if (origin !== 'peer') deliver(to, update);
    };
    mine.on('update', send(theirs));
    theirs.on('update', send(mine));
    return { mine, theirs };
}

// For afterEach: every editor the test mounted.
export function destroyDocEditors() {
    for (const editor of editors.splice(0)) editor.destroy();
}
