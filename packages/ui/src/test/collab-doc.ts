// A document that has loaded, with no server behind it, as a page gets it from useCollabDoc, and a colleague's copy of
// it. Call `installHappyDom()` first, and mock `@workspace/lib/collab` with the hook.
import type { CollabDoc } from '@workspace/lib/collab';
import * as Y from 'yjs';

// `open` is asked on every render, so each test can open a document of its own.
export async function loadedCollabDoc(open: () => Pick<CollabDoc, 'provider' | 'undoManager'> & { doc: Y.Doc }) {
    const { useEffect, useRef } = await import('react');
    return ({ onInit }: Parameters<typeof import('@workspace/lib/collab').useCollabDoc>[0]): CollabDoc => {
        const opened = open();
        const docRef = useRef(opened.doc);
        const init = useRef(() => onInit?.(opened));
        useEffect(() => init.current(), []);
        return {
            ...opened,
            docRef,
            synced: true,
            offline: false,
            loaded: true,
            storageUnavailable: false,
            storageGone: false,
            loadError: null,
            unsyncedEdits: false,
        };
    };
}

// What is done to `theirs` reaches `doc` when it arrives.
export function colleague(doc: Y.Doc) {
    const theirs = new Y.Doc();
    Y.applyUpdate(theirs, Y.encodeStateAsUpdate(doc));
    const arrive = async () => {
        const { act } = await import('react');
        await act(async () => {
            Y.applyUpdate(doc, Y.encodeStateAsUpdate(theirs, Y.encodeStateVector(doc)), 'colleague');
        });
    };
    return { theirs, arrive };
}
