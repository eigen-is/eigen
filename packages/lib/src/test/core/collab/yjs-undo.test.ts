// Guards patches/yjs@13.6.33.patch: each test fails without it. Yjs brings a deleted paragraph or shape back as a copy,
// and an older undo step then has to find its place in the copy, or do nothing once a peer deleted it.
import { expect, test } from 'bun:test';
import * as Y from 'yjs';

// Two tabs on one doc. Each edit is an undo step of its own.
function twoTabs() {
    const mine = new Y.Doc();
    const theirs = new Y.Doc();
    const send = (to: Y.Doc) => (update: Uint8Array, origin: unknown) => {
        if (origin !== 'peer') Y.applyUpdate(to, update, 'peer');
    };
    mine.on('update', send(theirs));
    theirs.on('update', send(mine));
    return { mine, theirs };
}

const paragraph = (text: string) => {
    const element = new Y.XmlElement('paragraph');
    element.insert(0, [new Y.XmlText(text)]);
    return element;
};

function textIn(fragment: Y.XmlFragment, index: number): Y.XmlText {
    const element = fragment.get(index);
    const text = element instanceof Y.XmlElement ? element.get(0) : null;
    if (!(text instanceof Y.XmlText)) throw new Error(`No text in paragraph ${index}`);
    return text;
}

test('an undo of a delete over two paragraphs brings one back when a peer deleted the other', () => {
    const { mine, theirs } = twoTabs();
    const page = mine.getXmlFragment('default');
    theirs.getXmlFragment('default').insert(0, [paragraph('Intro'), paragraph('Dear Ben'), paragraph('Thanks')]);
    const undoManager = new Y.UndoManager(page, { captureTimeout: 0 });

    mine.transact(() => {
        textIn(page, 1).delete(4, 4);
        page.delete(2, 1);
    });
    page.delete(1, 1);
    undoManager.undo();
    textIn(page, 1).insert(0, 'Oh ');
    undoManager.undo();
    // A new edit clears the redo stack, so nothing keeps the restored paragraph when the peer deletes it.
    textIn(page, 0).insert(0, 'An ');
    theirs.getXmlFragment('default').delete(1, 1);

    undoManager.undo();
    undoManager.undo();
    expect(page.toString()).toBe('<paragraph>Intro</paragraph><paragraph>Thanks</paragraph>');
    expect(theirs.getXmlFragment('default').toString()).toBe(page.toString());
});

test('an undo of a move of two shapes moves one back when a peer deleted the other', () => {
    const { mine, theirs } = twoTabs();
    const shapes = mine.getMap<Y.Map<number>>('elements');
    const peerShapes = theirs.getMap<Y.Map<number>>('elements');
    theirs.transact(() => {
        for (const id of ['a', 'b']) peerShapes.set(id, new Y.Map<number>([['x', 0]]));
    });
    const undoManager = new Y.UndoManager(shapes, { captureTimeout: 0 });

    mine.transact(() => {
        for (const id of ['a', 'b']) shapes.get(id)?.set('x', 10);
    });
    shapes.delete('a');
    undoManager.undo();
    shapes.get('a')?.set('x', 20);
    undoManager.undo();
    shapes.get('b')?.set('y', 5);
    peerShapes.delete('a');

    undoManager.undo();
    undoManager.undo();
    expect(shapes.toJSON()).toEqual({ b: { x: 0 } });
    expect(peerShapes.toJSON()).toEqual({ b: { x: 0 } });
});

test.each<[string, string, (text: () => Y.XmlText, undo: () => void) => void]>([
    [
        'typing inside a restored word',
        'three fo++ur',
        (text, undo) => {
            text().delete(6, 4);
            undo();
            text().insert(8, '++');
        },
    ],
    [
        'two overlapping deletes, each undone',
        'three four',
        (text, undo) => {
            text().delete(3, 3);
            undo();
            text().delete(5, 3);
            undo();
        },
    ],
])('an undo brings a deleted paragraph back in the same order in every tab, after %s', (_, expected, edit) => {
    const { mine, theirs } = twoTabs();
    const page = mine.getXmlFragment('default');
    theirs.getXmlFragment('default').insert(0, [paragraph('three four')]);
    const undoManager = new Y.UndoManager(page, { captureTimeout: 0 });

    edit(
        () => textIn(page, 0),
        () => undoManager.undo(),
    );
    page.delete(0, 1);
    undoManager.undo();
    expect(page.toString()).toBe(`<paragraph>${expected}</paragraph>`);
    expect(theirs.getXmlFragment('default').toString()).toBe(page.toString());
});
