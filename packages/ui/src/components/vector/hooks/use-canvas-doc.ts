// A canvas document as React sees it: the scene read from the Y.Doc, and every write the editor makes to it. A host
// such as the Vector or Slides editor calls useCanvasDoc once and hands the result to the canvas whole. Each writer is
// one transaction, so one gesture is one undo step and one broadcast. The untracked writers fix up the document under
// an origin the UndoManager ignores, so the user never undoes a fixup as a step of its own.

import { useCollabDoc } from '@workspace/lib/collab';
import type {
    NewVectorElement,
    StyleDefaults,
    VectorArrowElement,
    VectorElement,
    VectorElementPatch,
    VectorFrame,
    VectorMeta,
    VectorScene,
    ZOp,
} from '@workspace/lib/vector';
import {
    arrowsBoundTo,
    DEFAULT_SCENE_META,
    ELEMENT_FIELDS,
    ELEMENT_KINDS,
    followBindings,
    generateNKeysBetween,
    isVectorElementType,
    parseBinding,
    readElementFromFields,
    readFramesChange,
    readVectorChange,
    readVectorFromDoc,
    topmostIndex,
    writeElementInDoc,
} from '@workspace/lib/vector';
import { sealed } from '@workspace/ui/components/properties-panel';
import { useCallback, useRef, useState } from 'react';
import * as Y from 'yjs';
import {
    deleteCommentCardInDoc,
    duplicateElementsInDoc,
    reorderElementsInDoc,
    replaceElementInDoc,
} from './element-writes';
import {
    addFrameInDoc,
    deleteFrameInDoc,
    duplicateFrameInDoc,
    moveFrameInDoc,
    updateFramesInDoc,
    updateMetaInDoc,
} from './frame-writes';

// The UndoManager tracks only the null origin, so a write under this one, such as an arrow label's measured width,
// still reaches peers but is never an undo step of its own.
const UNTRACKED_ORIGIN = Symbol('vector-untracked-write');

export const useCanvasDoc = (ownerId: string, mountId: string, pathId: string, defaults: StyleDefaults) => {
    const [scene, setScene] = useState<VectorScene>({ elements: [], frames: [], meta: DEFAULT_SCENE_META });
    // The host's style table, read when an element is added, so the add callbacks never change.
    const defaultsRef = useRef(defaults);
    defaultsRef.current = defaults;

    // useCollabDoc makes and tears down the doc, the provider and the UndoManager. The UndoManager tracks the three
    // scene roots, the elements, frames and meta, so a write under UNTRACKED_ORIGIN escapes it.
    const {
        docRef,
        doc: yjsDoc,
        provider,
        undoManager,
        synced,
        offline,
        loaded,
        storageUnavailable,
        storageGone,
        loadError,
        unsyncedEdits,
    } = useCollabDoc({
        ownerId,
        mountId,
        pathId,
        undoScope: (doc) => [doc.getMap('elements'), doc.getMap('frames'), doc.getMap('meta')],
        onInit: ({ doc }) => {
            const elementsMap = doc.getMap('elements');
            const framesMap = doc.getMap('frames');
            const metaMap = doc.getMap('meta');
            // The scene last handed to React, which can still be a render behind when the next change comes.
            let latest = readVectorFromDoc(doc);
            setScene(latest);
            const updateReactState = (next: VectorScene) => {
                latest = next;
                setScene(next);
            };
            const readScene = () => updateReactState(readVectorFromDoc(doc));
            const readElements = (events: Y.YEvent<Y.AbstractType<unknown>>[]) =>
                updateReactState(readVectorChange(doc, latest, events));
            const readFrames = (events: Y.YEvent<Y.AbstractType<unknown>>[]) =>
                updateReactState(readFramesChange(doc, latest, events));
            elementsMap.observeDeep(readElements);
            framesMap.observeDeep(readFrames);
            metaMap.observeDeep(readScene);
            return () => {
                elementsMap.unobserveDeep(readElements);
                framesMap.unobserveDeep(readFrames);
                metaMap.unobserveDeep(readScene);
            };
        },
    });

    // One transaction, so a paste is one undo step. The keys run on above the current top in the caller's order, and
    // the ids come back in it, so a paste can select them.
    const addElements = useCallback((partials: readonly NewVectorElement[]): string[] => {
        const doc = docRef.current;
        if (!doc || partials.length === 0) return [];
        const ids: string[] = [];
        doc.transact(() => {
            const keys = generateNKeysBetween(topmostIndex(doc.getMap('elements')), null, partials.length);
            for (const [i, partial] of partials.entries()) {
                ids.push(writeElementInDoc(doc, partial, keys[i], defaultsRef.current));
            }
        });
        return ids;
    }, []);

    const addElement = useCallback(
        (partial: NewVectorElement): string | undefined => addElements([partial])[0],
        [addElements],
    );

    // One transaction, so a group move is one undo step and one broadcast. An id a peer deleted mid-gesture writes
    // nothing.
    const updateElements = useCallback(
        (patches: readonly { id: string; fields: VectorElementPatch }[], origin: unknown = null) => {
            const doc = docRef.current;
            if (!doc) return;
            doc.transact(() => {
                const elementsMap = doc.getMap('elements');
                const patchedIds = new Set<string>();
                for (const { id, fields } of patches) {
                    const element = elementsMap.get(id);
                    if (!(element instanceof Y.Map)) continue;
                    for (const [field, value] of Object.entries(fields)) {
                        if (field === 'id' || field === 'type' || value === undefined) continue;
                        if (ELEMENT_FIELDS.includes(field)) element.set(field, value);
                    }
                    patchedIds.add(id);
                }
                // Arrows follow their bound shapes in the same transaction, so every caller, such as a nudge or an
                // align, moves them in the same undo step and broadcast.
                followBoundArrows(elementsMap, patchedIds);
            }, origin);
        },
        [],
    );

    const updateElement = useCallback(
        (id: string, fields: VectorElementPatch) => updateElements([{ id, fields }]),
        [updateElements],
    );

    // A fixup the user never undoes as a step of its own, such as an arrow label's measured width. Peers still get it.
    const updateElementsUntracked = useCallback(
        (patches: readonly { id: string; fields: VectorElementPatch }[]) => updateElements(patches, UNTRACKED_ORIGIN),
        [updateElements],
    );

    const updateElementUntracked = useCallback(
        (id: string, fields: VectorElementPatch) => updateElementsUntracked([{ id, fields }]),
        [updateElementsUntracked],
    );

    const deleteElements = useCallback((ids: readonly string[], origin: unknown = null) => {
        const doc = docRef.current;
        if (!doc) return;
        doc.transact(() => {
            const elementsMap = doc.getMap('elements');
            for (const id of ids) elementsMap.delete(id);
        }, origin);
    }, []);

    // Every image of a file whose upload failed, on any frame and copies included. ⌘Z must not bring them back as a step
    // of its own, and peers still get the delete.
    const deleteImagesUntracked = useCallback(
        (mediaName: string) => {
            const elements = docRef.current ? [...docRef.current.getMap('elements')] : [];
            const named = elements.filter(([, el]) => el instanceof Y.Map && el.get('mediaName') === mediaName);
            deleteElements(
                named.map(([id]) => id),
                UNTRACKED_ORIGIN,
            );
        },
        [deleteElements],
    );

    const duplicateElements = useCallback(
        (ids: readonly string[], dx: number, dy: number): string[] =>
            docRef.current ? duplicateElementsInDoc(docRef.current, ids, dx, dy) : [],
        [],
    );

    const replaceElement = useCallback(
        (id: string, partials: readonly NewVectorElement[]): string[] =>
            docRef.current ? replaceElementInDoc(docRef.current, id, partials, defaultsRef.current) : [],
        [],
    );

    const reorderElements = useCallback((ids: readonly string[], selectedIds: readonly string[], op: ZOp) => {
        if (docRef.current) reorderElementsInDoc(docRef.current, ids, selectedIds, op);
    }, []);

    const deleteCommentCard = useCallback((cardId: string) => {
        if (docRef.current) deleteCommentCardInDoc(docRef.current, cardId, UNTRACKED_ORIGIN);
    }, []);

    // The frame writes. Each is a discrete op, so each is sealed: adding a page and then renaming it are two undo
    // steps. Adding and duplicating return the new frame's id, so the caller can show it.
    const addFrame = useCallback(
        (afterId: string | null) => {
            const doc = docRef.current;
            return doc ? sealed(undoManager, () => addFrameInDoc(doc, afterId)) : undefined;
        },
        [undoManager],
    );

    const deleteFrame = useCallback(
        (id: string) => {
            const doc = docRef.current;
            if (doc) sealed(undoManager, () => deleteFrameInDoc(doc, id));
        },
        [undoManager],
    );

    const duplicateFrame = useCallback(
        (id: string) => {
            const doc = docRef.current;
            return doc ? sealed(undoManager, () => duplicateFrameInDoc(doc, id)) : undefined;
        },
        [undoManager],
    );

    // `afterId` null moves the frame to the front.
    const moveFrame = useCallback(
        (id: string, afterId: string | null) => {
            const doc = docRef.current;
            if (doc) sealed(undoManager, () => moveFrameInDoc(doc, id, afterId));
        },
        [undoManager],
    );

    const updateFrames = useCallback(
        (patches: { id: string; fields: Partial<VectorFrame> }[]) => {
            const doc = docRef.current;
            if (doc) sealed(undoManager, () => updateFramesInDoc(doc, patches));
        },
        [undoManager],
    );

    const updateFrame = useCallback(
        (id: string, fields: Partial<VectorFrame>) => updateFrames([{ id, fields }]),
        [updateFrames],
    );

    // The scene's own settings. Sealed like the frame ops: picking a background is a discrete op, and
    // unsealed it would merge into whatever the user did in the half second before it.
    const updateMeta = useCallback(
        (fields: Partial<VectorMeta>) => {
            const doc = docRef.current;
            if (doc) sealed(undoManager, () => updateMetaInDoc(doc, fields));
        },
        [undoManager],
    );

    return {
        elements: scene.elements,
        frames: scene.frames,
        meta: scene.meta,
        addElement,
        addElements,
        updateElement,
        updateElementUntracked,
        updateElements,
        updateElementsUntracked,
        deleteElements,
        deleteImagesUntracked,
        duplicateElements,
        replaceElement,
        reorderElements,
        deleteCommentCard,
        addFrame,
        deleteFrame,
        duplicateFrame,
        moveFrame,
        updateFrame,
        updateFrames,
        updateMeta,
        undoManager,
        // For awareness: the cursors and the remote selections.
        provider,
        // The live Y.Doc, for the comments in its `comments` map. It is null until the effect runs, before `loaded`.
        yjsDoc,
        synced,
        offline,
        // True from the first load on. The editor shows its loading screen on this, not on `synced`, so a dropped
        // connection never unmounts the canvas and its selection and previews survive.
        loaded,
        storageUnavailable,
        storageGone,
        loadError,
        unsyncedEdits,
    };
};

// Everything a canvas host owns of its document: the scene, every writer and the collab state. The editor takes it
// whole rather than as a prop per writer.
export type CanvasDoc = ReturnType<typeof useCanvasDoc>;

// Glues every bound arrow a patch touched back to its shapes in the same transaction, so a nudge or rotate of a bound
// arrow alone doesn't leave its ends loose until the shape next moves.
function followBoundArrows(elementsMap: Y.Map<unknown>, patchedIds: ReadonlySet<string>): void {
    const touched = [...patchedIds].some((id) => {
        const m = elementsMap.get(id);
        if (!(m instanceof Y.Map)) return false;
        const type = m.get('type');
        if (isVectorElementType(type) && ELEMENT_KINDS[type].capabilities.bindable) return true;
        return type === 'arrow' && Boolean(m.get('startBinding') || m.get('endBinding'));
    });
    if (!touched) return;

    // Only the arrows are read, not the scene. This runs inside every gesture's transaction, and the reverse index
    // needs nothing but each arrow's two bindings. A scene without arrows stops here.
    const arrowById = new Map<string, VectorArrowElement>();
    for (const value of elementsMap.values()) {
        if (!(value instanceof Y.Map) || value.get('type') !== 'arrow') continue;
        const el = readElementFromFields(value);
        if (el?.type === 'arrow') arrowById.set(el.id, el);
    }
    if (arrowById.size === 0) return;

    const bound = arrowsBoundTo([...arrowById.values()]);
    const arrows = new Set<VectorArrowElement>();
    for (const id of patchedIds) {
        for (const aid of bound.get(id) ?? []) {
            const arrow = arrowById.get(aid);
            if (arrow) arrows.add(arrow);
        }
        const patched = arrowById.get(id);
        if (patched && (patched.startBinding !== '' || patched.endBinding !== '')) arrows.add(patched);
    }
    if (arrows.size === 0) return;

    // The other half of what followBindings reads: the shapes those arrows dock on, and only those, because it looks
    // up nothing but the arrow's own two bindings. A binding whose shape is gone reads as an unbound end.
    const byId = new Map<string, VectorElement>();
    for (const arrow of arrows) {
        for (const binding of [arrow.startBinding, arrow.endBinding]) {
            const target = parseBinding(binding);
            if (!target || byId.has(target.elementId)) continue;
            const el = readElementFromFields(elementsMap.get(target.elementId));
            if (el) byId.set(el.id, el);
        }
    }
    for (const arrow of arrows) {
        const next = followBindings(arrow, byId);
        const arrowMap = elementsMap.get(arrow.id);
        if (!next || !(arrowMap instanceof Y.Map)) continue;
        arrowMap.set('x', next.x);
        arrowMap.set('y', next.y);
        arrowMap.set('width', next.width);
        arrowMap.set('height', next.height);
        arrowMap.set('points', next.points);
        // The pinned segments move with the arrow's new origin, so they keep their place in the scene while the bound
        // end follows the shape. An arrow without pins stores ''.
        arrowMap.set('fixedSegments', next.fixedSegments);
    }
}
