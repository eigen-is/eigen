import { describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import {
    boardCardIds,
    getIdArray,
    getIdArrayRoot,
    getItemMapRoot,
    readBoard,
    restoreYjsDoc,
    writeCardToDoc,
} from '../../../core/collab/yjs-utils';
import { parseReference } from '../../../types/owner';

describe('restoreYjsDoc', () => {
    test('restores Y.Map content into a doc that already registered the type via getMap', () => {
        const live = new Y.Doc();
        live.getMap('state').set('marker', 'V2');

        const target = new Y.Doc();
        target.getMap('state').set('marker', 'V1');

        restoreYjsDoc(live, Y.encodeStateAsUpdate(target), { state: 'map' });

        expect(live.getMap('state').get('marker')).toBe('V1');
    });

    test('restores Y.Array content into a doc that already registered the type via getArray', () => {
        const live = new Y.Doc();
        live.getArray('ops').push([1, 2, 3]);

        const target = new Y.Doc();
        target.getArray('ops').push(['a', 'b']);

        restoreYjsDoc(live, Y.encodeStateAsUpdate(target), { ops: 'array' });

        expect(live.getArray('ops').toArray()).toEqual(['a', 'b']);
    });

    test('restores when types are AbstractType — live doc hydrated via Y.applyUpdate only', () => {
        // Regression: server-side CollabDocument's Y.Doc is populated by
        // loadYjsState (which is Y.applyUpdate under the hood). That leaves
        // top-level types as AbstractType, NOT Y.Map / Y.Array. The original
        // `instanceof` check failed for both branches → restoreYjsDoc was a
        // no-op for server-side restore.
        const seed = new Y.Doc();
        seed.getMap('state').set('marker', 'V2');
        seed.getArray('ops').push([1, 2, 3]);
        const live = new Y.Doc();
        Y.applyUpdate(live, Y.encodeStateAsUpdate(seed));
        for (const value of live.share.values()) {
            expect(value.constructor.name).toBe('AbstractType');
        }

        const target = new Y.Doc();
        target.getMap('state').set('marker', 'V1');
        target.getArray('ops').push(['a', 'b']);

        restoreYjsDoc(live, Y.encodeStateAsUpdate(target), { state: 'map', ops: 'array' });

        expect(live.getMap('state').get('marker')).toBe('V1');
        expect(live.getArray('ops').toArray()).toEqual(['a', 'b']);
    });

    test('emits exactly one update event covering the whole transaction', () => {
        const seed = new Y.Doc();
        seed.getMap('state').set('marker', 'V2');
        const live = new Y.Doc();
        Y.applyUpdate(live, Y.encodeStateAsUpdate(seed));

        const target = new Y.Doc();
        target.getMap('state').set('marker', 'V1');

        let updates = 0;
        live.on('update', () => {
            updates += 1;
        });
        restoreYjsDoc(live, Y.encodeStateAsUpdate(target), { state: 'map' });
        expect(updates).toBe(1);
    });

    test('restores Y.XmlFragment with nested XmlElement and XmlText (Tiptap shape)', () => {
        // Live doc has a single paragraph with text "Live".
        const live = new Y.Doc();
        const liveFrag = live.getXmlFragment('default');
        const liveP = new Y.XmlElement('paragraph');
        const liveT = new Y.XmlText();
        liveT.insert(0, 'Live');
        liveP.insert(0, [liveT]);
        liveFrag.insert(0, [liveP]);

        // Target doc has a heading + paragraph with formatted text.
        const target = new Y.Doc();
        const targetFrag = target.getXmlFragment('default');
        const heading = new Y.XmlElement('heading');
        heading.setAttribute('level', '1');
        const headingText = new Y.XmlText();
        headingText.insert(0, 'Title');
        heading.insert(0, [headingText]);
        const para = new Y.XmlElement('paragraph');
        const paraText = new Y.XmlText();
        paraText.insert(0, 'Body', { bold: true });
        para.insert(0, [paraText]);
        targetFrag.insert(0, [heading, para]);

        restoreYjsDoc(live, Y.encodeStateAsUpdate(target), { default: 'xmlfragment' });

        const restoredFrag = live.getXmlFragment('default');
        expect(restoredFrag.toString()).toBe(
            '<heading level="1">Title</heading><paragraph><bold>Body</bold></paragraph>',
        );
    });

    test('keeps a node attribute that is a number, a boolean or an object as it is', () => {
        const target = new Y.Doc();
        const toc = new Y.XmlElement('tableOfContents');
        target.getXmlFragment('default').insert(0, [toc]);
        // Yjs types a fragment's element attributes as strings, but y-tiptap writes each as its JSON value.
        const attrs = { levels: 2, pageNumbers: false, level1: { bold: true } };
        for (const [name, value] of Object.entries(attrs)) Reflect.apply(toc.setAttribute, toc, [name, value]);

        const live = new Y.Doc();
        restoreYjsDoc(live, Y.encodeStateAsUpdate(target), { default: 'xmlfragment' });

        const restored = live.getXmlFragment('default').get(0);
        const restoredAttrs: unknown = restored instanceof Y.XmlElement && restored.getAttributes();
        expect(restoredAttrs).toEqual(attrs);
    });

    test('restores XmlFragment when target side is AbstractType (server snapshot)', () => {
        // Mirror of the AbstractType regression for Map/Array, applied to XmlFragment.
        const seed = new Y.Doc();
        const seedFrag = seed.getXmlFragment('default');
        const seedP = new Y.XmlElement('paragraph');
        const seedT = new Y.XmlText();
        seedT.insert(0, 'Hello');
        seedP.insert(0, [seedT]);
        seedFrag.insert(0, [seedP]);

        // tempDoc-like: only Y.applyUpdate, never typed access — root stays AbstractType.
        const snapshotBytes = Y.encodeStateAsUpdate(seed);
        const live = new Y.Doc();
        Y.applyUpdate(live, snapshotBytes);
        expect(live.share.get('default')?.constructor.name).toBe('AbstractType');

        // Now mutate live, then restore back to the seed.
        live.getXmlFragment('default').delete(0, live.getXmlFragment('default').length);
        const newP = new Y.XmlElement('paragraph');
        const newT = new Y.XmlText();
        newT.insert(0, 'World');
        newP.insert(0, [newT]);
        live.getXmlFragment('default').insert(0, [newP]);

        restoreYjsDoc(live, snapshotBytes, { default: 'xmlfragment' });

        expect(live.getXmlFragment('default').toString()).toBe('<paragraph>Hello</paragraph>');
    });

    test('clears live root when target is empty', () => {
        const live = new Y.Doc();
        live.getMap('state').set('keep-me-not', 1);

        const target = new Y.Doc();
        target.getMap('state'); // declared but empty

        restoreYjsDoc(live, Y.encodeStateAsUpdate(target), { state: 'map' });

        expect([...live.getMap('state').keys()]).toEqual([]);
    });

    test('restores nested Y.Map inside Y.Map (sheets-style state)', () => {
        const live = new Y.Doc();
        const liveState = live.getMap('state');
        const liveInner = new Y.Map();
        liveInner.set('a', 1);
        liveState.set('inner', liveInner);

        const target = new Y.Doc();
        const targetState = target.getMap('state');
        const targetInner = new Y.Map();
        targetInner.set('b', 2);
        targetInner.set('c', 3);
        targetState.set('inner', targetInner);

        restoreYjsDoc(live, Y.encodeStateAsUpdate(target), { state: 'map' });

        const restoredInner = live.getMap('state').get('inner') as Y.Map<unknown>;
        expect(restoredInner.toJSON()).toEqual({ b: 2, c: 3 });
    });
});

describe('getItemMapRoot / getIdArrayRoot / getIdArray', () => {
    test('returns typed roots on a fresh doc', () => {
        const doc = new Y.Doc();
        const slides = getItemMapRoot(doc, 'slides');
        expect(slides).toBeInstanceOf(Y.Map);
        expect(slides.size).toBe(0);

        const slide = new Y.Map();
        slide.set('id', 'slide-1');
        slides.set('slide-1', slide);
        expect(getItemMapRoot(doc, 'slides').get('slide-1')).toBe(slide);
    });

    test('upgrades an AbstractType root left by Y.applyUpdate (server-side path)', () => {
        const seed = new Y.Doc();
        const seedSlide = new Y.Map();
        seedSlide.set('id', 'slide-1');
        seed.getMap('slides').set('slide-1', seedSlide);
        seed.getArray<string>('slideOrder').push(['slide-1']);

        const live = new Y.Doc();
        Y.applyUpdate(live, Y.encodeStateAsUpdate(seed));
        for (const value of live.share.values()) expect(value.constructor.name).toBe('AbstractType');

        expect(getItemMapRoot(live, 'slides').toJSON()).toEqual({ 'slide-1': { id: 'slide-1' } });
        expect(getIdArrayRoot(live, 'slideOrder').toArray()).toEqual(['slide-1']);
        expect(live.share.get('slides')).toBeInstanceOf(Y.Map);
        expect(live.share.get('slideOrder')).toBeInstanceOf(Y.Array);
    });

    test('reads a nested id array, and returns undefined for missing or non-array values', () => {
        const doc = new Y.Doc();
        const slides = getItemMapRoot(doc, 'slides');
        const slide = new Y.Map();
        const objectIds = new Y.Array<string>();
        objectIds.push(['obj-1', 'obj-2']);
        slide.set('objectIds', objectIds);
        slide.set('title', 'not an array');
        slides.set('slide-1', slide);

        expect(getIdArray(slide, 'objectIds')?.toArray()).toEqual(['obj-1', 'obj-2']);
        expect(getIdArray(slide, 'taskIds')).toBeUndefined();
        expect(getIdArray(slide, 'title')).toBeUndefined();
    });

    test('root id array reads as string[] without a cast', () => {
        const doc = new Y.Doc();
        getIdArrayRoot(doc, 'slideOrder').push(['a', 'b']);
        const order: string[] = getIdArrayRoot(doc, 'slideOrder').toArray();
        expect(order).toEqual(['a', 'b']);
    });

    test('throws on a genuine root type mismatch (fail loud on corruption)', () => {
        const doc = new Y.Doc();
        getItemMapRoot(doc, 'slides');
        expect(() => getIdArrayRoot(doc, 'slides')).toThrow();
    });
});

describe('boardCardIds', () => {
    // A card stays in use while some column lists it, even a column no tab shows, and an id with no card is no card.
    test('lists the ids a column holds that the tasks map holds as a card', () => {
        const doc = new Y.Doc();
        doc.transact(() => {
            const tasks = getItemMapRoot(doc, 'tasks');
            for (const id of ['on-board', 'unordered-column', 'off-board']) tasks.set(id, new Y.Map());
            tasks.set('not-a-card', 'scalar');

            const columns = getItemMapRoot(doc, 'columns');
            const listed = new Y.Map<unknown>();
            listed.set('taskIds', Y.Array.from(['on-board', 'not-a-card', 'gone']));
            columns.set('c1', listed);
            const unordered = new Y.Map<unknown>();
            unordered.set('taskIds', Y.Array.from(['unordered-column']));
            columns.set('c2', unordered);
            columns.set('c3', 'not-a-column');
            getIdArrayRoot(doc, 'columnOrder').push(['c1']);
        });

        expect([...boardCardIds(doc)].sort()).toEqual(['on-board', 'unordered-column']);
    });
});

// A card as the board stores one, with its thread.
function card(): Y.Map<unknown> {
    const map = new Y.Map<unknown>();
    map.set('chatName', 'thread.eigenchat');
    return map;
}

describe('readBoard', () => {
    test("reads a column's fields by type and skips a peer's scalar entry", () => {
        const doc = new Y.Doc();
        const columns = doc.getMap<unknown>('columns');
        doc.transact(() => {
            doc.getMap<unknown>('tasks').set('t1', card());

            const good = new Y.Map<unknown>();
            good.set('title', 'To Do');
            good.set('taskIds', Y.Array.from(['t1']));
            columns.set('c1', good);

            const malformed = new Y.Map<unknown>();
            malformed.set('title', 42);
            columns.set('c2', malformed);

            columns.set('c3', 'not-a-column');
        });

        expect(readBoard(doc).columns).toEqual({
            c1: { id: 'c1', title: 'To Do', taskIds: ['t1'] },
            c2: { id: 'c2', title: '', taskIds: [] },
        });
    });

    // The board looks up every listed column, so a column it could not read must not be listed. A card id stays while
    // it names a map, as the server's in-use rule counts it, and the board's join with the read cards drops the rest.
    test('lists only the columns it could read and the card ids that name a map', () => {
        const doc = new Y.Doc();
        doc.transact(() => {
            const tasks = doc.getMap<unknown>('tasks');
            tasks.set('t1', card());
            tasks.set('t2', 'not-a-card');
            tasks.set('t3', new Y.Map());

            const column = new Y.Map<unknown>();
            column.set('taskIds', Y.Array.from(['t1', 't2', 't3', 'gone']));
            const columns = doc.getMap<unknown>('columns');
            columns.set('c1', column);
            columns.set('c2', 'not-a-column');
            doc.getArray<string>('columnOrder').push(['c1', 'c2', 'gone', 'constructor']);
        });

        const board = readBoard(doc);
        expect(board.columnOrder).toEqual(['c1']);
        expect(board.columns.c1.taskIds).toEqual(['t1', 't3']);
    });

    // The server counts the cards boardCardIds finds as in use, and the board those it shows. A card the board shows that
    // the server missed would lose its thread, and one the server found that the board hides would keep one nobody sees.
    test('boardCardIds finds the cards the board shows', () => {
        const doc = new Y.Doc();
        doc.transact(() => {
            const tasks = doc.getMap<unknown>('tasks');
            for (const id of ['t1', 't2', 't3']) tasks.set(id, card());
            const columns = doc.getMap<unknown>('columns');
            const first = new Y.Map<unknown>();
            first.set('taskIds', Y.Array.from(['t1', 'gone']));
            columns.set('c1', first);
            const unordered = new Y.Map<unknown>();
            unordered.set('taskIds', Y.Array.from(['t2']));
            columns.set('c2', unordered);
            doc.getArray<string>('columnOrder').push(['c1']);
        });

        const shown = Object.values(readBoard(doc).columns).flatMap((column) => column.taskIds);
        expect(shown.length).toBe(2);
        expect(boardCardIds(doc)).toEqual(new Set(shown));
    });
});

describe('writeCardToDoc', () => {
    test('writes id/title/description/color/chatName/creator/createdAt into the named map', () => {
        const doc = new Y.Doc();
        writeCardToDoc(doc, 'comments', {
            id: 'c1',
            title: 't',
            description: 'd',
            color: '#ff0000',
            chatName: 'c1.eigenchat',
            creator: parseReference('alice@example.com')?.ref,
            createdAt: 1700000000000,
        });
        const y = doc.getMap<Y.Map<unknown>>('comments').get('c1')!;
        expect(y.get('id')).toBe('c1');
        expect(y.get('title')).toBe('t');
        expect(y.get('description')).toBe('d');
        expect(y.get('color')).toBe('#ff0000');
        expect(y.get('chatName')).toBe('c1.eigenchat');
        expect(y.get('creator')).toBe('alice@example.com');
        expect(y.get('createdAt')).toBe(1700000000000);
    });

    test('omits optional fields when not provided', () => {
        const doc = new Y.Doc();
        writeCardToDoc(doc, 'comments', { id: 'c2', title: '', description: '', chatName: 'c2.eigenchat' });
        const y = doc.getMap<Y.Map<unknown>>('comments').get('c2')!;
        expect(y.has('color')).toBe(false);
        expect(y.has('creator')).toBe(false);
        expect(y.has('createdAt')).toBe(false);
    });

    test('persists attachments only when non-empty', () => {
        const doc = new Y.Doc();
        writeCardToDoc(doc, 'comments', {
            id: 'c4',
            title: '',
            description: '',
            chatName: 'c4.eigenchat',
            attachments: ['a.png'],
        });
        expect(doc.getMap<Y.Map<unknown>>('comments').get('c4')!.get('attachments')).toEqual(['a.png']);

        writeCardToDoc(doc, 'comments', {
            id: 'c5',
            title: '',
            description: '',
            chatName: 'c5.eigenchat',
            attachments: [],
        });
        expect(doc.getMap<Y.Map<unknown>>('comments').get('c5')!.has('attachments')).toBe(false);
    });

    test('honours alternate mapName ("tasks" for stickies)', () => {
        const doc = new Y.Doc();
        writeCardToDoc(doc, 'tasks', { id: 'c3', title: '', description: '', chatName: 'c3.eigenchat' });
        expect(doc.getMap('tasks').has('c3')).toBe(true);
        expect(doc.getMap('comments').has('c3')).toBe(false);
    });
});
