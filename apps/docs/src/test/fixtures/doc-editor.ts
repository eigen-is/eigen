// What the tests that mount a real docs editor share, such as the body's and band's and a peer's edit: the editor as
// the page builds it, on a Y.Doc of the test's, with uploads that do nothing. Import after happy-dom is installed: the
// editor loads with this file.

import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Editor } from '@tiptap/react';
import * as Y from 'yjs';
import { docEditorOptions } from '../../components/docs/doc-editor';

type Options = Parameters<typeof docEditorOptions>[0];

export const NO_MEDIA: ReturnType<Options['media']> = {
    mediaFolderId: 'media',
    resolveMediaPath: () => undefined,
    uploadImage: async () => {},
    uploadSvg: async () => {},
    insertFromDrive: async () => {},
    replaceImage: async () => {},
    replaceFromDrive: async () => {},
    pastedMediaName: () => '',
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

// Two tabs on one doc: each hears the other's changes at once, through `deliver`, but for the edits made inside `apart`,
// which cross as one update each.
export function linkedDocs(deliver = (to: Y.Doc, update: Uint8Array) => Y.applyUpdate(to, update, 'peer')) {
    const [mine, theirs] = [new Y.Doc(), new Y.Doc()];
    let online = true;
    const send = (to: Y.Doc) => (update: Uint8Array, origin: unknown) => {
        if (online && origin !== 'peer') deliver(to, update);
    };
    mine.on('update', send(theirs));
    theirs.on('update', send(mine));
    const apart = (edits: () => void) => {
        online = false;
        edits();
        const [fromMine, fromTheirs] = [Y.encodeStateAsUpdate(mine), Y.encodeStateAsUpdate(theirs)];
        // Yjs tidies formats after an update, in a change of its own that has to cross too.
        online = true;
        Y.applyUpdate(theirs, fromMine, 'peer');
        Y.applyUpdate(mine, fromTheirs, 'peer');
    };
    return { mine, theirs, apart };
}

// The media names of the figures in a node, such as the whole doc, in order.
export function figureNames(node: ProseMirrorNode): unknown[] {
    const names: unknown[] = [];
    node.descendants((child) => {
        if (child.type.name === 'figure') names.push(child.attrs.mediaName);
    });
    return names;
}

// For afterEach: every editor the test mounted.
export function destroyDocEditors() {
    for (const editor of editors.splice(0)) editor.destroy();
}
