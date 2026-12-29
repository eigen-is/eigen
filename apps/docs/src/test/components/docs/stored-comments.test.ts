// A comment on text as Yjs holds it. One from before comments could overlap has the plain key `comment`. Today each
// comment has a key of its own, so that two on the same words both stay, and the first edit of an old paragraph moves
// its key. Through that edit, a colleague's and an undo, no comment may get lost, doubled or stay behind after a delete.
import { afterEach, expect, test } from 'bun:test';
import { commentCardIdsIn } from '@workspace/lib/docs/eigendoc';
import { linkedDocs } from '@workspace/lib/test/linked-docs';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const Y = await import('yjs');
const { yUndoPluginKey, yXmlFragmentToProsemirrorJSON } = await import('@tiptap/y-tiptap');
const { addCommentAnchor, nodeCommentCardIds, removeCommentAnchors } = await import(
    '../../../components/docs/extensions/comment-mark'
);
const { createDocUndoManager } = await import('../../../components/docs/page-setup');
const { destroyDocEditors, mountDocEditor } = await import('../../fixtures/doc-editor');

type TestEditor = ReturnType<typeof mountDocEditor>;
type TestDoc = Parameters<typeof mountDocEditor>[0];

afterEach(destroyDocEditors);

const mount = (doc: TestDoc) =>
    mountDocEditor(doc, { undoManager: createDocUndoManager(doc), cardIds: () => new Set() });

// 'word here', with the old comment c1 on 'word'.
function writeOldParagraph(doc: TestDoc) {
    const paragraph = new Y.XmlElement('paragraph');
    const text = new Y.XmlText();
    paragraph.insert(0, [text]);
    doc.transact(() => {
        doc.getXmlFragment('default').insert(0, [paragraph]);
        text.insert(0, 'word', { comment: { cardId: 'c1' } });
        text.insert(4, ' here', { comment: null });
    });
}

function twoTabs() {
    const { mine, theirs, apart } = linkedDocs();
    writeOldParagraph(mine);
    const me = mount(mine);
    const peer = mount(theirs);
    // What every reader sees: both tabs, one that opens the doc now, and the server.
    const everywhere = () => {
        const copy = new Y.Doc();
        Y.applyUpdate(copy, Y.encodeStateAsUpdate(mine));
        const shown = [me, peer, mount(copy)].map(commented);
        expect(shown[1]).toEqual(shown[0]);
        expect(shown[2]).toEqual(shown[0]);
        const onServer = commentCardIdsIn(yXmlFragmentToProsemirrorJSON(mine.getXmlFragment('default')));
        expect([...onServer].sort()).toEqual([...new Set(shown[0].flatMap(([, ...cards]) => cards))].sort());
        return shown[0];
    };
    return { mine, me, peer, apart, everywhere };
}

// Each text with its comments, one that is on it twice listed twice.
function commented(editor: TestEditor) {
    const found: string[][] = [];
    editor.state.doc.descendants((node) => {
        if (node.isText) found.push([node.text ?? '', ...nodeCommentCardIds(node)]);
    });
    return found;
}

type Edit = (editor: TestEditor) => void;
const type: Edit = (editor) => editor.view.dispatch(editor.state.tr.insertText('X', 8));
const add =
    (cardId: string, from: number, to: number): Edit =>
    (editor) => {
        editor.commands.setTextSelection({ from, to });
        addCommentAnchor(editor, cardId);
    };
const remove =
    (cardId: string): Edit =>
    (editor) =>
        removeCommentAnchors(editor, cardId);
const undo: Edit = (editor) => editor.commands.undo();
// Ends an undo step, so the next edit is one of its own.
const endStep: Edit = (editor) => yUndoPluginKey.getState(editor.state)?.undoManager.stopCapturing();
const nothing: Edit = () => {};

test('an old comment shows, and opening its doc writes nothing', () => {
    const doc = new Y.Doc();
    writeOldParagraph(doc);
    let writes = 0;
    doc.on('update', () => writes++);
    expect(commented(mount(doc))).toEqual([['word', 'c1'], [' here']]);
    expect(writes).toBe(0);
});

const OLD = [['word', 'c1'], [' here']];
const OVERLAPPED = [
    ['word', 'c1', 'c2'],
    [' here', 'c2'],
];
test.each<[string, { before: Edit; edit: Edit; from: string[][]; to: string[][] }]>([
    ['a letter typed beside it', { before: nothing, edit: type, from: OLD, to: [['word', 'c1'], [' heXre']] }],
    ['its delete', { before: nothing, edit: remove('c1'), from: OLD, to: [['word here']] }],
    ['a second comment over it', { before: nothing, edit: add('c2', 1, 10), from: OLD, to: OVERLAPPED }],
    [
        'its delete from under a second one',
        { before: add('c2', 1, 10), edit: remove('c1'), from: OVERLAPPED, to: [['word here', 'c2']] },
    ],
    ['the delete of a second one over it', { before: add('c2', 1, 10), edit: remove('c2'), from: OVERLAPPED, to: OLD }],
])(
    'an old comment: every tab and the server agree after %s, its undo and its redo',
    (_, { before, edit, from, to }) => {
        const { me, everywhere } = twoTabs();
        before(me);
        endStep(me);
        expect(everywhere()).toEqual(from);
        edit(me);
        expect(everywhere()).toEqual(to);
        me.commands.undo();
        expect(everywhere()).toEqual(from);
        me.commands.redo();
        expect(everywhere()).toEqual(to);
    },
);

test('two people take turns on an old comment, and each finds what the other left', () => {
    const { me, peer, everywhere } = twoTabs();
    type(me);
    add('c2', 1, 5)(peer);
    expect(everywhere()).toEqual([['word', 'c1', 'c2'], [' heXre']]);
    remove('c1')(me);
    expect(everywhere()).toEqual([['word', 'c2'], [' heXre']]);
    remove('c2')(peer);
    expect(everywhere()).toEqual([['word heXre']]);
});

test.each<[string, Edit, Edit, string[][]]>([
    ['both type', type, type, [['word', 'c1'], [' heXXre']]],
    ['one types while the other adds a comment', type, add('c2', 1, 5), [['word', 'c1', 'c2'], [' heXre']]],
    ['each adds a comment', add('c2', 1, 5), add('c3', 1, 5), [['word', 'c1', 'c2', 'c3'], [' here']]],
    ['each deletes it', remove('c1'), remove('c1'), [['word here']]],
])('an old comment: every tab and the server agree when %s at the same moment', (_, mine, theirs, expected) => {
    const { me, peer, apart, everywhere } = twoTabs();
    apart(() => {
        mine(me);
        theirs(peer);
    });
    expect(everywhere()).toEqual(expected);
});

// The undo brings the old key back as the other tab writes today's, so the words hold the same comment twice.
test('one delete takes off an old comment that a crossing undo left under both keys', () => {
    const { me, peer, apart, everywhere } = twoTabs();
    apart(() => {
        type(me);
        type(peer);
        endStep(peer);
        undo(peer);
    });
    expect(everywhere()).toEqual([['word', 'c1', 'c1'], [' heXre']]);
    remove('c1')(me);
    expect(everywhere()).toEqual([['word heXre']]);
});

// Accepted: the first edit writes today's key, which the other tab's delete doesn't know. Once a comment alone on its
// words has that key, a delete holds.
test('a delete that crosses the first edit of an old paragraph has to be done again, a later one holds', () => {
    const { me, peer, apart, everywhere } = twoTabs();
    const typeAndDelete = () =>
        apart(() => {
            type(me);
            remove('c1')(peer);
        });
    typeAndDelete();
    expect(everywhere()).toEqual([['word', 'c1'], [' heXre']]);
    typeAndDelete();
    expect(everywhere()).toEqual([['word heXXre']]);
});

// Yjs gives the two marks in another order to the tab that made them, and each place shows the first of a tie.
test('comments on equally much text are in the same order in every tab', () => {
    const { me, peer, everywhere } = twoTabs();
    remove('c1')(me);
    add('b', 5, 10)(me);
    add('a', 1, 6)(peer);
    add('c', 5, 6)(peer);
    remove('a')(me);
    add('a', 1, 6)(me);
    expect(everywhere()).toEqual([
        ['word', 'a'],
        [' ', 'a', 'b', 'c'],
        ['here', 'b'],
    ]);
});

test('text typed on after a new comment stays out of it when a colleague types in between', () => {
    const { me, peer, everywhere } = twoTabs();
    add('c2', 6, 10)(me);
    type(peer);
    me.view.dispatch(me.state.tr.insertText('!'));
    expect(everywhere()).toEqual([['word', 'c1'], [' '], ['heXre', 'c2'], ['!']]);
});
