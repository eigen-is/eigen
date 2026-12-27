// A message on the live connection that changes nobody's caret leaves the editor alone, as each redraw of the carets
// costs a long document. Everything that does change a caret still draws it. What a peer has selected carries their color
// and name, a text box too, which guards patches/@tiptap%2Fy-tiptap@3.0.9.patch.
import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import type { Node as PMNode } from '@tiptap/pm/model';
import { offlinePresence, receivePeers } from '@workspace/ui/test/awareness-peers';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const Y = await import('yjs');
const { NodeSelection, TextSelection } = await import('@tiptap/pm/state');
const { CellSelection } = await import('@tiptap/pm/tables');
const { Editor } = await import('@tiptap/react');
const { absolutePositionToRelativePosition, ySyncPluginKey } = await import('@tiptap/y-tiptap');
const { docEditorOptions } = await import('../../../components/docs/doc-editor');
const { createDocUndoManager } = await import('../../../components/docs/page-setup');

const TOM = { name: 'Tom', color: '#aa3300', userId: 'tom' };

let provider: ReturnType<typeof offlinePresence>;
let editor: InstanceType<typeof Editor>;
let redraws = 0;

function mount() {
    const { doc } = provider;
    const built: InstanceType<typeof Editor> = new Editor({
        element: document.body.appendChild(document.createElement('div')),
        ...docEditorOptions({
            yDoc: doc,
            editable: true,
            target: { undoManager: createDocUndoManager(doc), cardIds: () => new Set() },
            caret: { provider, user: { name: 'Anna', color: '#0033aa', userId: 'anna' } },
            coarsePointer: false,
            media: () => {
                throw new Error('no media here');
            },
            editor: () => built,
        }),
    });
    return built;
}

// The carets are redrawn a turn after a message.
function receive(states: Parameters<typeof receivePeers>[1]) {
    receivePeers(provider, states);
    jest.advanceTimersByTime(1);
}

// A caret after `offset` letters of the only paragraph.
function caretAt(offset: number) {
    const paragraph = provider.doc.getXmlFragment('default').get(0);
    const text = paragraph instanceof Y.XmlElement && paragraph.firstChild;
    if (!(text instanceof Y.XmlText)) throw new Error('no text');
    const at = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, offset));
    return { anchor: at, head: at };
}

const carets = () => [...editor.view.dom.querySelectorAll('.collaboration-cursor__label')].map((el) => el.textContent);
const pageText = () => editor.view.dom.textContent;

beforeEach(() => {
    jest.useFakeTimers();
    provider = offlinePresence();
    editor = mount();
    editor.commands.setContent('<p>Hello there</p>');
    provider.awareness.setLocalStateField('cursor', caretAt(0));
    receive({ 7: { user: TOM, cursor: caretAt(5) } });
    redraws = 0;
    editor.on('transaction', () => redraws++);
});
afterEach(() => {
    // A redraw that still waits would keep the next test's from being asked for.
    jest.advanceTimersByTime(1);
    editor.destroy();
    provider.destroy();
    jest.useRealTimers();
});

test("a peer's view and mouse redraw nothing, and their caret stays", () => {
    receive({ 7: { user: TOM, cursor: caretAt(5), view: { part: 1 } } });
    receive({ 7: { user: TOM, cursor: caretAt(5), view: { part: 2 }, mouse: { x: 1 } } });
    expect(redraws).toBe(0);
    expect(carets()).toEqual(['Tom']);
});

test('what this tab shares itself redraws nothing, but its own caret does', () => {
    provider.awareness.setLocalStateField('view', { part: 1 });
    provider.awareness.setLocalStateField('mouse', { x: 1 });
    jest.advanceTimersByTime(1);
    expect(redraws).toBe(0);
    provider.awareness.setLocalStateField('cursor', caretAt(1));
    jest.advanceTimersByTime(1);
    expect(redraws).toBe(1);
});

test('a caret that moves, a peer who comes and one who leaves are drawn', () => {
    receive({ 7: { user: TOM, cursor: caretAt(2), view: { part: 1 } } });
    expect(pageText()).toBe('He\u2060Tom\u2060llo there');
    receive({ 8: { user: { ...TOM, name: 'Eva' }, cursor: caretAt(9) } });
    expect(carets()).toEqual(['Tom', 'Eva']);
    receive({ 7: null });
    expect(carets()).toEqual(['Eva']);
});

test('an editor that is gone listens to nobody', () => {
    editor.destroy();
    receive({ 7: { user: TOM, cursor: caretAt(2) } });
    expect(redraws).toBe(0);
});

const line = (...content: (string | object)[]) => ({
    type: 'paragraph',
    content: content.map((child) => (typeof child === 'string' ? { type: 'text', text: child } : child)),
});

// The state of a peer who made this selection.
function peer(name: string, select: (doc: PMNode) => { anchor: number; head: number }) {
    const { anchor, head } = select(editor.state.doc);
    const { type, binding } = ySyncPluginKey.getState(editor.state);
    const at = (pos: number) =>
        Y.relativePositionToJSON(absolutePositionToRelativePosition(pos, type, binding.mapping));
    return { user: { ...TOM, name }, cursor: { anchor: at(anchor), head: at(head) } };
}
const drawn = () => [...editor.view.dom.querySelectorAll<HTMLElement>('.ProseMirror-yjs-selection')];
const selectNode = (doc: PMNode, name: string) => {
    let found = -1;
    doc.descendants((node, pos) => {
        if (node.type.name === name) found = pos;
    });
    return NodeSelection.create(doc, found);
};
const nameOn = (el: HTMLElement) => el.style.getPropertyValue('--peer-name');

test.each([
    ['figure', { type: 'figure', attrs: { mediaName: 'a.png' } }],
    ['equation', { type: 'equation', attrs: { mathml: '' } }],
    ['textBox', { type: 'textBox', content: [line('In the box')] }],
    ['footnote', { type: 'footnote', content: [line('In the note')] }],
    ['horizontalRule', { type: 'horizontalRule' }],
])('a %s a peer selected carries their color and name, and none once they are gone', (name, node) => {
    const block = name === 'horizontalRule' ? node : line('Before ', node, ' after');
    editor.commands.setContent({ type: 'doc', content: [line('Above'), block, line('Below')] });
    receive({ 7: peer('Tom', (doc) => selectNode(doc, name)) });
    expect(drawn().map(nameOn)).toEqual(['"Tom"']);
    expect(drawn()[0].style.getPropertyValue('--peer-color')).toBe(TOM.color);
    expect(editor.view.nodeDOM(selectNode(editor.state.doc, name).from) === drawn()[0]).toBe(true);
    receive({ 7: null });
    expect(drawn().length).toBe(0);
});

test('a peer with one cell selected tints its text, not its paragraph', () => {
    const cell = { type: 'tableCell', content: [line('Milk')] };
    editor.commands.setContent({
        type: 'doc',
        content: [{ type: 'table', content: [{ type: 'tableRow', content: [cell] }] }],
    });
    receive({ 7: peer('Tom', (doc) => CellSelection.create(doc, 2)) });
    expect(drawn().map((el) => [el.tagName, el.textContent])).toEqual([['SPAN', 'Milk']]);
});

// The stylesheet hides the caret right after a frame, so that one must be of the person the frame names.
test.each([
    ['selected it too', (doc: PMNode) => selectNode(doc, 'textBox'), ['Tom', 'Eva']],
    [
        'has the caret after it',
        (doc: PMNode) => TextSelection.create(doc, selectNode(doc, 'textBox').to),
        ['Eva', 'Tom'],
    ],
])('a text box Eva selected, where Tom %s, has the caret of the one it names first', (_, toms, names) => {
    editor.commands.setContent({ type: 'doc', content: [line({ type: 'textBox', content: [line('Hi')] })] });
    receive({ 7: peer('Tom', toms), 8: peer('Eva', (doc) => selectNode(doc, 'textBox')) });
    expect(drawn().map(nameOn)).toEqual([`"${names[0]}"`]);
    expect(carets()).toEqual(names);
});

// The figure is from 7 to 8.
test.each([
    ['ends at it', 3, 8],
    ['starts at it', 7, 11],
    ['takes it backwards', 8, 7],
])('a figure in a selection of text that %s is not marked as selected alone', (_, anchor, head) => {
    const figure = { type: 'figure', attrs: { mediaName: 'a.png' } };
    editor.commands.setContent({ type: 'doc', content: [line('Before', figure, 'after')] });
    const alone = () => editor.view.dom.querySelectorAll('.ProseMirror-yjs-selectednode').length;
    receive({ 7: peer('Tom', (doc) => selectNode(doc, 'figure')) });
    expect(alone()).toBe(1);
    receive({ 7: peer('Tom', (doc) => TextSelection.create(doc, anchor, head)) });
    expect(alone()).toBe(0);
    expect(drawn().length).toBeGreaterThan(0);
});
