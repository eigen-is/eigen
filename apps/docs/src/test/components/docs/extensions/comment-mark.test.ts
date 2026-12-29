import { expect, test } from 'bun:test';
import type { JSONContent } from '@tiptap/core';
import { Editor, getSchema } from '@tiptap/core';
import type { Node } from '@tiptap/pm/model';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { prosemirrorJSONToYDoc, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import { softHighlight } from '@workspace/lib/constants/colors';
import { commentCardIdsIn, getDocExtensions } from '@workspace/lib/docs/eigendoc';
import { readLatex, writeMathml } from '@workspace/math';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { createLowlight } from 'lowlight';
import { setSearchState } from 'prosemirror-search';
import { AtomMarks } from '../../../../components/docs/extensions/atom-marks';
import {
    addCommentAnchor,
    CommentMark,
    canAnchorComment,
    commentAnchorText,
    nodeCommentCardIds,
    removeCommentAnchors,
    selectCommentAnchor,
    shownCardIdAt,
    updateCommentDecorations,
} from '../../../../components/docs/extensions/comment-mark';
import { buildDocSearchQuery, SearchHighlight } from '../../../../components/docs/prosemirror-search-highlight';

// An equation reads its stored MathML with DOMParser.
installHappyDom();

const schema = getSchema(getDocExtensions());
const x = [{ kind: 'identifier' as const, text: 'x' }];
const equation = (latex?: string, commentCardId: string | null = null) => ({
    type: 'equation',
    attrs: { mathml: writeMathml(x, latex), commentCardId },
});
const text = (t: string, ...marks: object[]) => ({ type: 'text', text: t, ...(marks.length > 0 ? { marks } : {}) });
const docOf = (...content: object[]) => ({ type: 'doc', content: [{ type: 'paragraph', content }] });

// Each inline node as its name or text, its cards by attribute and its cards by mark.
function anchors(doc: Node): [string, string | null, string | null][] {
    const result: [string, string | null, string | null][] = [];
    doc.descendants((node) => {
        if (!node.isInline) return;
        const marks = node.marks.filter((m) => m.type.name === 'comment').map((m) => m.attrs.cardId);
        result.push([node.text ?? node.type.name, node.attrs.commentCardId ?? null, marks.join(' + ') || null]);
    });
    return result;
}

test('a comment on an equation anchors by its attribute and quotes its linear form, or "Equation" when empty', () => {
    const typed = '\\frac{x}{2}';
    const doc = schema.nodeFromJSON(
        docOf({ type: 'equation', attrs: { mathml: writeMathml(readLatex(typed), typed), commentCardId: 'card-1' } }),
    );
    const node = doc.firstChild?.firstChild;
    expect(node && nodeCommentCardIds(node)).toEqual(['card-1']);
    expect(commentAnchorText(doc, 0, doc.content.size)).toBe('x/2');
    const bare = schema.nodeFromJSON(docOf({ type: 'equation', attrs: { mathml: '' } }));
    expect(commentAnchorText(bare, 0, bare.content.size)).toBe('Equation');
});

test('a comment on a text box alone reads as "Text box", leaving out its own text', () => {
    const box = {
        type: 'textBox',
        content: [{ type: 'paragraph', content: [text('Boxed')] }],
    };
    const doc = schema.nodeFromJSON(docOf(box));
    expect(commentAnchorText(doc, 0, doc.content.size)).toBe('Text box');
});

test('a comment on part of a text is titled by that part', () => {
    const doc = schema.nodeFromJSON(docOf(text('Hello world again')));
    expect(commentAnchorText(doc, 7, 12)).toBe('world');
});

test('a comment over a page number quotes its #', () => {
    const doc = schema.nodeFromJSON(docOf(text('Page '), { type: 'pageNumber', attrs: { kind: 'page' } }));
    expect(commentAnchorText(doc, 0, doc.content.size)).toBe('Page #');
});

test('a new card on an equation selected alone anchors as its attribute', () => {
    const editor = new Editor({
        extensions: [...getDocExtensions(), AtomMarks],
        content: docOf(text('a '), equation('x')),
    });
    editor.commands.setNodeSelection(3);
    addCommentAnchor(editor, 'card-1');
    expect(anchors(editor.state.doc)).toEqual([
        ['a ', null, null],
        ['equation', 'card-1', null],
    ]);
    editor.destroy();
});

// The editor's cards can change after it is gone, such as in the effect that runs as the page unmounts.
test('new comment colors for an editor that is gone are dropped', () => {
    const editor = new Editor({
        extensions: [...getDocExtensions({ exclude: ['comment'] }), CommentMark],
        content: docOf(text('a', { type: 'comment', attrs: { cardId: 'card-1' } })),
    });
    editor.destroy();
    expect(() =>
        updateCommentDecorations(editor, {
            resolvedIds: new Set(),
            colorMap: new Map([['card-1', '#123456']]),
            openId: null,
        }),
    ).not.toThrow();
});

// Resolved text has no highlight of its own, so the open thread's mark is what shows its place.
test("the open comment's text wears the open mark in place of its color, resolved too", () => {
    const comment = (cardId: string) => ({ type: 'comment', attrs: { cardId } });
    const editor = new Editor({
        element: document.body.appendChild(document.createElement('div')),
        extensions: [...getDocExtensions({ exclude: ['comment'] }), CommentMark],
        content: docOf(text('a', comment('card-1')), text('b', comment('card-2'))),
    });
    const colorMap = new Map([
        ['card-1', '#123456'],
        ['card-2', '#123456'],
    ]);
    const marked = () =>
        [...editor.view.dom.querySelectorAll('.comment-colored, .comment-open')].map(
            (el) => `${el.textContent}:${el.className}`,
        );
    updateCommentDecorations(editor, { resolvedIds: new Set(['card-1']), colorMap, openId: 'card-1' });
    expect(marked()).toEqual(['a:comment-open', 'b:comment-highlight comment-colored']);
    updateCommentDecorations(editor, { resolvedIds: new Set(['card-1']), colorMap, openId: null });
    expect(marked()).toEqual(['b:comment-highlight comment-colored']);
    editor.destroy();
});

// ProseMirror draws a comment and a match of Find in it as one span, where an inline background would hide the match.
test("a comment's color leaves the background to the stylesheet, so a match in it shows", () => {
    const editor = new Editor({
        element: document.body.appendChild(document.createElement('div')),
        extensions: [...getDocExtensions({ exclude: ['comment'] }), CommentMark, SearchHighlight],
        content: docOf(text('some words', { type: 'comment', attrs: { cardId: 'card-1' } })),
    });
    const colorMap = new Map([['card-1', '#123456']]);
    updateCommentDecorations(editor, { resolvedIds: new Set(), colorMap, openId: null });
    const query = buildDocSearchQuery('words', { matchCase: false, wholeWord: false, regex: false });
    editor.view.dispatch(setSearchState(editor.state.tr, query));
    const match = editor.view.dom.querySelector<HTMLElement>('.ProseMirror-search-match');
    expect(match?.classList.contains('comment-colored')).toBe(true);
    expect(match?.style.getPropertyValue('--comment-fill')).toBe(softHighlight('#123456'));
    expect(match?.style.backgroundColor).toBe('');
    editor.destroy();
});

// The key Insert › Comment shows: on selected text it adds a comment, elsewhere it opens the panel.
test('⌘⌥M adds a comment on selected text and otherwise toggles the panel', () => {
    const calls: string[] = [];
    const editor = new Editor({
        element: document.body.appendChild(document.createElement('div')),
        extensions: [
            ...getDocExtensions({ exclude: ['comment'] }),
            CommentMark.configure({
                onAddComment: () => calls.push('add'),
                onToggleComments: () => calls.push('panel'),
            }),
        ],
        content: docOf(text('words')),
    });
    // prosemirror-keymap reads the platform once, maybe before happy-dom's, so ⌘ or Ctrl, whichever it takes as Mod.
    const press = () =>
        [true, false].some((meta) => {
            const event = new KeyboardEvent('keydown', {
                key: 'm',
                altKey: true,
                metaKey: meta,
                ctrlKey: !meta,
                bubbles: true,
                cancelable: true,
            });
            editor.view.dom.dispatchEvent(event);
            return event.defaultPrevented;
        });
    editor.commands.setTextSelection({ from: 1, to: 6 });
    press();
    editor.commands.setTextSelection(2);
    press();
    expect(calls).toEqual(['add', 'panel']);
    editor.destroy();
});

// A mark on the equation would last only until reload.
test('a new card on text and an equation marks the text alone', () => {
    const editor = new Editor({
        extensions: [...getDocExtensions(), AtomMarks],
        content: docOf(text('a '), equation('x')),
    });
    editor.commands.setTextSelection({ from: 1, to: 4 });
    addCommentAnchor(editor, 'card-1');
    expect(anchors(editor.state.doc)).toEqual([
        ['a ', null, 'card-1'],
        ['equation', null, null],
    ]);
    editor.destroy();
});

// Each comment in turn over part of "one two six", as [card, from, to].
test.each<[string, [string, number, number][], [string, string | null][]]>([
    [
        'a sentence over a commented word',
        [
            ['word', 5, 8],
            ['all', 1, 12],
        ],
        [
            ['one ', 'all'],
            ['two', 'word + all'],
            [' six', 'all'],
        ],
    ],
    [
        'a word in a commented sentence',
        [
            ['all', 1, 12],
            ['word', 5, 8],
        ],
        [
            ['one ', 'all'],
            ['two', 'all + word'],
            [' six', 'all'],
        ],
    ],
    [
        'part of a commented text',
        [
            ['left', 1, 8],
            ['right', 5, 12],
        ],
        [
            ['one ', 'left'],
            ['two', 'left + right'],
            [' six', 'right'],
        ],
    ],
    [
        'the same words',
        [
            ['first', 5, 8],
            ['second', 5, 8],
        ],
        [
            ['one ', null],
            ['two', 'first + second'],
            [' six', null],
        ],
    ],
])('a new comment keeps the older ones: %s', (_, added, expected) => {
    const editor = new Editor({ extensions: getDocExtensions(), content: docOf(text('one two six')) });
    for (const [cardId, from, to] of added) {
        editor.commands.setTextSelection({ from, to });
        addCommentAnchor(editor, cardId);
    }
    expect(anchors(editor.state.doc).map(([words, , cards]) => [words, cards])).toEqual(expected);
    editor.destroy();
});

// Each run of text with its cards, and '/' where a new line starts.
function runs(editor: Editor): string[] {
    const found: string[] = [];
    editor.state.doc.descendants((node) => {
        if (node.isTextblock && found.length > 0) found.push('/');
        if (node.isText) found.push([node.text, ...nodeCommentCardIds(node).map((id) => `[${id}]`)].join(''));
    });
    return found;
}
// As a keypress does: the text replaces the selection and takes the caret's marks.
const typeText = (editor: Editor, typed: string) => editor.view.dispatch(editor.state.tr.insertText(typed));

test.each<[string, JSONContent | string, (editor: Editor) => void, string[]]>([
    [
        'a word in a line',
        '<p>one two six</p>',
        (editor) => editor.commands.setTextSelection({ from: 5, to: 8 }),
        ['one ', 'two[new]', '! six'],
    ],
    [
        'several lines',
        '<p>one</p><p>two</p>',
        (editor) => editor.commands.selectAll(),
        ['one[new]', '/', 'two[new]', '!'],
    ],
    [
        'a cell',
        '<table><tr><td>one</td></tr></table>',
        (editor) => editor.commands.setCellSelection({ anchorCell: 2 }),
        ['one[new]', '!', '/'],
    ],
    [
        'several cells',
        '<table><tr><td>one</td><td>two</td></tr></table>',
        (editor) => editor.commands.setCellSelection({ anchorCell: 2, headCell: 9 }),
        ['one[new]', '/', 'two[new]', '!', '/'],
    ],
    [
        'several cells, the last one empty',
        '<table><tr><td>one</td><td></td></tr></table>',
        (editor) => editor.commands.setCellSelection({ anchorCell: 2, headCell: 9 }),
        ['one[new]', '/', '!', '/'],
    ],
    [
        'a word in a commented sentence, which goes on',
        docOf(text('one two', { type: 'comment', attrs: { cardId: 'old' } })),
        (editor) => editor.commands.setTextSelection({ from: 5, to: 8 }),
        ['one [old]', 'two[new][old]', '![old]'],
    ],
])('text typed on after a new comment goes behind it: %s', (_, content, select, expected) => {
    const editor = new Editor({ extensions: getDocExtensions(), content });
    select(editor);
    addCommentAnchor(editor, 'new');
    typeText(editor, '!');
    expect(runs(editor)).toEqual(expected);
    editor.destroy();
});

test('a line started behind a commented word is not in its comment', () => {
    const editor = new Editor({
        extensions: getDocExtensions(),
        content: docOf(text('one '), text('two', { type: 'comment', attrs: { cardId: 'card-1' } })),
    });
    editor.commands.setTextSelection(8);
    editor.commands.splitBlock();
    typeText(editor, 'six');
    expect(runs(editor)).toEqual(['one ', 'two[card-1]', '/', 'six']);
    editor.destroy();
});

// A comment whose text is gone leaves the list with its thread, and nobody is told.
test('a commented word typed over keeps its comment', () => {
    const editor = new Editor({
        extensions: getDocExtensions(),
        content: docOf(text('one '), text('two', { type: 'comment', attrs: { cardId: 'card-1' } })),
    });
    editor.commands.setTextSelection({ from: 5, to: 8 });
    typeText(editor, 'six');
    expect(runs(editor)).toEqual(['one ', 'six[card-1]']);
    editor.destroy();
});

test('a new comment on a commented equation keeps the older one, and deleting one leaves the other', () => {
    const editor = new Editor({ extensions: getDocExtensions(), content: docOf(text('a'), equation('x', 'first')) });
    editor.commands.setNodeSelection(2);
    addCommentAnchor(editor, 'second');
    const onEquation = () => anchors(editor.state.doc)[1][1];
    expect(onEquation()).toBe('first second');
    removeCommentAnchors(editor, 'first');
    expect(onEquation()).toBe('second');
    removeCommentAnchors(editor, 'second');
    expect(onEquation()).toBeNull();
    editor.destroy();
});

// A text shows one card, the unresolved one on the least text, else none.
test.each<[string, string[], string | null, string[]]>([
    ['none resolved', [], null, ['one =all', 'two=word', ' six=all']],
    ["the word's resolved", ['word'], null, ['one =all', 'two=all', ' six=all']],
    ['both resolved', ['word', 'all'], null, []],
    [
        "the sentence's open, a click on the word still opens the word's",
        [],
        'all',
        ['one =all', 'two=word', ' six=all'],
    ],
])('overlapping comments show one card on each text: %s', async (_, resolved, openId, expected) => {
    const comment = (cardId: string) => ({ type: 'comment', attrs: { cardId } });
    const editor = new Editor({
        element: document.body.appendChild(document.createElement('div')),
        extensions: [...getDocExtensions({ exclude: ['comment'] }), CommentMark],
        content: docOf(
            text('one ', comment('all')),
            text('two', comment('all'), comment('word')),
            text(' six', comment('all')),
        ),
    });
    updateCommentDecorations(editor, { resolvedIds: new Set(resolved), colorMap: new Map(), openId });
    const shown: string[] = [];
    editor.state.doc.descendants((node, pos) => {
        if (!node.isText) return;
        const cardId = shownCardIdAt(editor.view.domAtPos(pos + 1).node.parentElement);
        if (cardId) shown.push(`${node.text}=${cardId}`);
    });
    expect(shown).toEqual(expected);
    editor.destroy();
});

test("a deleted card leaves no anchor: its text's mark, its figure's and its equation's attribute", () => {
    const editor = new Editor({
        extensions: getDocExtensions(),
        content: docOf(
            text('a', { type: 'comment', attrs: { cardId: 'card-1' } }),
            text(
                'b',
                { type: 'comment', attrs: { cardId: 'card-1' } },
                { type: 'comment', attrs: { cardId: 'card-2' } },
            ),
            { type: 'figure', attrs: { mediaName: 'a.png', commentCardId: 'card-1' } },
            equation('x', 'card-1'),
            equation('y', 'card-2'),
        ),
    });
    removeCommentAnchors(editor, 'card-1');
    expect(anchors(editor.state.doc)).toEqual([
        ['a', null, null],
        ['b', null, 'card-2'],
        ['figure', null, null],
        ['equation', null, null],
        ['equation', 'card-2', null],
    ]);
    editor.destroy();
});

test("a reveal of an equation's card selects the equation", () => {
    const editor = new Editor({
        extensions: getDocExtensions(),
        content: docOf(text('a '), equation('x', 'card-1')),
    });
    selectCommentAnchor(editor, 'card-1');
    const { selection } = editor.state;
    expect(selection instanceof NodeSelection && selection.node.type.name).toBe('equation');
    editor.destroy();
});

// A page number holds no card attribute, so a card never anchors on one by attribute.
test('a page number anchors no card by attribute, and a card on one selected alone sets none', () => {
    const editor = new Editor({
        extensions: [...getDocExtensions(), AtomMarks],
        content: docOf(text('a '), { type: 'pageNumber', attrs: { kind: 'page' } }),
    });
    const node = editor.state.doc.nodeAt(3);
    expect(node && nodeCommentCardIds(node)).toEqual([]);
    editor.commands.setNodeSelection(3);
    expect(addCommentAnchor(editor, 'card-1')).toBe(false);
    expect(anchors(editor.state.doc)).toEqual([
        ['a ', null, null],
        ['pageNumber', null, null],
    ]);
    editor.destroy();
});

test('a comment anchors on text or a node holding a card attribute, never on a page number alone', () => {
    const editor = new Editor({
        extensions: [...getDocExtensions(), AtomMarks],
        content: docOf(text('a '), equation('x'), { type: 'pageNumber', attrs: { kind: 'page' } }),
    });
    const anchorable = (selection: (doc: Node) => NodeSelection | TextSelection) => {
        editor.view.dispatch(editor.state.tr.setSelection(selection(editor.state.doc)));
        return canAnchorComment(editor.state);
    };
    expect(anchorable((doc) => TextSelection.create(doc, 1, 3))).toBe(true);
    expect(anchorable((doc) => TextSelection.create(doc, 2, 5))).toBe(true);
    expect(anchorable((doc) => NodeSelection.create(doc, 3))).toBe(true);
    expect(anchorable((doc) => NodeSelection.create(doc, 4))).toBe(false);
    expect(anchorable((doc) => TextSelection.create(doc, 4, 5))).toBe(false);
    expect(anchorable((doc) => TextSelection.create(doc, 2))).toBe(false);
    editor.destroy();
});

const code = { type: 'code' };
const codeLines = (...content: object[]) => ({ type: 'codeBlock', content });
const story = (type: string) => ({ type, content: docOf(text('Its own text')).content });
test.each<{ name: string; content: JSONContent; title: string; marked: string[] }>([
    { name: 'inline code alone', content: docOf(text('npm install', code)), title: '', marked: [] },
    {
        name: 'inline code between words',
        content: docOf(text('Use '), text('npm install', code), text(' to start')),
        title: 'Use to start',
        marked: ['Use ', ' to start'],
    },
    { name: 'inline code and a space', content: docOf(text('npm', code), text(' ')), title: '', marked: [' '] },
    { name: 'a code block', content: { type: 'doc', content: [codeLines(text('let x'))] }, title: '', marked: [] },
    {
        name: 'a code block between paragraphs',
        content: {
            type: 'doc',
            content: [...docOf(text('Before')).content, codeLines(text('let x')), ...docOf(text('After')).content],
        },
        title: 'Before After',
        marked: ['Before', 'After'],
    },
    {
        name: 'text that has a comment',
        content: docOf(text('old', { type: 'comment', attrs: { cardId: 'card-0' } })),
        title: 'old',
        marked: ['old'],
    },
    {
        name: 'a footnote between words',
        content: docOf(text('Claim'), story('footnote'), text(' and more')),
        title: 'Claim and more',
        marked: ['Claim', ' and more'],
    },
    {
        name: 'a text box between words',
        content: docOf(text('See '), story('textBox'), text(' here')),
        title: 'See Text box here',
        marked: ['See ', ' here'],
    },
])(
    'a comment over $name is offered, titled and drawn by its text that takes the mark',
    ({ content, title, marked }) => {
        const editor = new Editor({
            extensions: [...getDocExtensions({ lowlight: createLowlight() }), AtomMarks],
            content,
        });
        editor.commands.selectAll();
        expect(canAnchorComment(editor.state)).toBe(marked.length > 0);
        expect(commentAnchorText(editor.state.doc, 0, editor.state.doc.content.size)).toBe(title);
        expect(addCommentAnchor(editor, 'card-1')).toBe(marked.length > 0 ? undefined : false);
        expect(
            anchors(editor.state.doc).flatMap(([words, , cards]) => (cards?.includes('card-1') ? [words] : [])),
        ).toEqual(marked);
        editor.destroy();
    },
);

// The server reads the stored Yjs as JSON, with no editor, to keep the threads a doc still uses. A card the editor finds
// that the server's read missed would lose its thread.
test("the server's read of a stored doc finds the cards the editor finds", () => {
    const json = {
        type: 'doc',
        content: [
            {
                type: 'paragraph',
                content: [
                    text(
                        'Marked',
                        { type: 'comment', attrs: { cardId: 'card-text' } },
                        { type: 'comment', attrs: { cardId: 'card-over-it' } },
                    ),
                    // What only a forged peer writes.
                    text('Forged', { type: 'comment', attrs: { cardId: '' } }),
                    text('Forged', { type: 'comment', attrs: { cardId: 7 } }),
                    equation('x', 'card-equation'),
                    { type: 'figure', attrs: { mediaName: 'a.png', commentCardId: 'card-figure card-second' } },
                    { type: 'chart', attrs: { commentCardId: 'card-chart' } },
                ],
            },
            {
                type: 'paragraph',
                content: [
                    {
                        type: 'textBox',
                        attrs: { commentCardId: 'card-box' },
                        content: [
                            {
                                type: 'paragraph',
                                content: [text('Boxed', { type: 'comment', attrs: { cardId: 'card-in-box' } })],
                            },
                        ],
                    },
                ],
            },
        ],
    };
    const stored = prosemirrorJSONToYDoc(schema, json, 'default');
    const read = yXmlFragmentToProsemirrorJSON(stored.getXmlFragment('default'));

    const editorIds = new Set<string>();
    schema.nodeFromJSON(read).descendants((node) => {
        for (const cardId of nodeCommentCardIds(node)) editorIds.add(cardId);
    });
    expect(editorIds.size).toBe(8);
    expect([...commentCardIdsIn(read)].sort()).toEqual([...editorIds].sort());
    stored.destroy();
});
