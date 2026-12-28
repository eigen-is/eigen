// The notes field under the slide's background: what is typed lands on the slide shown, one visit to the field is one undo
// step, and stored notes that change show at once, but never under the caret.
import { afterEach, expect, test } from 'bun:test';
import type { VectorFrame } from '@workspace/lib/vector';
import { readVectorFromDoc, writeFrameInDoc } from '@workspace/lib/vector';
import type { LightEditor } from '@workspace/ui/components/editor/light-editor';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import type { ComponentProps } from 'react';
import * as Y from 'yjs';

installHappyDom();

const { act, createElement, useState } = await import('react');
const { holdCapture, PropertyGestureContext, sealed } = await import('@workspace/ui/components/properties-panel');
const { SlideNotesPanel } = await import('../../../components/slides/slide-notes-panel');

let unmount = async () => {};
afterEach(() => unmount());

// The panel over a real deck of two slides, written and undone as the editor does it.
async function renderPanel(notesOfA?: string) {
    const doc = new Y.Doc();
    writeFrameInDoc(doc, { id: 'a', index: 'a0', ...(notesOfA !== undefined && { notes: notesOfA }) });
    writeFrameInDoc(doc, { id: 'b', index: 'a1', notes: '<p>Notes of b</p>' });
    const undoManager = new Y.UndoManager(doc.getMap('frames'));
    const store = (id: string, fields: Partial<VectorFrame>) => {
        const frame = doc.getMap('frames').get(id);
        if (frame instanceof Y.Map) for (const [key, value] of Object.entries(fields)) frame.set(key, value);
    };
    const updateFrame = (id: string, fields: Partial<VectorFrame>) => sealed(undoManager, () => store(id, fields));
    const beginGesture = () => holdCapture(undoManager);
    let show = (_id: string) => {};
    function Host() {
        const [id, setId] = useState('a');
        const [scene, setScene] = useState(() => readVectorFromDoc(doc));
        useState(() => doc.on('update', () => setScene(readVectorFromDoc(doc))));
        show = setId;
        const frame = scene.frames.find((f) => f.id === id);
        return frame ? createElement(SlideNotesPanel, { frame, updateFrame }) : null;
    }
    ({ unmount } = await renderInDocument(
        createElement(PropertyGestureContext.Provider, { value: beginGesture }, createElement(Host)),
    ));
    return {
        undoManager,
        notes: () => readVectorFromDoc(doc).frames.map((frame) => frame.notes),
        show: (id: string) => act(async () => show(id)),
        // Another person's write, which the undo history here leaves alone.
        peer: (notes: string) => act(async () => doc.transact(() => store('a', { notes }), 'peer')),
        undo: () => act(async () => void undoManager.undo()),
    };
}

type Editor = Parameters<NonNullable<ComponentProps<typeof LightEditor>['onReady']>>[0]['editor'];

// Tiptap hangs its editor on the editable element.
function editor(): Editor {
    const editable: (HTMLElement & { editor?: Editor }) | null = document.querySelector('.ProseMirror');
    if (!editable?.editor) throw new Error('the panel rendered no field');
    return editable.editor;
}
const focus = () => act(async () => editor().view.dom.focus());
const blur = () => act(async () => editor().view.dom.blur());
const type = (text: string) => act(async () => void editor().commands.insertContent(text));

test('typing writes the notes of the slide, and a visit to the field is one undo step', async () => {
    const { notes, undoManager, undo } = await renderPanel();
    const label = editor().view.dom.getAttribute('aria-labelledby') ?? '';
    expect(document.getElementById(label)?.textContent).toBe('Speaker notes');
    await focus();
    await type('Hi ');
    await type('<strong>there</strong>');
    expect(notes()[0]).toBe('<p>Hi <strong>there</strong></p>');
    await blur();
    expect(undoManager.undoStack).toHaveLength(1);
    await undo();
    expect(notes()[0]).toBe('');
    expect(editor().getText()).toBe('');
});

test('a slide switch without a blur shows the new slide, writes to it, and starts a step of its own', async () => {
    const { notes, show, undo } = await renderPanel();
    await focus();
    await type('Draft of a');
    await show('b');
    expect(editor().getText()).toBe('Notes of b');
    await focus();
    await act(async () => void editor().commands.setContent('<p>Changed b</p>', { emitUpdate: true }));
    expect(notes()).toEqual(['<p>Draft of a</p>', '<p>Changed b</p>']);
    await undo();
    expect(notes()).toEqual(['<p>Draft of a</p>', '<p>Notes of b</p>']);
});

test('a visit that types nothing writes nothing, whatever spelling is stored', async () => {
    const stored = '<p><a href="https://example.com">site</a></p><ul><li><p>last</p></li></ul>';
    const { notes, undoManager } = await renderPanel(stored);
    await focus();
    await act(async () => void editor().commands.setTextSelection(3));
    await blur();
    expect(notes()[0]).toBe(stored);
    expect(undoManager.undoStack).toHaveLength(0);
});

test("a peer's notes show in a field without the focus, and wait while it has it", async () => {
    const { peer } = await renderPanel('<p>one</p>');
    await peer('<p>two</p>');
    expect(editor().getText()).toBe('two');
    await focus();
    const held = editor();
    await peer('<p>three</p>');
    expect(editor() === held && held.getText() === 'two').toBe(true);
    await blur();
    expect(editor().getText()).toBe('three');
});

test('the link field of the toolbar goes on with the same visit', async () => {
    const { peer, undoManager } = await renderPanel('<p>one</p>');
    await focus();
    await type('x');
    const toolbar = document.createElement('div');
    toolbar.dataset.slot = 'light-editor-toolbar';
    const field = toolbar.appendChild(document.createElement('input'));
    document.body.append(toolbar);
    const held = editor();
    await act(async () => field.focus());
    await peer('<p>two</p>');
    expect(editor() === held).toBe(true);
    expect(undoManager.captureTimeout).toBe(Number.POSITIVE_INFINITY);
    toolbar.remove();
});

test("the field's undo keys stay out of the canvas, and other keys pass", async () => {
    await renderPanel('<p>one</p>');
    const heard: string[] = [];
    const listen = (e: KeyboardEvent) => void heard.push(e.key);
    document.addEventListener('keydown', listen);
    for (const init of [
        { key: 'z', code: 'KeyZ' },
        { key: 's', code: 'KeyS' },
    ])
        for (const mod of [{ metaKey: true }, { ctrlKey: true }])
            await act(async () => {
                editor().view.dom.dispatchEvent(
                    new KeyboardEvent('keydown', { ...init, ...mod, bubbles: true, cancelable: true }),
                );
            });
    document.removeEventListener('keydown', listen);
    // Mod is one of the two, by platform.
    expect(heard.filter((key) => key === 'z')).toHaveLength(1);
    expect(heard.filter((key) => key === 's')).toHaveLength(2);
});
