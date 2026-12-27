import { expect, test } from 'bun:test';
import { Editor } from '@tiptap/core';
import { getDocExtensions } from '@workspace/lib/docs/eigendoc';
import { writeMathml } from '@workspace/math';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { AtomMarks } from '../../../../components/docs/extensions/atom-marks';
import { sampleChartParts } from '../../../fixtures/chart-parts';

// An equation reads its stored MathML with DOMParser.
installHappyDom();

const mathml = writeMathml([{ kind: 'identifier', text: 'x' }], 'x');
const equation = { type: 'equation', attrs: { mathml } };
const figure = { type: 'figure', attrs: { mediaName: 'a.png' } };
const footnote = {
    type: 'footnote',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'n', marks: [{ type: 'italic' }] }] }],
};

function editorWith(content: object[]) {
    return new Editor({
        extensions: [...getDocExtensions(), AtomMarks],
        content: { type: 'doc', content: [{ type: 'paragraph', content }] },
    });
}

const markedNodes = (editor: Editor) => {
    const marked: string[] = [];
    editor.state.doc.descendants((node) => {
        if (node.marks.length > 0) marked.push(node.type.name);
    });
    return marked;
};

// The Yjs binding would drop a mark on an atom, so the formatting would show until a reload and never reach a peer.
test('formatting a range around an equation marks the text and leaves the equation alone', () => {
    const editor = editorWith([{ type: 'text', text: 'a ' }, equation, { type: 'text', text: ' b' }]);
    editor.chain().selectAll().setBold().setColor('#ff0000').toggleHighlight().run();
    expect(markedNodes(editor)).toEqual(['text', 'text']);
    editor.destroy();
});

test('an equation inserted with a mark, as a paste inside a bold run gives it, loses the mark', () => {
    const editor = editorWith([{ type: 'text', text: 'a', marks: [{ type: 'bold' }] }]);
    editor.commands.insertContentAt(2, { ...equation, marks: [{ type: 'bold' }] });
    expect(editor.state.doc.firstChild?.lastChild?.type.name).toBe('equation');
    expect(markedNodes(editor)).toEqual(['text']);
    editor.destroy();
});

test('bold, colour and a link over a range containing a figure mark the text and leave the figure alone', () => {
    const editor = editorWith([{ type: 'text', text: 'a ' }, figure, { type: 'text', text: ' b' }]);
    editor.chain().selectAll().setBold().setColor('#ff0000').setLink({ href: 'https://example.com' }).run();
    expect(markedNodes(editor)).toEqual(['text', 'text']);
    editor.destroy();
});

test('a figure inserted with a mark loses the mark', () => {
    const editor = editorWith([{ type: 'text', text: 'a', marks: [{ type: 'bold' }] }]);
    editor.commands.insertContentAt(2, { ...figure, marks: [{ type: 'bold' }] });
    expect(editor.state.doc.firstChild?.lastChild?.type.name).toBe('figure');
    expect(markedNodes(editor)).toEqual(['text']);
    editor.destroy();
});

test("a footnote inserted with a mark loses the mark, and its note's text keeps its own", () => {
    const editor = editorWith([{ type: 'text', text: 'a', marks: [{ type: 'bold' }] }]);
    editor.commands.insertContentAt(2, { ...footnote, marks: [{ type: 'bold' }] });
    expect(editor.state.doc.firstChild?.lastChild?.type.name).toBe('footnote');
    expect(markedNodes(editor)).toEqual(['text', 'text']);
    expect(editor.state.doc.firstChild?.lastChild?.firstChild?.firstChild?.marks.map((mark) => mark.type.name)).toEqual(
        ['italic'],
    );
    editor.destroy();
});

// Typed as ProseMirror types a key, which gives the text the caret's marks: the marks of what landed at `pos`.
const typeAt = (editor: Editor, pos: number, text: string) => {
    editor.commands.setTextSelection(pos);
    editor.view.dispatch(editor.state.tr.insertText(text));
    return editor.state.doc.nodeAt(pos)?.marks.map((mark) => mark.type.name);
};

// ProseMirror reads the caret's marks off the node before it, which an atom never has; Google Docs keeps the run's.
test.each([
    ['equation', equation, 3],
    ['figure', figure, 3],
    ['footnote', footnote, 7],
])('text typed right after an inline %s keeps the formatting of the run around it', (_name, atom, after) => {
    const bold = [{ type: 'bold' }, { type: 'italic' }];
    const editor = editorWith([
        { type: 'text', text: 'a', marks: bold },
        atom,
        { type: 'text', text: 'b', marks: bold },
    ]);
    expect(typeAt(editor, after, 'c')).toEqual(['bold', 'italic']);
    editor.destroy();
});

// With no text before it, the run is the text after.
test.each([
    ['before', 1],
    ['after', 2],
])('text typed %s an equation that starts its paragraph takes the marks of the text after it', (_side, pos) => {
    const editor = editorWith([equation, { type: 'text', text: 'b', marks: [{ type: 'bold' }] }]);
    expect(typeAt(editor, pos, 'c')).toEqual(['bold']);
    editor.destroy();
});

test('a link ends at an equation as at the end of plain text, and the bold around it runs on', () => {
    const linked = {
        type: 'text',
        text: 'a',
        marks: [{ type: 'bold' }, { type: 'link', attrs: { href: 'https://e.com' } }],
    };
    const withEquation = editorWith([linked, equation]);
    const plain = editorWith([linked]);
    expect(typeAt(withEquation, 3, 'c')).toEqual(['bold']);
    expect(typeAt(plain, 2, 'c')).toEqual(['bold']);
    withEquation.destroy();
    plain.destroy();
});

test('text typed after an equation inside a link joins the link', () => {
    const link = (href: string) => [{ type: 'link', attrs: { href } }];
    const around = (after: string) =>
        editorWith([
            { type: 'text', text: 'a', marks: link('https://e.com') },
            equation,
            { type: 'text', text: 'b', marks: link(after) },
        ]);
    const inside = around('https://e.com');
    const between = around('https://other.com');
    expect(typeAt(inside, 3, 'c')).toEqual(['link']);
    expect(typeAt(between, 3, 'c')).toEqual([]);
    inside.destroy();
    between.destroy();
});

test('bold turned off right after the equation stays off', () => {
    const editor = editorWith([{ type: 'text', text: 'a', marks: [{ type: 'bold' }] }, equation]);
    editor.commands.setTextSelection(3);
    editor.commands.unsetBold();
    editor.view.dispatch(editor.state.tr.insertText('c'));
    expect(editor.state.doc.nodeAt(3)?.marks).toEqual([]);
    editor.destroy();
});

test('bold over a range containing a page number marks the text, and one inserted with a mark loses it', () => {
    const pageNumber = { type: 'pageNumber', attrs: { kind: 'page' } };
    const editor = editorWith([{ type: 'text', text: 'a ' }, pageNumber, { type: 'text', text: ' b' }]);
    editor.chain().selectAll().setBold().run();
    editor.commands.insertContentAt(3, { ...pageNumber, marks: [{ type: 'italic' }] });
    expect(markedNodes(editor)).toEqual(['text', 'text']);
    editor.destroy();
});

test('bold and a comment over a range containing a chart mark the text, and one inserted with a mark loses it', () => {
    const chart = { type: 'chart', attrs: sampleChartParts('column') };
    const editor = editorWith([{ type: 'text', text: 'a ' }, chart, { type: 'text', text: ' b' }]);
    editor.chain().selectAll().setBold().setMark('comment', { cardId: 'card-1' }).run();
    editor.commands.insertContentAt(3, { ...chart, marks: [{ type: 'italic' }] });
    expect(markedNodes(editor)).toEqual(['text', 'text']);
    editor.destroy();
});
