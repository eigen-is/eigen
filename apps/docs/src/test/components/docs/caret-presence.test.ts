// A message on the live connection that changes nobody's caret leaves the editor alone, as each redraw of the carets
// costs a long document. Everything that does change a caret still draws it.
import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { offlinePresence, receivePeers } from '@workspace/ui/test/awareness-peers';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const Y = await import('yjs');
const { Editor } = await import('@tiptap/react');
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
const place = () => editor.view.dom.textContent;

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
    expect(place()).toBe('He\u2060Tom\u2060llo there');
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
