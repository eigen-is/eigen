// Helpers over a collaborative app's Y.Doc. A version restore rebuilds the live doc's roots from a snapshot in one
// transaction, so connected peers converge through the normal update stream. Typed reads cover the item maps and id
// arrays that apps such as Slides and Stickies keep, and a Stickies board's columns with the cards it shows;
// writeCardToDoc writes one comment card. Callers include, for example, the server's collab document, which restores
// through it, the comment-card hooks and the Stickies board.

import type { CommentCard, CommentMapName } from '@workspace/lib/types/comments';
import type { YjsRootKind } from '@workspace/lib/types/drive';
import type { BoardData, ColumnItem } from '@workspace/lib/types/stickies';
import * as Y from 'yjs';

// A Y item belongs to the doc it was made in, so each value is rebuilt on the live doc rather than moved. Both docs'
// roots get their kind first, because Y.applyUpdate gives a root no concrete type and `instanceof` would misread it.
export function restoreYjsDoc(yjsDoc: Y.Doc, state: Uint8Array, roots: Record<string, YjsRootKind>): void {
    const tempDoc = new Y.Doc();
    Y.applyUpdate(tempDoc, state);

    for (const [name, kind] of Object.entries(roots)) {
        forceTypeRoot(yjsDoc, name, kind);
        forceTypeRoot(tempDoc, name, kind);
    }

    yjsDoc.transact(() => {
        for (const name of Object.keys(roots)) {
            const live = yjsDoc.share.get(name);
            const source = tempDoc.share.get(name);
            if (!live || !source) continue;
            replaceYType(live, source);
        }
    });
    tempDoc.destroy();
}

function forceTypeRoot(doc: Y.Doc, name: string, kind: YjsRootKind): void {
    switch (kind) {
        case 'map':
            doc.getMap(name);
            return;
        case 'array':
            doc.getArray(name);
            return;
        case 'text':
            doc.getText(name);
            return;
        case 'xmlfragment':
            doc.getXmlFragment(name);
            return;
        default: {
            const _exhaustive: never = kind;
            throw new Error(`forceTypeRoot: unhandled root kind ${_exhaustive}`);
        }
    }
}

// biome-ignore lint/suspicious/noExplicitAny: Y types are generic over their event; the walker narrows with instanceof
type AnyYType = Y.AbstractType<any>;

// What y-tiptap writes as a node's attribute: a JSON value, which Yjs keeps as it is.
type XmlAttributes = Record<string, object | string | number | boolean | null>;

// Clears `live` and fills it again with a deep clone of `source`. Both are of the same Y type, because forceTypeRoot
// gave both roots their kind first.
function replaceYType(live: AnyYType, source: AnyYType): void {
    if (live instanceof Y.XmlFragment && source instanceof Y.XmlFragment) {
        if (live.length) live.delete(0, live.length);
        const children = cloneXmlChildren(source);
        if (children.length) live.insert(0, children);
        return;
    }
    if (live instanceof Y.Map && source instanceof Y.Map) {
        for (const k of [...live.keys()]) live.delete(k);
        for (const [k, v] of source.entries()) {
            live.set(k, v instanceof Y.AbstractType ? cloneYType(v) : v);
        }
        return;
    }
    if (live instanceof Y.Array && source instanceof Y.Array) {
        if (live.length) live.delete(0, live.length);
        const items = source.toArray().map((v) => (v instanceof Y.AbstractType ? cloneYType(v) : v));
        if (items.length) live.push(items);
        return;
    }
    if (live instanceof Y.Text && source instanceof Y.Text) {
        if (live.length) live.delete(0, live.length);
        live.applyDelta(source.toDelta());
        return;
    }
    throw new Error(
        `restoreYjsDoc: root-type mismatch (live=${live.constructor.name}, source=${source.constructor.name})`,
    );
}

// A fresh copy that belongs to no doc yet. Yjs takes it into the doc once the caller inserts it into a live value.
// Y.XmlText extends Y.Text and Y.XmlElement extends Y.XmlFragment, so each subclass is checked before its parent.
function cloneYType(source: AnyYType): AnyYType {
    if (source instanceof Y.XmlElement) {
        const c = new Y.XmlElement<XmlAttributes>(source.nodeName);
        for (const [k, v] of Object.entries(source.getAttributes())) {
            c.setAttribute(k, v instanceof Y.AbstractType ? cloneYType(v) : v);
        }
        const children = cloneXmlChildren(source);
        if (children.length) c.insert(0, children);
        return c;
    }
    if (source instanceof Y.XmlText) {
        const c = new Y.XmlText();
        c.applyDelta(source.toDelta());
        return c;
    }
    if (source instanceof Y.XmlFragment) {
        const c = new Y.XmlFragment();
        const children = cloneXmlChildren(source);
        if (children.length) c.insert(0, children);
        return c;
    }
    if (source instanceof Y.Text) {
        const c = new Y.Text();
        c.applyDelta(source.toDelta());
        return c;
    }
    if (source instanceof Y.Map) {
        const c = new Y.Map();
        for (const [k, v] of source.entries()) {
            c.set(k, v instanceof Y.AbstractType ? cloneYType(v) : v);
        }
        return c;
    }
    if (source instanceof Y.Array) {
        const c = new Y.Array();
        const items = source.toArray().map((v) => (v instanceof Y.AbstractType ? cloneYType(v) : v));
        if (items.length) c.push(items);
        return c;
    }
    throw new Error(`restoreYjsDoc: cannot clone ${source.constructor.name}`);
}

// An XML fragment or element only takes XML elements and XML text as children, and cloneYType returns any Y type,
// so this checks each cloned child. No Eigen app uses Y.XmlHook.
function cloneXmlChildren(source: Y.XmlFragment | Y.XmlElement): (Y.XmlElement | Y.XmlText)[] {
    return source.toArray().map((child) => {
        const clone = cloneYType(child);
        if (clone instanceof Y.XmlElement || clone instanceof Y.XmlText) return clone;
        throw new Error(`restoreYjsDoc: XML child clone produced ${clone.constructor.name}`);
    });
}

// The entries stay unknown, because a peer can write a scalar where a map belongs, so every reader checks for a
// Y.Map. The root itself needs no check: doc.getMap gives an untyped root the map type in place.
export function getItemMapRoot(doc: Y.Doc, name: string): Y.Map<unknown> {
    return doc.getMap<unknown>(name);
}

// The caller opens the transaction, so the card and its anchor land in one undo step.
export function writeCardToDoc(doc: Y.Doc, mapName: CommentMapName, card: CommentCard): void {
    const y = new Y.Map<unknown>();
    y.set('id', card.id);
    y.set('title', card.title);
    y.set('description', card.description);
    if (card.color) y.set('color', card.color);
    y.set('chatName', card.chatName);
    if (card.creator) y.set('creator', card.creator);
    if (card.createdAt !== undefined) y.set('createdAt', card.createdAt);
    if (card.attachments?.length) y.set('attachments', card.attachments);
    getItemMapRoot(doc, mapName).set(card.id, y);
}

export function getIdArrayRoot(doc: Y.Doc, name: string): Y.Array<string> {
    return doc.getArray<string>(name);
}

export function getIdArray(map: unknown, field: string): Y.Array<string> | undefined {
    if (!(map instanceof Y.Map)) return undefined;
    const value = map.get(field);
    return value instanceof Y.Array ? value : undefined;
}

// The cards a stickies board shows: an id a column lists that the tasks map holds as a card. A card on no column is off
// the board, so its comment thread is no longer in use.
export function boardCardIds(doc: Y.Doc): Set<string> {
    const tasks = getItemMapRoot(doc, 'tasks');
    const ids = new Set<string>();
    for (const column of getItemMapRoot(doc, 'columns').values()) {
        for (const id of getIdArray(column, 'taskIds')?.toArray() ?? []) {
            if (tasks.get(id) instanceof Y.Map) ids.add(id);
        }
    }
    return ids;
}

// Lists only the columns it could read and the card ids that name a map, as the server's in-use rule does. The board
// joins those ids with the cards it reads, so a card that read skips drops out there.
export function readBoard(doc: Y.Doc): BoardData {
    const tasksMap = getItemMapRoot(doc, 'tasks');
    const columns: Record<string, ColumnItem> = {};
    for (const [id, columnMap] of getItemMapRoot(doc, 'columns')) {
        if (!(columnMap instanceof Y.Map)) continue;
        // A peer's non-string title would crash the column's render and the board's search.
        const title = columnMap.get('title');
        columns[id] = {
            id,
            title: typeof title === 'string' ? title : '',
            taskIds: (getIdArray(columnMap, 'taskIds')?.toArray() ?? []).filter(
                (taskId) => tasksMap.get(taskId) instanceof Y.Map,
            ),
        };
    }
    const columnOrder = getIdArrayRoot(doc, 'columnOrder')
        .toArray()
        .filter((id) => Object.hasOwn(columns, id));
    return { columns, columnOrder };
}
