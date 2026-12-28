// One factory builds the body's editor and each band's. A band's editor binds its own root with its own undo, its schema
// deletes the nodes a band leaves out and keeps every mark, a paste into it drops comment anchors, and an image pasted
// into it lands in that editor. A table is fitted to the text column of the page the doc holds, not the one on screen.
import { afterEach, describe, expect, jest, mock, spyOn, test } from 'bun:test';
import type { JSONContent } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { clickLink } from '@workspace/ui/test/click-link';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { answerUploads } from '../../fixtures/answered-upload';

installHappyDom();

const Y = await import('yjs');
const { Editor, EditorContent, getSchema } = await import('@tiptap/react');
const { default: Collaboration } = await import('@tiptap/extension-collaboration');
const { prosemirrorJSONToYXmlFragment, ySyncPluginKey, yUndoPluginKey } = await import('@tiptap/y-tiptap');
const { BAND_EXCLUDED_NODES, DEFAULT_PAGE_SETUP, getDocExtensions, linkCardAnchor, PAGE_ROOT, pagePx, pageRecord } =
    await import('@workspace/lib/docs/eigendoc');
const { FLAT_CHART_LOOK } = await import('@workspace/lib/charts');
const { writeEigenClipboard } = await import('@workspace/lib/clipboard');
const { linkDialogTarget } = await import('../../../components/docs/hooks/use-link-dialog');
const { createDocUndoManager } = await import('../../../components/docs/page-setup');
const { sampleChartParts } = await import('../../fixtures/chart-parts');
const { destroyDocEditors, linkedDocs, mountDocEditor } = await import('../../fixtures/doc-editor');

type Target = Parameters<typeof mountDocEditor>[1];

const pastedMediaName = mock(() => 'logo-copy.png');
afterEach(() => {
    destroyDocEditors();
    pastedMediaName.mockClear();
});

const mount = (doc: InstanceType<typeof Y.Doc>, target: Target) => mountDocEditor(doc, target, { pastedMediaName });

const HEADER = { field: 'header', onLeave: () => {} } as const;

const body = (doc: InstanceType<typeof Y.Doc>, cardIds: string[] = []) =>
    mount(doc, { undoManager: createDocUndoManager(doc), cardIds: () => new Set(cardIds) });

const commentIds = (json: JSONContent): unknown[] => [
    ...(json.marks ?? []).filter((mark) => mark.type === 'comment').map((mark) => mark.attrs?.['cardId']),
    ...(json.content ?? []).flatMap(commentIds),
];

test("a band's editor writes its own root and undoes only its own typing", () => {
    const doc = new Y.Doc();
    const undoManager = createDocUndoManager(doc);
    const page = mount(doc, { undoManager, cardIds: () => new Set() });
    const header = mount(doc, HEADER);

    page.commands.insertContent('Body');
    header.commands.insertContent('Acme');
    expect(doc.getXmlFragment('header').toString()).toBe('<paragraph>Acme</paragraph>');
    expect(page.getText()).toBe('Body');
    expect(undoManager.undoStack.length).toBe(1);

    expect(header.commands.undo()).toBe(true);
    expect(header.getText()).toBe('');
    expect(page.getText()).toBe('Body');
});

// A mark a band's schema lacked would delete the text a peer marked with it, so a band leaves out nodes only.
test("a band's schema has every mark of the body's and its nodes but BAND_EXCLUDED_NODES", () => {
    const doc = new Y.Doc();
    const page = body(doc);
    const header = mount(doc, HEADER);
    expect(Object.keys(header.schema.marks)).toEqual(Object.keys(page.schema.marks));
    expect(Object.keys(header.schema.nodes)).toEqual(
        Object.keys(page.schema.nodes).filter((name) => !BAND_EXCLUDED_NODES.has(name)),
    );
});

test("a band's editor deletes a node a band leaves out and keeps a comment's text", () => {
    const peer = new Y.Doc();
    const full = new Editor({
        extensions: [...getDocExtensions(), Collaboration.configure({ document: peer, field: 'header' })],
    });
    full.commands.setContent({
        type: 'doc',
        content: [
            {
                type: 'paragraph',
                content: [{ type: 'text', text: 'Noted', marks: [{ type: 'comment', attrs: { cardId: 'c1' } }] }],
            },
            { type: 'pageBreak' },
        ],
    });
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));
    full.destroy();

    const header = mount(doc, HEADER);
    // The peer's TrailingNode wrote a paragraph after the break.
    expect(header.getJSON().content?.map((node) => node.type)).toEqual(['paragraph', 'paragraph']);
    expect(header.state.doc.textContent).toBe('Noted');
    expect(commentIds(header.getJSON())).toEqual(['c1']);
    expect(doc.getXmlFragment('header').toString()).not.toContain('pageBreak');
});

// With no Equation panel to open, a phone's, Enter on a selected equation does what it does on a selected figure.
test('Enter on a selected equation with no Equation panel does what it does on a selected figure', () => {
    const enterOn = (leaf: JSONContent) => {
        const header = mount(new Y.Doc(), HEADER);
        header.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [leaf] }] });
        header.commands.setNodeSelection(1);
        header.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        return header.getJSON().content?.map((block) => block.content?.map((node) => node.type === leaf.type));
    };
    // A paragraph opens before the leaf, which stays.
    expect(enterOn({ type: 'equation', attrs: { mathml: '' } })).toEqual([undefined, [true]]);
    expect(enterOn({ type: 'figure', attrs: { mediaName: 'logo.png' } })).toEqual([undefined, [true]]);
});

// y-tiptap writes nothing while the doc reads as a fresh editor's one empty paragraph, so a root nobody wrote stays
// empty. A root that held something takes the edit that leaves that paragraph, even as the editor's first.
test.each([
    ['the body', 'default', body],
    ['a band', 'header', (doc: InstanceType<typeof Y.Doc>) => mount(doc, HEADER)],
] as const)('an edit that empties %s is saved, and opening it empty writes nothing', (_, field, open) => {
    const doc = new Y.Doc();
    const figure = new Y.XmlElement('figure');
    figure.setAttribute('mediaName', 'logo.png');
    const paragraph = new Y.XmlElement('paragraph');
    paragraph.insert(0, [figure]);
    doc.getXmlFragment(field).insert(0, [paragraph]);
    open(doc).commands.clearContent();
    expect(doc.getXmlFragment(field).toString()).toBe('<paragraph></paragraph>');

    const empty = new Y.Doc();
    open(empty).commands.focus('end');
    expect(empty.getXmlFragment(field).length).toBe(0);
});

// Two tabs on one doc. An update that throws as a tab applies it stops there, as in a socket's message handler.
function twoTabs(open: (doc: InstanceType<typeof Y.Doc>) => InstanceType<typeof Editor>) {
    const { mine, theirs } = linkedDocs((to, update) => {
        try {
            Y.applyUpdate(to, update, 'peer');
        } catch {}
    });
    return { a: open(mine), b: open(theirs), yA: mine };
}

const typeAtEnd = (editor: InstanceType<typeof Editor>, text: string) =>
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, text);

// y-tiptap replaces the whole doc for a peer's change, and the caret stays on its text.
test("another tab's edits around a link leave its card, which goes with the link", async () => {
    const { a, b } = twoTabs(body);
    const href = 'https://eigen.is';
    a.commands.insertContent([{ type: 'text', text: 'docs', marks: [{ type: 'link', attrs: { href } }] }]);
    const cardOn = () => linkCardAnchor(a.view)?.textContent;
    await clickLink(a, href);
    expect(cardOn()).toBe('docs');
    b.commands.insertContentAt(1, 'See the ');
    typeAtEnd(b, ' now');
    expect(a.getText()).toBe('See the docs now');
    expect(cardOn()).toBe('docs');
    b.chain().setTextSelection(10).unsetLink().run();
    expect(cardOn()).toBeUndefined();
});

// No editor has the focus, as when the find bar or a panel's button has it.
describe.each([
    ['the body', body, (page: InstanceType<typeof Editor>) => page],
    ['a band', (doc: InstanceType<typeof Y.Doc>) => mount(doc, HEADER), (band: InstanceType<typeof Editor>) => band],
    [
        "a note, whose undo is the body's",
        body,
        (page: InstanceType<typeof Editor>, doc: InstanceType<typeof Y.Doc>) =>
            mount(doc, { body: () => page, onLeave: () => {}, story: 'footnote' }),
    ],
] as const)('after an undo in %s', (_, open, undoIn) => {
    test("another tab's typing reaches both tabs and stays, in a text it made shorter", () => {
        const { a, b, yA } = twoTabs(open);
        typeAtEnd(a, 'The quick brown fox jumps over the lazy dog');
        yUndoPluginKey.getState(a.state)?.undoManager.stopCapturing();
        typeAtEnd(a, ' again');
        b.commands.deleteRange({ from: 5, to: 41 });
        undoIn(a, yA).commands.undo();
        b.commands.insertContentAt(1, 'See ');
        typeAtEnd(a, '!');
        expect([a.getText(), b.getText()]).toEqual(['See The dog!', 'See The dog!']);
    });

    test("another tab's typing leaves the caret where it was", () => {
        const { a, b, yA } = twoTabs(open);
        typeAtEnd(a, 'The dog');
        yUndoPluginKey.getState(a.state)?.undoManager.stopCapturing();
        typeAtEnd(a, ' again');
        a.commands.setTextSelection(2);
        undoIn(a, yA).commands.undo();
        typeAtEnd(b, '!');
        expect(a.getText()).toBe('The dog!');
        expect(a.state.selection.from).toBe(2);
    });
});

// Someone reads further down with the caret left behind, and only their own edits and undo bring them back to it.
test("another tab's typing doesn't scroll to the caret, and one's own scroll and undo do", () => {
    const { a, b } = twoTabs(body);
    typeAtEnd(a, 'The dog');
    // y-tiptap looks for the caret in the window only in a browser, which lib0 says Bun is not.
    ySyncPluginKey.getState(a.state).binding._isLocalCursorInView = () => true;
    a.view.focus();
    const scrollBy = spyOn(window, 'scrollBy').mockImplementation(() => {});
    const coords = spyOn(a.view, 'coordsAtPos').mockReturnValue({ left: 0, right: 0, top: -500, bottom: -480 });
    try {
        typeAtEnd(b, '!');
        expect(a.getText()).toBe('The dog!');
        expect(scrollBy.mock.calls.length).toBe(0);
        a.commands.scrollIntoView();
        expect(scrollBy.mock.calls.length).toBeGreaterThan(0);
        scrollBy.mockClear();
        a.commands.undo();
        expect(a.getText()).toBe('!');
        expect(scrollBy.mock.calls.length).toBeGreaterThan(0);
    } finally {
        scrollBy.mockRestore();
        coords.mockRestore();
    }
});

const tableCell = (text: string, attrs: Record<string, unknown> = {}) => ({
    type: 'tableCell',
    attrs,
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});
const tableAndCode = (rows: JSONContent[][], code: Record<string, unknown>) => ({
    type: 'doc',
    content: [
        { type: 'table', content: rows.map((content) => ({ type: 'tableRow', content })) },
        { type: 'codeBlock', attrs: code, content: [{ type: 'text', text: 'let x' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'end' }] },
    ],
});
const mergedTable = tableAndCode(
    [
        [tableCell('merged', { colspan: 3, rowspan: 2, colwidth: [100, 120, 0] }), tableCell('b', { colwidth: [80] })],
        [tableCell('c', { colwidth: [80] })],
        [
            tableCell('d', { colwidth: [100] }),
            tableCell('e', { colwidth: [120] }),
            tableCell('f'),
            tableCell('g', { colwidth: [80] }),
        ],
    ],
    { language: 'typescript' },
);

// getSchema's schema reads no value, so each is stored as a peer wrote it.
const plainSchema = getSchema(getDocExtensions({ lowlight: {} }));
const store = (doc: InstanceType<typeof Y.Doc>, json: JSONContent) =>
    prosemirrorJSONToYXmlFragment(plainSchema, json, doc.getXmlFragment('default'));

const firstStored = (doc: InstanceType<typeof Y.Doc>, node: string) => {
    const element = doc.getXmlFragment('default').querySelector(node);
    if (!(element instanceof Y.XmlElement)) throw new Error(`no ${node} stored`);
    return element;
};

function typeAfter(editor: InstanceType<typeof Editor>, text: string, typed: string) {
    let end = -1;
    editor.state.doc.descendants((node, pos) => {
        if (node.text === text) end = pos + node.nodeSize;
    });
    editor.commands.insertContentAt(end, typed);
}

// y-tiptap makes a node of any value a peer stored. The table's libraries, the width clamp and the highlighter trust
// it, and one that throws while the doc is open leaves the old doc, which the next edit writes over the peer's.
describe.each(['before the open', 'while it is open'])('a value no editor writes, stored %s', (when) => {
    test.each([
        ['tableCell', 'colwidth', 5, null],
        ['tableCell', 'colwidth', ['wide'], [0]],
        ['tableCell', 'colspan', '100%', 1],
        ['tableCell', 'colspan', 1001, 1],
        ['tableCell', 'colspan', 1.5, 1],
        ['tableCell', 'rowspan', 65_535, 1],
        ['codeBlock', 'language', 5, null],
        ['codeBlock', 'language', { a: 1 }, null],
    ])('a %s with %s %j draws whole, and an edit elsewhere and its undo leave it stored', (node, name, value, read) => {
        // The attribute goes on both, and a node keeps only those it has.
        const holding = (attrs: Record<string, unknown>) =>
            tableAndCode(
                [
                    [tableCell('a', attrs), tableCell('b')],
                    [tableCell('c'), tableCell('d')],
                ],
                attrs,
            );
        const forged = holding({ [name]: value });
        const doc = new Y.Doc();
        store(doc, when === 'before the open' ? forged : holding({}));
        const editor = body(doc);
        if (when === 'while it is open') {
            const peer = new Y.Doc();
            Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
            store(peer, forged);
            Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(doc)));
        }
        expect(editor.getJSON()).toEqual(plainSchema.nodeFromJSON(holding({ [name]: read })).toJSON());

        typeAfter(editor, 'end', '!');
        expect(doc.getXmlFragment('default').toString()).toEndWith('>end!</paragraph>');
        expect(firstStored(doc, node).getAttributes()).toHaveProperty(name, value);
        editor.commands.undo();
        expect(doc.getXmlFragment('default').toString()).toEndWith('>end</paragraph>');
        expect(firstStored(doc, node).getAttributes()).toHaveProperty(name, value);
    });
});

test("a sound table's and code block's stored attributes stay as they are through an edit and its undo", () => {
    const doc = new Y.Doc();
    store(doc, mergedTable);
    const before = doc.getXmlFragment('default').toString();
    const editor = body(doc);
    typeAfter(editor, 'd', '!');
    expect(doc.getXmlFragment('default').toString()).toBe(before.replace('>d<', '>d!<'));
    editor.commands.undo();
    expect(doc.getXmlFragment('default').toString()).toBe(before);
});

// y-tiptap compares a list by identity when it writes a node, so a copy would be stored again at each edit.
test("typing in a cell with sound widths doesn't store them again", () => {
    const doc = new Y.Doc();
    store(doc, mergedTable);
    const cell = firstStored(doc, 'tableCell');
    const widths = cell.getAttribute('colwidth');
    typeAfter(body(doc), 'merged', '!');
    expect(cell.toString()).toContain('merged!');
    expect(cell.getAttribute('colwidth')).toBe(widths);
});

// TipTap's link reads its address as a string, in every draw and every check of it.
test('a link whose stored address is no string opens with an empty one, and stays stored', () => {
    const linked = (text: string, href: unknown) => ({
        type: 'paragraph',
        content: [{ type: 'text', text, marks: [{ type: 'link', attrs: { href } }] }],
    });
    const doc = new Y.Doc();
    store(doc, { type: 'doc', content: [linked('forged', 5), linked('sound', 'https://eigen.is'), linked('end', '')] });
    const editor = body(doc);
    const hrefs: unknown[] = [];
    editor.state.doc.descendants((node) => {
        if (node.isText) hrefs.push(node.marks[0]?.attrs['href']);
    });
    expect(hrefs).toEqual(['', 'https://eigen.is', '']);
    editor.commands.setTextSelection(3);
    expect(linkDialogTarget(editor).href).toBe('');

    typeAfter(editor, 'sound', '!');
    expect(doc.getXmlFragment('default').toString()).toContain('sound</link>!');
    const [text] = firstStored(doc, 'paragraph').toArray();
    expect(text instanceof Y.XmlText && text.toDelta()[0].attributes.link.href).toBe(5);
});

// Web pages write it for a full-width cell, and a paste reads its HTML through another door than the Yjs binding.
test('a pasted cell that spans "100%" is one column wide', () => {
    const editor = body(new Y.Doc());
    editor.view.pasteHTML('<table><tr><td colspan="100%">a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>');
    const spans: unknown[] = [];
    editor.state.doc.descendants((node) => {
        if (node.type.name === 'tableCell') spans.push(node.attrs['colspan']);
    });
    expect(spans).toEqual([1, 1, 1, 1]);
});

// Comments don't reach a band, so a pasted anchor would mark text no card points at.
test('a paste into a band drops comment anchors; the body keeps those of its own cards', () => {
    const html = '<p><span data-comment-id="c1">Noted</span></p>';
    const doc = new Y.Doc();
    const header = mount(doc, HEADER);
    header.view.pasteHTML(html);
    expect(header.getText()).toBe('Noted');
    expect(commentIds(header.getJSON())).toEqual([]);

    const page = body(doc, ['c1']);
    page.view.pasteHTML(html);
    expect(commentIds(page.getJSON())).toEqual(['c1']);
});

// An image copied in another document, whose file has to be stored in this one's media/ first.
function pasteLogoItem(editor: InstanceType<typeof Editor>) {
    const event = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true });
    writeEigenClipboard(event, {
        version: 1,
        items: [
            {
                type: 'image',
                mediaName: 'logo.png',
                sourcePathId: 'p',
                sourceParentId: 'elsewhere',
                sourceOwnerId: 'o',
                sourceMountId: 'm',
                width: 120,
                height: 40,
            },
        ],
    });
    editor.view.dom.dispatchEvent(event);
}

test('an image pasted into a band lands in that editor, under the name its re-upload gives', () => {
    const doc = new Y.Doc();
    body(doc);
    const header = mount(doc, HEADER);
    pasteLogoItem(header);

    expect(pastedMediaName).toHaveBeenCalledTimes(1);
    expect(doc.getXmlFragment('header').toString()).toContain('mediaName="logo-copy.png"');
    expect(doc.getXmlFragment('default').toString()).not.toContain('logo');
});

// A chart from Sheets, Slides or Vector: the body places it within its text column, a band, which has no chart node,
// places nothing.
test('a chart item pastes into the body as a chart within the column, and into a band as nothing', async () => {
    const parts = sampleChartParts('column');
    const pasteChart = (editor: InstanceType<typeof Editor>) => {
        const event = new ClipboardEvent('paste', {
            clipboardData: new DataTransfer(),
            bubbles: true,
            cancelable: true,
        });
        writeEigenClipboard(event, {
            version: 1,
            items: [{ type: 'chart', parts, width: 2000, height: 1000, look: FLAT_CHART_LOOK }],
        });
        editor.view.dom.dispatchEvent(event);
    };
    const doc = new Y.Doc();
    pasteChart(mount(doc, HEADER));
    const page = body(doc);
    pasteChart(page);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const { width, margin } = pagePx(DEFAULT_PAGE_SETUP);
    const column = width - margin.left - margin.right;
    const charts: Record<string, unknown>[] = [];
    page.state.doc.descendants((node) => {
        if (node.type.name === 'chart') charts.push(node.attrs);
    });
    expect(charts).toMatchObject([{ ...sampleChartParts('column'), width: column, height: column / 2 }]);
    expect(doc.getXmlFragment('header').toString()).not.toContain('chart');
});

const withNote: JSONContent = {
    type: 'paragraph',
    content: [
        { type: 'text', text: 'Claim' },
        {
            type: 'footnote',
            content: [
                {
                    type: 'paragraph',
                    content: [
                        { type: 'text', text: 'See ' },
                        { type: 'text', text: 'Smith', marks: [{ type: 'bold' }] },
                    ],
                },
                { type: 'paragraph', content: [{ type: 'text', text: 'p. 4' }] },
            ],
        },
        { type: 'text', text: ' end.' },
    ],
};

// A cut and a copy with no image are ProseMirror's own; the clipboard carries its HTML.
function cutOrCopy(editor: InstanceType<typeof Editor>, type: 'cut' | 'copy'): string {
    const event = new ClipboardEvent(type, { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
    editor.view.dom.dispatchEvent(event);
    return event.clipboardData?.getData('text/html') ?? '';
}

test('a copied paragraph holding a note pastes as one paragraph with the note', () => {
    const page = body(new Y.Doc());
    page.commands.setContent({ type: 'doc', content: [withNote] });
    const copied = page.getJSON().content;
    page.commands.selectAll();
    const html = cutOrCopy(page, 'copy');

    const target = body(new Y.Doc());
    target.view.pasteHTML(html);
    expect(target.getJSON().content).toEqual(copied);
});

test('a cut takes the note with its paragraph, and undo brings both back', () => {
    const doc = new Y.Doc();
    const page = body(doc);
    page.commands.setContent({
        type: 'doc',
        content: [withNote, { type: 'paragraph', content: [{ type: 'text', text: 'After' }] }],
    });
    const undoManager = yUndoPluginKey.getState(page.state)?.undoManager;
    undoManager?.clear();
    const cut = page.getJSON().content?.[0];
    page.commands.setTextSelection({ from: 1, to: (page.state.doc.firstChild?.nodeSize ?? 0) - 1 });
    cutOrCopy(page, 'cut');
    expect(page.state.doc.firstChild?.childCount).toBe(0);
    page.commands.undo();
    expect(page.getJSON().content?.[0]).toEqual(cut);
});

// Its note belongs to the body's text, which the band would otherwise take as its own.
test('a note pasted into a band drops, note and all', () => {
    const page = body(new Y.Doc());
    page.commands.setContent({ type: 'doc', content: [withNote] });
    page.commands.selectAll();
    const html = cutOrCopy(page, 'copy');
    const header = mount(new Y.Doc(), HEADER);
    header.view.pasteHTML(html);
    expect(header.getText()).toBe('Claim end.');
});

const text = (value: string): JSONContent => ({ type: 'paragraph', content: [{ type: 'text', text: value }] });

const storyEditor = (story: 'footnote' | 'textBox') =>
    mount(new Y.Doc(), { body: () => null, onLeave: () => {}, story });

const inCell = (paragraph: JSONContent): JSONContent => ({
    type: 'table',
    content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [paragraph] }] }],
});

// ProseMirror wraps pasted paragraphs in the first node that fits at the caret, which is a new text box or footnote.
describe.each([
    ['the body', () => body(new Y.Doc()), text('LR'), (blocks: string) => `doc(${blocks})`],
    [
        'a table cell',
        () => body(new Y.Doc()),
        inCell(text('LR')),
        (blocks: string) => `doc(table(tableRow(tableCell(${blocks}))), paragraph)`,
    ],
    [
        'a heading',
        () => body(new Y.Doc()),
        { ...text('LR'), type: 'heading' },
        (blocks: string) => `doc(${blocks.replace('paragraph', 'heading')}, paragraph)`,
    ],
    ['a note', () => storyEditor('footnote'), text('LR'), (blocks: string) => `doc(${blocks})`],
    ['a text box', () => storyEditor('textBox'), text('LR'), (blocks: string) => `doc(${blocks})`],
])('paragraphs from another app pasted in the middle of a line in %s', (_place, open, line, around) => {
    test.each([
        ['plain text', 'pasteText', 'a\nb', 'paragraph("La"), paragraph("bR")'],
        ['HTML', 'pasteHTML', '<p>a</p><p>b</p>', 'paragraph("La"), paragraph("bR")'],
        [
            "Gmail's loose first line",
            'pasteHTML',
            'one<div>two</div><div>three</div>',
            'paragraph("Lone"), paragraph("two"), paragraph("threeR")',
        ],
        [
            'loose text between blocks',
            'pasteHTML',
            '<p>a</p>x<b>y</b><p>b</p>',
            'paragraph("La"), paragraph("x", bold("y")), paragraph("bR")',
        ],
    ] as const)('land as paragraphs: %s', (_source, paste, pasted, blocks) => {
        const editor = open();
        editor.commands.setContent({ type: 'doc', content: [line] });
        editor.state.doc.descendants((node, pos) => {
            if (node.isText) editor.commands.setTextSelection(pos + 1);
        });
        editor.view[paste](pasted);
        expect(editor.state.doc.toString()).toBe(around(blocks));
    });
});

// Its cells' paragraphs would fit in the line only wrapped in a new note, with the line's own end inside it.
test.each([
    ['a row', '<table><tr><td>1</td><td>2</td></tr></table>', 'paragraph("L1"), paragraph("2R")'],
    [
        'a table before text',
        '<table><tr><td>1</td></tr><tr><td>2</td></tr></table><p>b</p>',
        'paragraph("L1"), paragraph("2"), paragraph("bR")',
    ],
    ['a nested list', '<ul><li>1<ul><li>2</li></ul></li></ul>', 'paragraph("L1"), paragraph("2R")'],
])('%s pasted into a note lands as its paragraphs', (_name, html, blocks) => {
    const note = storyEditor('footnote');
    note.commands.setContent({ type: 'doc', content: [text('LR')] });
    note.commands.setTextSelection(2);
    note.view.pasteHTML(html);
    expect(note.state.doc.toString()).toBe(`doc(${blocks})`);
});

test("text after the caret never joins a note at the paste's end", () => {
    const page = body(new Y.Doc());
    page.commands.setContent({ type: 'doc', content: [text('LR')] });
    page.commands.setTextSelection(2);
    const note = '<span data-type="footnote"><span data-type="footnote-paragraph">n</span></span>';
    page.view.pasteHTML(`<p>a</p><p>b${note}</p>`);
    expect(page.state.doc.toString()).toBe('doc(paragraph("La"), paragraph("b", footnote(paragraph("n")), "R"))');
});

describe('a story selected alone and copied', () => {
    const copied = (story: JSONContent) => {
        const page = body(new Y.Doc());
        page.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [story] }] });
        page.commands.setNodeSelection(1);
        return { json: page.getJSON().content, html: cutOrCopy(page, 'copy') };
    };
    const box = { type: 'textBox', attrs: { id: 'box-1', fill: '#ffffff' }, content: [text('one'), text('two')] };
    // All its attributes are defaults, as those of a wrapper ProseMirror makes are.
    const olderNote = { type: 'footnote', content: [text('one'), text('two')] };

    test.each([
        ['a text box', box],
        ['a note without an id', olderNote],
    ])('pastes into the body as it was: %s', (_, story) => {
        const { json, html } = copied(story);
        const target = body(new Y.Doc());
        target.view.pasteHTML(html);
        expect(target.getJSON().content).toEqual(json);
    });

    test.each([
        ['a text box', box, 'footnote'],
        ['a note', olderNote, 'textBox'],
    ] as const)('pastes into another story as its paragraphs: %s', (_, story, into) => {
        const target = storyEditor(into);
        target.view.pasteHTML(copied(story).html);
        expect(target.state.doc.toString()).toBe('doc(paragraph("one"), paragraph("two"))');
    });
});

// A note's text draws at 10 pt, which its size box shows, so a step goes from 10, as the body's goes from its Normal.
test('a size step in a note steps from the footnote size', () => {
    const doc = new Y.Doc();
    const sizes = (editor: InstanceType<typeof Editor>) => {
        const found: unknown[] = [];
        editor.state.doc.descendants((node) => {
            if (node.isText) found.push(node.marks.find((mark) => mark.type.name === 'textStyle')?.attrs['fontSize']);
        });
        return found;
    };
    const note = mount(doc, { body: () => null, onLeave: () => {}, story: 'footnote' });
    note.commands.setContent({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'See' }] }],
    });
    note.commands.selectAll();
    note.commands.stepFontSize(1);
    expect(sizes(note)).toEqual([11]);
    note.commands.setContent({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'See' }] }],
    });
    note.commands.selectAll();
    note.commands.stepFontSize(-1);
    expect(sizes(note)).toEqual([9]);
    expect(note.storage.eigenFontSize.normalStyle().size).toBe(10);

    const page = body(doc);
    page.commands.setContent({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'See' }] }],
    });
    page.commands.selectAll();
    page.commands.stepFontSize(1);
    expect(sizes(page)).toEqual([12]);
});

type PageSetup = typeof DEFAULT_PAGE_SETUP;

// A text column of 108 mm, 408 px.
const A5: PageSetup = { ...DEFAULT_PAGE_SETUP, width: 148, height: 210 };
// A text column of 259.4 mm, 980.4 px.
const LETTER_LANDSCAPE: PageSetup = {
    ...DEFAULT_PAGE_SETUP,
    width: 279.4,
    height: 215.9,
    margin: { top: 10, right: 10, bottom: 10, left: 10 },
};

function setPage(doc: InstanceType<typeof Y.Doc>, setup: PageSetup) {
    const page = doc.getMap(PAGE_ROOT);
    for (const [key, value] of Object.entries(pageRecord(setup))) page.set(key, value);
}

const wideTable = {
    type: 'table',
    content: [
        {
            type: 'tableRow',
            content: [490, 490].map((width) => ({
                type: 'tableCell',
                attrs: { colwidth: [width] },
                content: [{ type: 'paragraph' }],
            })),
        },
    ],
};

const colwidths = (editor: InstanceType<typeof Editor>) => {
    const found: unknown[] = [];
    editor.state.doc.descendants((node) => {
        if (node.type.name === 'tableCell') found.push(node.attrs['colwidth']);
    });
    return found;
};

// A docx imported into an open doc lands as one update holding the content and the page. The page on screen still
// draws the old page until React reads the new one, after the clamp has run.
test('a remote update that brings a wide table and a page it fits keeps the table, while the old page is on screen', () => {
    const doc = new Y.Doc();
    setPage(doc, A5);
    const onScreen = document.body.appendChild(document.createElement('div'));
    onScreen.setAttribute('data-document', '');
    Object.defineProperty(onScreen, 'clientWidth', { value: 408 });
    const editor = body(doc);

    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
    remote.transact(() => {
        setPage(remote, LETTER_LANDSCAPE);
        prosemirrorJSONToYXmlFragment(
            editor.schema,
            { type: 'doc', content: [wideTable] },
            remote.getXmlFragment('default'),
        );
    });
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc)));
    onScreen.remove();

    expect(colwidths(editor)).toEqual([[490], [490]]);
});

// A table in the body scrolls inside a narrower column and keeps its widths, as a page-less doc's wide table keeps them
// back on pages; a nested one is fitted to the column of the page the doc holds.
test('at the next edit after a narrower page, a nested table shrinks to its text column and one in the body stays', () => {
    const doc = new Y.Doc();
    setPage(doc, LETTER_LANDSCAPE);
    const editor = body(doc);
    const nested = { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph' }, wideTable] }] };
    editor.commands.setContent({ type: 'doc', content: [wideTable, nested, { type: 'paragraph' }] });
    expect(colwidths(editor)).toEqual([[490], [490], [490], [490]]);

    setPage(doc, A5);
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, 'x');
    expect(colwidths(editor)).toEqual([[490], [490], [204], [204]]);
});

// A5's 108 mm column is 306.15 pt to Word's twentieth; a band prints in the body's column.
test('an indent stops at the text column of the page the doc holds, in the body and a band', () => {
    const doc = new Y.Doc();
    setPage(doc, A5);
    for (const editor of [body(doc), mount(doc, HEADER)]) {
        editor.commands.setContent({
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }],
        });
        editor.commands.setTextSelection(1);
        editor.commands.setParagraphFormat({ indentLeft: 1000, indentFirstLine: -1000 });
        expect(editor.state.doc.firstChild?.attrs).toMatchObject({ indentLeft: 306.15, indentFirstLine: -306.15 });
    }
});

// The uploads below land through the real media resolver; the upload answers when the test lets it, and every other
// request answers empty.
const { renderInDocument } = await import('@workspace/ui/test/render-in-document');
const { act, createElement, useMemo, useState } = await import('react');
const { AuthProvider } = await import('@workspace/lib/auth');
const { MediaResolverProvider } = await import('@workspace/lib/drive');
const { DRIVE_MIME_DOC } = await import('@workspace/lib/types/drive');
const { drivePath } = await import('@workspace/ui/test/drive-path');
const { isCropping, pictureOf, setCropping } = await import('../../../components/docs/extensions/figure-frame');
const { useBandEditors, useDocEditor } = await import('../../../components/docs/doc-editor');
const { useDocMedia } = await import('../../../components/docs/doc-media');

type Media = ReturnType<typeof useDocMedia>;

const path = drivePath({ name: 'Letter', mimeType: DRIVE_MIME_DOC });

const finishUpload = answerUploads(path);
const answerRequests = (answer: (url: unknown, init?: RequestInit) => Promise<Response>) =>
    spyOn(globalThis, 'fetch').mockImplementation(Object.assign(answer, { preconnect: fetch.preconnect }));
const answerEmpty = async () => Response.json(null);
answerRequests(answerEmpty);

let unmount = async () => {};
afterEach(async () => {
    await unmount();
    answerRequests(answerEmpty);
});

function render(child: ReturnType<typeof createElement>) {
    return renderInDocument(
        createElement(
            AuthProvider,
            null,
            createElement(MediaResolverProvider, {
                ownerId: path.ownerId,
                mountId: path.mountId,
                mediaFolderId: 'media',
                chatFolderId: null,
                children: child,
            }),
        ),
    );
}

const logo = new File(['png'], 'logo.png', { type: 'image/png' });

function figureNames(node: ProseMirrorNode): unknown[] {
    const names: unknown[] = [];
    node.descendants((node) => {
        if (node.type.name === 'figure') names.push(node.attrs.mediaName);
    });
    return names;
}

// The body's editor as the page mounts it, with the media paths it uploads through.
async function renderBody() {
    const doc = new Y.Doc();
    const undoManager = createDocUndoManager(doc);
    const rendered: { editor: InstanceType<typeof Editor> | null; media: Media | null } = { editor: null, media: null };
    function Body() {
        const media = useDocMedia(path);
        const target = { undoManager, cardIds: () => new Set<string>() };
        rendered.editor = useDocEditor({ media, yDoc: doc, provider: null, editable: true, target });
        rendered.media = media;
        return null;
    }
    ({ unmount } = await render(createElement(Body)));
    const { editor, media } = rendered;
    if (!editor || !media) throw new Error('no editor');
    return { editor, media, undoManager };
}

const old = { mediaName: 'old.png', width: 200, height: 100, crop: '0.5 0 0 0', flipH: true };

// Google Slides keeps a flip on Replace image too. The new picture has its own size, so the old crop means nothing on it.
test.each([
    [
        'a file',
        async (media: Media, editor: InstanceType<typeof Editor>) => {
            let replaced: Promise<void> | undefined;
            await act(async () => {
                replaced = media.replaceImage(() => editor, logo);
            });
            await act(async () => {
                finishUpload('logo-3.png');
                await replaced;
            });
        },
    ],
    [
        'one from Drive',
        async (media: Media, editor: InstanceType<typeof Editor>) => {
            answerRequests(async () => Response.json({ copies: [{ ...path, name: 'logo-3.png' }], failed: [] }));
            const logoPath = drivePath({ name: 'logo.png', mimeType: 'image/png' });
            await act(async () => media.replaceFromDrive(() => editor, [logoPath]));
        },
    ],
])('Replace image with %s drops the size and the crop and keeps the flips', async (_from, replace) => {
    const { editor, media } = await renderBody();
    await act(async () => {
        editor.commands.setContent({
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'figure', attrs: old }] }],
        });
        editor.commands.setNodeSelection(1);
    });
    await replace(media, editor);
    expect(editor.state.doc.nodeAt(1)?.attrs).toMatchObject({
        mediaName: 'logo-3.png',
        width: null,
        height: null,
        crop: null,
        flipH: true,
    });
});

const INSERTS: [string, (media: Media, editor: InstanceType<typeof Editor>) => void][] = [
    ['from the device', (media, editor) => void media.uploadImage(() => editor, logo)],
    ['pasted from another document', (_media, editor) => pasteLogoItem(editor)],
];

// A paragraph of "ab", the old picture and "cd", with the picture selected or the caret right before it.
async function renderOldPicture(place: 'over' | 'before') {
    const rendered = await renderBody();
    const { editor, undoManager } = rendered;
    // Only a stopCapturing ends an undo step, however slow the machine.
    undoManager.captureTimeout = Number.POSITIVE_INFINITY;
    await act(async () => {
        editor.commands.setContent({
            type: 'doc',
            content: [
                {
                    type: 'paragraph',
                    content: [
                        { type: 'text', text: 'ab' },
                        { type: 'figure', attrs: old },
                        { type: 'text', text: 'cd' },
                    ],
                },
            ],
        });
        if (place === 'over') editor.commands.setNodeSelection(3);
        else editor.commands.setTextSelection(3);
    });
    undoManager.stopCapturing();
    return rendered;
}

const expectOldPicture = (editor: InstanceType<typeof Editor>) => {
    expect(figureNames(editor.state.doc)).toEqual(['old.png']);
    expect(editor.state.doc.nodeAt(3)?.attrs).toMatchObject(old);
};

// y-tiptap writes the new figure onto the old one's element in both places. A slow upload lands after the insert's undo
// step has closed, so it is a step of its own.
describe.each(INSERTS)('an image %s', (_from, insert) => {
    test.each([
        ['over a selected image', 'over', 1],
        ['right before an image', 'before', 1],
        ['over a selected image, stored slowly', 'over', 2],
        ['right before an image, stored slowly', 'before', 2],
    ] as const)('%s: undo brings the old image back whole', async (_where, place, undos) => {
        answerRequests(async () => Response.json({ copies: [{ ...path, name: 'logo-5.png' }], failed: [] }));
        const { editor, media, undoManager } = await renderOldPicture(place);
        act(() => insert(media, editor));
        expect(figureNames(editor.state.doc)).toContainEqual(expect.stringMatching(/^pending:/));
        if (undos === 2) undoManager.stopCapturing();
        await waitUntil(() => {
            finishUpload('logo-5.png');
            return figureNames(editor.state.doc).includes('logo-5.png');
        }, 'the stored name');
        for (let undo = 0; undo < undos; undo++) await act(async () => editor.commands.undo());
        expectOldPicture(editor);
    });
});

test('a pasted image whose file is not stored is taken out, and undo brings back the image it replaced', async () => {
    answerRequests(async () => new Response(null, { status: 404 }));
    const { editor } = await renderOldPicture('over');
    act(() => pasteLogoItem(editor));
    expect(figureNames(editor.state.doc)).toEqual([expect.stringMatching(/^pending:/)]);
    await waitUntil(() => figureNames(editor.state.doc).length === 0, 'the figure to go');
    await act(async () => editor.commands.undo());
    expectOldPicture(editor);
});

// The picture writes its width as it loads, which has to fall in the insert's undo step.
test('one undo takes out an image from Drive whose picture loads right away', async () => {
    const stored = drivePath({ name: 'logo-8.png', mimeType: 'image/png' });
    answerRequests(async (_url, init) =>
        Response.json(init?.method === 'POST' ? { copies: [stored], failed: [] } : [stored]),
    );
    const { editor, media, undoManager } = await renderBody();
    const unmountBody = unmount;
    const page = await render(createElement(EditorContent, { editor }));
    unmount = async () => {
        await page.unmount();
        await unmountBody();
    };
    // One step for the insert and its load, however slow the machine.
    undoManager.captureTimeout = Number.POSITIVE_INFINITY;
    await act(async () => media.insertFromDrive(() => editor, [stored]));
    const picture = () => editor.view.dom.querySelector('.figure img[src*="preview"]');
    await waitUntil(() => picture() !== null, 'the picture');
    const img = picture();
    if (!img) throw new Error('no picture');
    Object.defineProperties(img, { naturalWidth: { value: 200 }, naturalHeight: { value: 100 } });
    await act(async () => void img.dispatchEvent(new Event('load')));
    expect(editor.state.doc.nodeAt(1)?.attrs).toMatchObject({ mediaName: 'logo-8.png', width: 200 });
    await act(async () => editor.commands.undo());
    expect(figureNames(editor.state.doc)).toEqual([]);
});

test('one undo of Replace image brings the old picture back with its size and crop, and redo the new one', async () => {
    const { editor, media, undoManager } = await renderBody();
    // One step for the replace and its upload, however slow the machine.
    undoManager.captureTimeout = Number.POSITIVE_INFINITY;
    await act(async () => {
        editor.commands.setContent({
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'figure', attrs: old }] }],
        });
        editor.commands.setNodeSelection(1);
    });
    undoManager.stopCapturing();
    let replaced: Promise<void> | undefined;
    await act(async () => {
        replaced = media.replaceImage(() => editor, logo);
    });
    await act(async () => {
        finishUpload('logo-6.png');
        await replaced;
    });
    await act(async () => editor.commands.undo());
    expect(editor.state.doc.nodeAt(1)?.attrs).toMatchObject(old);
    await act(async () => editor.commands.redo());
    expect(editor.state.doc.nodeAt(1)?.attrs).toMatchObject({ mediaName: 'logo-6.png', width: null, crop: null });
});

test('an image cropped while it uploads stays in crop mode as the upload lands', async () => {
    const { editor, media } = await renderBody();
    let upload: Promise<void> | undefined;
    await act(async () => {
        upload = media.uploadImage(() => editor, logo);
    });
    await act(async () => {
        editor.commands.setNodeSelection(1);
        const figure = editor.state.doc.nodeAt(1);
        if (figure) editor.view.dispatch(setCropping(editor.state.tr, pictureOf(figure)));
    });
    expect(isCropping(editor.state)).toBe(true);
    await act(async () => {
        finishUpload('logo-4.png');
        await upload;
    });
    expect(editor.state.doc.nodeAt(1)?.attrs['mediaName']).toBe('logo-4.png');
    expect(isCropping(editor.state)).toBe(true);
});

// A tab closed mid-upload leaves a pending name that a writer's tab sweeps a minute after opening the doc. A viewer's
// deletion would be dropped by the server.
test.each([
    ["a writer's editor sweeps", true, '<paragraph></paragraph>'],
    ['a read-only editor leaves', false, '<paragraph><figure mediaName="pending:gone"></figure></paragraph>'],
])('%s a pending image a closed tab left', async (_, editable, left) => {
    const doc = new Y.Doc();
    const figure = new Y.XmlElement('figure');
    figure.setAttribute('mediaName', 'pending:gone');
    const paragraph = new Y.XmlElement('paragraph');
    // The band's only content, so the sweep leaves it one empty paragraph.
    paragraph.insert(0, [figure]);
    doc.getXmlFragment('header').insert(0, [paragraph]);
    function Band() {
        useDocEditor({
            media: useDocMedia(path),
            yDoc: doc,
            provider: null,
            editable,
            target: HEADER,
        });
        return null;
    }
    jest.useFakeTimers();
    try {
        ({ unmount } = await render(createElement(Band)));
        await act(async () => void jest.advanceTimersByTime(61_000));
    } finally {
        jest.useRealTimers();
    }
    expect(doc.getXmlFragment('header').toString()).toBe(left);
});

const { useOpenStory } = await import('../../../components/docs/hooks/use-open-story');

// The body with two empty notes, the first of them open.
async function renderNotes() {
    const doc = new Y.Doc();
    const undoManager = createDocUndoManager(doc);
    const shown: {
        body: InstanceType<typeof Editor> | null;
        note: InstanceType<typeof Editor> | null;
        session: ReturnType<typeof useOpenStory> | null;
    } = { body: null, note: null, session: null };
    function Host() {
        const media = useDocMedia(path);
        const body = useDocEditor({
            media,
            yDoc: doc,
            provider: null,
            editable: true,
            target: { undoManager, cardIds: () => new Set() },
        });
        const note = useDocEditor({
            media,
            yDoc: doc,
            provider: null,
            editable: true,
            target: { body: () => shown.body, onLeave: () => {}, story: 'footnote' },
        });
        const box = useDocEditor({
            media,
            yDoc: doc,
            provider: null,
            editable: true,
            target: { body: () => shown.body, onLeave: () => {}, story: 'textBox' },
        });
        shown.body = body;
        shown.note = note;
        const editors = useMemo(() => ({ footnote: note, textBox: box }), [note, box]);
        shown.session = useOpenStory(body, editors, true);
        return null;
    }
    ({ unmount } = await render(createElement(Host)));
    const { body, note } = shown;
    if (!body || !note) throw new Error('no editors');
    const emptyNote = { type: 'footnote', content: [{ type: 'paragraph' }] };
    await act(async () => {
        body.commands.setContent({
            type: 'doc',
            content: [
                {
                    type: 'paragraph',
                    content: [{ type: 'text', text: 'x' }, emptyNote, { type: 'text', text: 'y' }, emptyNote],
                },
            ],
        });
    });
    const notes = () => {
        const found: { pos: number; figures: unknown[] }[] = [];
        body.state.doc.descendants((node, pos) => {
            if (node.type.name === 'footnote') found.push({ pos, figures: figureNames(node) });
        });
        return found;
    };
    const open = (index: number) =>
        act(async () => shown.session?.open(notes()[index].pos, { focus: true, at: null, selection: null }));
    await open(0);
    return { doc, note, shown, notes, open };
}

// An image pasted into the open note lands there, and once its upload settles the note shows it under its name.
test('an image pasted into the open note settles in the note', async () => {
    const { doc, note, shown } = await renderNotes();
    // Bun's own File, whose bytes the upload's object URL reads, as the clipboard's file.
    const data = new DataTransfer();
    Object.defineProperty(data, 'files', { value: [logo] });
    await act(async () => {
        note.view.dom.dispatchEvent(
            new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
        );
    });
    expect(doc.getXmlFragment('default').toString()).toContain('mediaName="pending:');
    await act(async () => finishUpload('logo-2.png'));
    await waitUntil(
        () => doc.getXmlFragment('default').toString().includes('mediaName="logo-2.png"'),
        'the uploaded name',
    );
    expect(figureNames(note.state.doc)).toEqual(['logo-2.png']);
    expect(shown.session?.anchor).not.toBeNull();
});

type Notes = Awaited<ReturnType<typeof renderNotes>>;

// A file from elsewhere is stored in the doc's media/ first, and the one note editor may hold another note by then.
test.each<[string, (notes: Notes) => Promise<void>]>([
    ['closes', ({ shown }) => act(async () => shown.session?.close())],
    ['gives way to another', ({ open }) => open(1)],
])('a pasted image stays in its note when that %s before the file is stored', async (_when, leave) => {
    const { promise: answered, resolve: answer } = Promise.withResolvers<void>();
    const stored = { ...path, name: 'logo-7.png' };
    answerRequests(async () => {
        await answered;
        return Response.json({ copies: [stored], failed: [] });
    });
    const notes = await renderNotes();
    await act(async () => pasteLogoItem(notes.note));
    await leave(notes);
    answer();
    await waitUntil(() => {
        finishUpload(stored.name);
        return notes.notes()[0].figures.includes(stored.name);
    }, 'the stored name in the first note');
    expect(notes.notes().map(({ figures }) => figures)).toEqual([[stored.name], []]);
});

// An owner who makes a writer a viewer, or a viewer a writer, changes what the open tab can do now: TipTap keeps an
// editor's editable flag across renders, so without a follow the body would take typing the server drops.
test.each([
    ['a writer made a viewer', true],
    ['a viewer made a writer', false],
])('every editor of %s follows, with no remount', async (_, before) => {
    const doc = new Y.Doc();
    const undoManager = createDocUndoManager(doc);
    let setCanWrite = (_canWrite: boolean) => {};
    const shown: { editors: InstanceType<typeof Editor>[] } = { editors: [] };
    function Host() {
        const [canWrite, set] = useState(before);
        setCanWrite = set;
        const media = useDocMedia(path);
        const options = { media, yDoc: doc, provider: null, editable: canWrite };
        const body = useDocEditor({ ...options, target: { undoManager, cardIds: () => new Set() } });
        const note = useDocEditor({ ...options, target: { body: () => body, onLeave: () => {}, story: 'footnote' } });
        const bands = useBandEditors({ ...options, editing: canWrite ? 'header' : null, onLeave: () => {} });
        shown.editors = [body, note, bands.header];
        return null;
    }
    ({ unmount } = await render(createElement(Host)));
    const built = shown.editors;
    expect(built.map((editor) => editor.isEditable)).toEqual([before, before, before]);

    await act(async () => setCanWrite(!before));
    expect(shown.editors).toEqual(built);
    expect(built.map((editor) => editor.isEditable)).toEqual([!before, !before, !before]);

    await act(async () => setCanWrite(before));
    expect(built.map((editor) => editor.isEditable)).toEqual([before, before, before]);
});

// A band takes edits only while it is the one being edited, and only from a writer.
test("a band left or entered by a viewer's tab takes no edits", async () => {
    const doc = new Y.Doc();
    const shown: { bands: Record<string, InstanceType<typeof Editor>> } = { bands: {} };
    function Host() {
        shown.bands = useBandEditors({
            media: useDocMedia(path),
            yDoc: doc,
            provider: null,
            editable: false,
            editing: 'header',
            onLeave: () => {},
        });
        return null;
    }
    ({ unmount } = await render(createElement(Host)));
    expect(Object.values(shown.bands).map((editor) => editor.isEditable)).toEqual([false, false, false, false]);
});

// A page-less doc has no pages, so Mod-Enter breaks none there, as in Google; the page map is read at each press.
test('Mod-Enter inserts a page break in a paged doc and nothing in a page-less one', () => {
    const doc = new Y.Doc();
    const page = body(doc);
    // prosemirror-keymap reads Mod off the navigator of whichever file loaded it first, so both are pressed.
    const modEnter = () =>
        [{ metaKey: true }, { ctrlKey: true }].some((mod) =>
            page.view.someProp('handleKeyDown', (handle) =>
                handle(page.view, new KeyboardEvent('keydown', { key: 'Enter', ...mod })),
            ),
        );
    const breaks = () => page.getJSON().content?.filter((node) => node.type === 'pageBreak').length;
    modEnter();
    expect(breaks()).toBe(1);
    doc.getMap(PAGE_ROOT).set('pageless', true);
    expect(modEnter()).toBe(true);
    expect(breaks()).toBe(1);
    expect(page.getJSON().content?.filter((node) => node.type === 'hardBreak').length ?? 0).toBe(0);
});
