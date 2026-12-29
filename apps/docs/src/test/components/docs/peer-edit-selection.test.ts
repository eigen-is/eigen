// Guards patches/@tiptap%2Fy-tiptap@3.0.9.patch: what a peer's edit leaves alone in this tab. The caret, a selection,
// the format picked at the caret and the paragraphs the peer didn't touch all stay, so the next key lands where the
// person sees the caret and never on other content. A table that the edits of two people left ragged is stored squared
// once, and not again while nobody does anything. Two editors on two Y.Docs stand in for two tabs.
import { afterEach, expect, test } from 'bun:test';
import type { JSONContent } from '@tiptap/core';
import { linkedDocs } from '@workspace/lib/test/linked-docs';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { TextSelection } = await import('@tiptap/pm/state');
const { ySyncPluginKey, yUndoPluginKey } = await import('@tiptap/y-tiptap');
const { createDocUndoManager } = await import('../../../components/docs/page-setup');
const { destroyDocEditors, mountDocEditor } = await import('../../fixtures/doc-editor');

type TestEditor = ReturnType<typeof mountDocEditor>;

afterEach(destroyDocEditors);

const mount = (doc: Parameters<typeof mountDocEditor>[0]) =>
    mountDocEditor(doc, { undoManager: createDocUndoManager(doc), cardIds: () => new Set() });

function twoTabs(...content: JSONContent[]) {
    const { mine, theirs, apart } = linkedDocs();
    const me = mount(mine);
    const peer = mount(theirs);
    me.commands.setContent({ type: 'doc', content });
    return { me, peer, apart };
}

const text = (value: string): JSONContent => ({ type: 'text', text: value });
const paragraph = (...content: (string | JSONContent)[]): JSONContent => ({
    type: 'paragraph',
    content: content.map((child) => (typeof child === 'string' ? text(child) : child)),
});
const table = (...rows: string[][]): JSONContent => ({
    type: 'table',
    content: rows.map((row) => ({
        type: 'tableRow',
        content: row.map((cell) => ({ type: 'tableCell', content: [cell ? paragraph(cell) : paragraph()] })),
    })),
});
const equation: JSONContent = { type: 'equation', attrs: { mathml: '' } };

// Every line of the doc, a cell's too, with where its text starts. An equation reads as #, a line break as /.
function lines(editor: TestEditor) {
    const found: { text: string; start: number }[] = [];
    editor.state.doc.descendants((node, pos) => {
        if (!node.isTextblock) return;
        const leaf = (child: typeof node) => (child.type.name === 'hardBreak' ? '/' : '#');
        found.push({ text: node.textBetween(0, node.content.size, '', leaf), start: pos + 1 });
    });
    return found;
}
const textOf = (editor: TestEditor) => lines(editor).map((line) => line.text);

const caret = (line: number, offset: number) => (editor: TestEditor) =>
    editor.commands.setTextSelection(lines(editor)[line].start + offset);
const range = (line: number, from: number, to: number) => (editor: TestEditor) => {
    const { start } = lines(editor)[line];
    editor.commands.setTextSelection({ from: start + from, to: start + to });
};
const wholeLine = (line: number) => (editor: TestEditor) => range(line, 0, lines(editor)[line].text.length)(editor);
const equationIn = (line: number) => (editor: TestEditor) => {
    const { text, start } = lines(editor)[line];
    editor.commands.setNodeSelection(start + text.indexOf('#'));
};
const cells = (first: number, last: number) => (editor: TestEditor) => {
    const found: number[] = [];
    editor.state.doc.descendants((node, pos) => {
        if (node.type.name === 'tableCell') found.push(pos);
    });
    editor.commands.setCellSelection({ anchorCell: found[first], headCell: found[last] });
};

const enter = (line: number, offset: number) => (editor: TestEditor) => {
    caret(line, offset)(editor);
    editor.commands.splitBlock();
};
const insert = (line: number, offset: number, value: string | JSONContent) => (editor: TestEditor) =>
    editor.commands.insertContentAt(lines(editor)[line].start + offset, value);
// Puts the block at `from` before the one that is then at `to`, as a drag does.
const move = (from: number, to: number) => (editor: TestEditor) => {
    const { tr } = editor.state;
    const before = (index: number) =>
        tr.doc.children.slice(0, index).reduce((size, { nodeSize }) => size + nodeSize, 0);
    const block = tr.doc.child(from);
    tr.delete(before(from), before(from) + block.nodeSize);
    editor.view.dispatch(tr.insert(before(to), block));
};
const type = (editor: TestEditor, value: string) => editor.view.dispatch(editor.state.tr.insertText(value));
// What a peer's cursor or the find bar starts: an update that changes neither the doc nor the selection.
const updateIdly = (editor: TestEditor) => editor.view.dispatch(editor.state.tr);

type Case = [
    string,
    { doc: JSONContent[]; mine: (me: TestEditor) => void; edit: (peer: TestEditor) => void; expected: string[] },
];

// The person has `mine` selected, the peer edits, and the person types NEW.
test.each<Case>([
    // Yjs has the position right, and the text at it says nothing.
    [
        'a word in a cell, and a peer adds a row above',
        {
            doc: [table(['Item', 'Note'], ['Tea', 'Important'], ['Milk', 'Old'])],
            mine: wholeLine(5),
            edit: (peer) => {
                caret(2, 0)(peer);
                peer.commands.addRowBefore();
            },
            expected: ['Item', 'Note', '', '', 'Tea', 'Important', 'Milk', 'NEW'],
        },
    ],
    [
        'the first of two equal lines, and a peer types in it',
        {
            doc: [paragraph('Name'), paragraph('Between'), paragraph('Name')],
            mine: wholeLine(0),
            edit: insert(0, 4, ':'),
            expected: ['NEW:', 'Between', 'Name'],
        },
    ],
    [
        'a word in the first line, and a peer deletes the one before it',
        {
            doc: [paragraph('The old text')],
            mine: range(0, 4, 7),
            edit: (peer) => peer.commands.deleteRange({ from: 1, to: 5 }),
            expected: ['NEW text'],
        },
    ],
    [
        'an empty line, and a peer adds one above',
        {
            doc: [paragraph('Above'), paragraph(), paragraph('Below')],
            mine: caret(1, 0),
            edit: enter(0, 5),
            expected: ['Above', '', 'NEW', 'Below'],
        },
    ],
    // A selection keeps to its own first and last letter, so what a peer puts right beside it stays out.
    [
        'a word, and a peer types right before it',
        {
            doc: [paragraph('The old text')],
            mine: range(0, 4, 7),
            edit: insert(0, 4, 'very '),
            expected: ['The very NEW text'],
        },
    ],
    [
        'a word, and a peer types right after it',
        {
            doc: [paragraph('The old text')],
            mine: range(0, 4, 7),
            edit: insert(0, 7, 'er'),
            expected: ['The NEWer text'],
        },
    ],
    [
        'a word at the start of its line, and a peer types there',
        {
            doc: [paragraph('Above'), paragraph('Mine here')],
            mine: range(1, 0, 4),
            edit: insert(1, 0, 'Not '),
            expected: ['Above', 'Not NEW here'],
        },
    ],
    [
        'a word after an equation, and a peer types between the two',
        {
            doc: [paragraph('Area ', equation, 'here')],
            mine: range(0, 6, 10),
            edit: insert(0, 6, 'is '),
            expected: ['Area #is NEW'],
        },
    ],
    [
        'the second of two equations with the word after it, and a peer types between the two',
        {
            doc: [paragraph('Area ', equation, equation, 'here')],
            mine: range(0, 6, 11),
            edit: insert(0, 6, 'is '),
            expected: ['Area #is NEW'],
        },
    ],
    [
        'a word, and a peer deletes its first letter',
        {
            doc: [paragraph('The old text')],
            mine: range(0, 4, 7),
            edit: (peer) => peer.commands.deleteRange({ from: 5, to: 6 }),
            expected: ['The NEW text'],
        },
    ],
    [
        'nothing at a caret, and a peer types there',
        {
            doc: [paragraph('The old text')],
            mine: caret(0, 4),
            edit: insert(0, 4, 'very '),
            expected: ['The NEWvery old text'],
        },
    ],
    // The peer's edit deletes the text and writes it again elsewhere.
    [
        'the whole first line, and a peer makes it a heading',
        {
            doc: [paragraph('Mine'), paragraph('Theirs')],
            mine: wholeLine(0),
            edit: (peer) => {
                caret(0, 0)(peer);
                peer.commands.setHeading({ level: 1 });
            },
            expected: ['NEW', 'Theirs'],
        },
    ],
    [
        'a line, and a peer presses Enter before it',
        {
            doc: [paragraph('First'), paragraph('Mine'), paragraph('Last')],
            mine: wholeLine(1),
            edit: enter(1, 0),
            expected: ['First', '', 'NEW', 'Last'],
        },
    ],
    [
        'a caret, and a peer presses Enter before it in its line',
        {
            doc: [paragraph('Mine and theirs')],
            mine: caret(0, 11),
            edit: enter(0, 4),
            expected: ['Mine', ' and thNEWeirs'],
        },
    ],
    [
        'a caret, and a peer joins its line to the one above',
        {
            doc: [paragraph('Above'), paragraph('Mine')],
            mine: caret(1, 2),
            edit: (peer) => {
                caret(1, 0)(peer);
                peer.commands.joinBackward();
            },
            expected: ['AboveMiNEWne'],
        },
    ],
    [
        'the first line, and a peer makes it a list item',
        {
            doc: [paragraph('Mine'), paragraph('Theirs')],
            mine: wholeLine(0),
            edit: (peer) => {
                caret(0, 0)(peer);
                peer.commands.toggleBulletList();
            },
            expected: ['NEW', 'Theirs'],
        },
    ],
    [
        'an empty line, and a peer makes it a heading',
        {
            doc: [paragraph('Above'), paragraph(), paragraph('Below')],
            mine: caret(1, 0),
            edit: (peer) => {
                caret(1, 0)(peer);
                peer.commands.setHeading({ level: 1 });
            },
            expected: ['Above', 'NEW', 'Below'],
        },
    ],
    [
        'the second of two equal cells, and a peer moves their table up',
        {
            doc: [paragraph('Above'), paragraph('Between'), table(['Yes', 'Yes'])],
            mine: wholeLine(3),
            edit: move(2, 0),
            expected: ['Yes', 'NEW', 'Above', 'Between'],
        },
    ],
    [
        'a line with line breaks, and a peer moves it above one with the same text',
        {
            doc: [
                paragraph('ab'),
                paragraph('X'),
                paragraph('ab', ...Array.from({ length: 7 }, () => ({ type: 'hardBreak' }))),
            ],
            mine: wholeLine(2),
            edit: move(2, 0),
            expected: ['NEW', 'ab', 'X'],
        },
    ],
    [
        'a caret, and a peer puts an equation before it in its line',
        {
            doc: [paragraph('Mine and theirs')],
            mine: caret(0, 11),
            edit: insert(0, 4, equation),
            expected: ['Mine# and thNEWeirs'],
        },
    ],
    // A place after an equation keeps to the equation, as one after a letter does.
    [
        'a range that ends in an equation, and a peer types after it',
        {
            doc: [paragraph('Area ', equation)],
            mine: wholeLine(0),
            edit: insert(0, 6, ' theirs'),
            expected: ['NEW theirs'],
        },
    ],
    [
        'nothing at a caret after an equation, and a peer types there',
        {
            doc: [paragraph('Area ', equation)],
            mine: caret(0, 6),
            edit: insert(0, 6, ' theirs'),
            expected: ['Area #NEW theirs'],
        },
    ],
    // A selected equation is held itself, not the place it stands at.
    [
        'a selected equation, and a peer types right before it',
        {
            doc: [paragraph('Area ', equation, ' here')],
            mine: equationIn(0),
            edit: insert(0, 5, 'is '),
            expected: ['Area is NEW here'],
        },
    ],
    [
        'a selected equation, and a peer moves its line',
        {
            doc: [paragraph(equation, ' here'), paragraph('Theirs')],
            mine: equationIn(0),
            edit: move(0, 1),
            expected: ['Theirs', 'NEW here'],
        },
    ],
    [
        'the third of three equal equations, and a peer makes their lines a quote',
        {
            doc: [paragraph(equation), paragraph(equation), paragraph(equation)],
            mine: equationIn(2),
            edit: (peer) => {
                peer.commands.setTextSelection({ from: lines(peer)[0].start, to: lines(peer)[2].start });
                peer.commands.toggleBlockquote();
            },
            expected: ['#', '#', 'NEW'],
        },
    ],
    [
        'nothing, when a peer deletes the selected equation',
        {
            doc: [paragraph('Area ', equation, 'here')],
            mine: equationIn(0),
            edit: (peer) => {
                equationIn(0)(peer);
                peer.commands.deleteSelection();
            },
            expected: ['Area NEWhere'],
        },
    ],
    [
        "nothing, when a peer deletes the doc's first line with the selected equation in it",
        {
            doc: [paragraph('Area ', equation), paragraph('Below')],
            mine: equationIn(0),
            edit: (peer) => peer.commands.deleteRange({ from: 0, to: 8 }),
            expected: ['NEWBelow'],
        },
    ],
    [
        'nothing, when a peer deletes the line of the selected equation above a horizontal rule',
        {
            doc: [paragraph('Above'), paragraph(equation), { type: 'horizontalRule' }, paragraph('Below')],
            mine: equationIn(1),
            edit: (peer) => peer.commands.deleteRange({ from: 7, to: 10 }),
            expected: ['Above', 'NEWBelow'],
        },
    ],
])('typing replaces only %s', (_, { doc, mine, edit, expected }) => {
    const { me, peer } = twoTabs(...doc, paragraph('End'));
    mine(me);
    edit(peer);
    type(me, 'NEW');
    expect(textOf(me)).toEqual([...expected, 'End']);
    expect(textOf(peer)).toEqual([...expected, 'End']);
});

test("a selection made backward keeps its direction and its letters through a peer's Enter right before it", () => {
    const { me, peer } = twoTabs(paragraph('The old text'));
    me.view.dispatch(me.state.tr.setSelection(TextSelection.create(me.state.doc, 8, 5)));
    enter(0, 4)(peer);
    expect(me.state.selection.anchor - me.state.selection.head).toBe(3);
    type(me, 'NEW');
    expect(textOf(me)).toEqual(['The ', 'NEW text']);
    expect(textOf(peer)).toEqual(textOf(me));
});

const boldText = (editor: TestEditor) => {
    const bold: string[] = [];
    editor.state.doc.descendants((node) => {
        if (node.isText && node.marks.some((mark) => mark.type.name === 'bold')) bold.push(node.text ?? '');
    });
    return bold;
};

test("selected cells stay selected through a peer's typing above them", () => {
    const { me, peer } = twoTabs(paragraph('Top'), table(['a', 'b', 'c'], ['d', 'e', 'f']));
    cells(0, 4)(me);
    insert(0, 0, 'The ')(peer);
    me.commands.toggleBold();
    expect(boldText(me)).toEqual(['a', 'b', 'd', 'e']);
    expect(boldText(peer)).toEqual(['a', 'b', 'd', 'e']);
});

// A tab back online sends what it did meanwhile as one update.
test.each<Case>([
    [
        'deletes the start of its line and presses Enter',
        {
            doc: [paragraph('Old ', equation, 'and mine')],
            mine: caret(0, 7),
            edit: (peer) => {
                peer.commands.deleteRange({ from: 1, to: 5 });
                enter(0, 1)(peer);
            },
            expected: ['#', 'anNEWd mine'],
        },
    ],
    [
        'presses Enter before it and types a letter',
        {
            doc: [paragraph('Mine and theirs')],
            mine: caret(0, 11),
            edit: (peer) => {
                enter(0, 4)(peer);
                insert(1, 0, 'x')(peer);
            },
            expected: ['Mine', 'x and thNEWeirs'],
        },
    ],
    [
        'makes its line a heading and types at the end',
        {
            doc: [paragraph('Mine')],
            mine: caret(0, 2),
            edit: (peer) => {
                caret(0, 0)(peer);
                peer.commands.setHeading({ level: 1 });
                insert(0, 4, ' x')(peer);
            },
            expected: ['MiNEWne x'],
        },
    ],
    // Yjs tidies the bold after the split, in a second transaction of the same update.
    [
        'presses Enter before a word this tab made bold',
        {
            doc: [paragraph('one two three four')],
            mine: (me) => {
                range(0, 4, 7)(me);
                me.commands.toggleBold();
                caret(0, 15)(me);
            },
            edit: enter(0, 3),
            expected: ['one', ' two three fNEWour'],
        },
    ],
])('a caret stays at its text when a peer, in one update, %s', (_, { doc, mine, edit, expected }) => {
    const { me, peer, apart } = twoTabs(...doc, paragraph('End'));
    apart(() => {
        mine(me);
        edit(peer);
    });
    type(me, 'NEW');
    expect(textOf(me)).toEqual([...expected, 'End']);
    expect(textOf(peer)).toEqual([...expected, 'End']);
});

// Two comments on the same words are two marks of one name. Compared by name alone, the peer's unchanged text would be
// written again, as a copy without what this tab types meanwhile.
test("a peer's Enter before a line with overlapping comments keeps what this tab types in it meanwhile", () => {
    const marks = ['c1', 'c2'].map((cardId) => ({ type: 'comment', attrs: { cardId } }));
    const { me, peer, apart } = twoTabs(paragraph({ ...text('Mine'), marks }, ' and theirs'));
    apart(() => {
        insert(0, 8, ' not')(me);
        enter(0, 0)(peer);
    });
    expect(textOf(me)).toEqual(['', 'Mine and not theirs']);
    expect(textOf(peer)).toEqual(textOf(me));
});

// A selection of cells in two tables can't be made. An error there would lose the peer's edit, as this tab's next key
// writes its old doc back.
test('a peer moving one of the selected rows to another table keeps their edit', () => {
    const { me, peer } = twoTabs(table(['a', 'b'], ['c', 'd']), table(['e', 'f']), paragraph('End'));
    cells(0, 3)(me);
    const { doc, tr } = peer.state;
    const row = doc.child(0).child(1);
    const from = 1 + doc.child(0).child(0).nodeSize;
    tr.delete(from, from + row.nodeSize);
    peer.view.dispatch(tr.insert(tr.doc.child(0).nodeSize + 1, row));
    const moved = ['a', 'b', 'c', 'd', 'e', 'f', 'End'];
    expect(textOf(peer)).toEqual(moved);
    expect(textOf(me)).toEqual(moved);
});

// A row and a column that cross leave the new row a cell short. This tab adds the cell on its screen, and writes it
// once this person types or moves the caret.
test('a caret below a table that crossing edits left ragged stays as a peer types', () => {
    const { me, peer, apart } = twoTabs(table(['a', 'b'], ['c', 'd']), paragraph('Mine'), paragraph('Theirs'));
    apart(() => {
        caret(0, 0)(me);
        me.commands.addRowAfter();
        caret(textOf(me).indexOf('Mine'), 2)(me);
        caret(0, 0)(peer);
        peer.commands.addColumnAfter();
    });
    insert(textOf(peer).indexOf('Theirs'), 0, 'x')(peer);
    type(me, 'NEW');
    expect(textOf(me).slice(-2)).toEqual(['MiNEWne', 'xTheirs']);
    expect(textOf(peer)).toEqual(textOf(me));
});

// Each tab squares the table on its own screen. Saved while nobody does anything, the two repairs cross and leave it
// ragged again.
test('a table that crossing edits left ragged is stored squared once, with the next edit', () => {
    const { me, peer, apart } = twoTabs(table(['a', 'b'], ['c', 'd']), paragraph('Mine'), paragraph('Theirs'));
    apart(() => {
        caret(0, 0)(me);
        me.commands.addRowAfter();
        caret(0, 0)(peer);
        peer.commands.addColumnAfter();
    });
    const squared = ['a', '', 'b', '', '', '', 'c', '', 'd', 'Mine', 'Theirs'];
    for (let round = 0; round < 3; round++) {
        apart(() => {
            updateIdly(me);
            updateIdly(peer);
        });
        expect(textOf(me)).toEqual(squared);
        expect(textOf(peer)).toEqual(squared);
    }
    insert(9, 0, 'x')(me);
    expect(textOf(me)).toEqual([...squared.slice(0, -2), 'xMine', 'Theirs']);
    expect(peer.getJSON()).toEqual(me.getJSON());
});

const mergedOverRows: JSONContent = {
    type: 'table',
    content: [
        {
            type: 'tableRow',
            content: [
                { type: 'tableCell', content: [paragraph('a')] },
                { type: 'tableCell', attrs: { rowspan: 2 }, content: [paragraph('b')] },
            ],
        },
        { type: 'tableRow', content: [{ type: 'tableCell', content: [paragraph('c')] }] },
    ],
};

// Both tabs miss the same cell. Stored as a cell of each, the two leave the table ragged again, at every letter that
// crosses.
test.each([
    ['a new row', table(['a', 'b'], ['c', 'd']), 'addRowAfter', [3, 3, 3]],
    ['a new first row', table(['a', 'b'], ['c', 'd']), 'addRowBefore', [3, 3, 3]],
    ['a second row', table(['a', 'b']), 'addRowAfter', [3, 3]],
    ['a row inside a merged cell', mergedOverRows, 'addRowAfter', [3, 2, 2]],
] as const)('a table that %s and a column left ragged grows no more while two people type at once', (...row) => {
    const [, content, addRow, cellsPerRow] = row;
    const { me, peer, apart } = twoTabs(content);
    apart(() => {
        caret(0, 0)(me);
        me.commands[addRow]();
        caret(0, 0)(peer);
        peer.commands.addColumnAfter();
    });
    for (let round = 0; round < 6; round++) {
        apart(() => {
            type(me, 'x');
            type(peer, 'y');
        });
    }
    expect(me.state.doc.child(0).children.map((tableRow) => tableRow.childCount)).toEqual([...cellsPerRow]);
    expect(textOf(me).join('').match(/[xy]/g)).toHaveLength(12);
    expect(peer.getJSON()).toEqual(me.getJSON());
});

// Yjs holds a selected cell by its own item, so the cell that squares the table is stored as it is selected.
test('only the selected cells of a table that crossing edits left ragged are cleared after a peer types', () => {
    const { me, peer, apart } = twoTabs(table(['a', 'b'], ['c', 'd']), paragraph('Theirs'));
    apart(() => {
        caret(0, 0)(me);
        me.commands.addRowBefore();
        insert(0, 0, 'New')(me);
        caret(1, 0)(peer);
        peer.commands.addColumnAfter();
    });
    expect(textOf(me)).toEqual(['', 'New', '', 'a', 'b', '', 'c', 'd', '', 'Theirs']);
    cells(0, 6)(me);
    insert(9, 0, 'x')(peer);
    me.commands.deleteSelection();
    expect(textOf(me)).toEqual(['', 'New', '', '', 'b', '', '', 'd', '', 'xTheirs']);
    expect(textOf(peer)).toEqual(textOf(me));
});

// The cell that squares the table is nobody's edit. In an undo step, it would go with what a peer typed there.
test("an undo leaves the cell that squared a table that crossing edits left ragged, with a peer's words in it", () => {
    const { me, peer, apart } = twoTabs(table(['a', 'b'], ['c', 'd']), paragraph('Mine'));
    const undoManager = yUndoPluginKey.getState(me.state)?.undoManager;
    apart(() => {
        caret(0, 0)(me);
        me.commands.addRowAfter();
        caret(0, 0)(peer);
        peer.commands.addColumnAfter();
    });
    undoManager.stopCapturing();
    type(me, 'x');
    insert(5, 0, 'Theirs')(peer);
    const typed = ['xa', '', 'b', '', '', 'Theirs', 'c', '', 'd', 'Mine'];
    expect(textOf(me)).toEqual(typed);
    me.commands.undo();
    expect(textOf(me)).toEqual(['a', ...typed.slice(1)]);
    expect(textOf(peer)).toEqual(textOf(me));
    me.commands.redo();
    expect(textOf(me)).toEqual(typed);
    expect(textOf(peer)).toEqual(typed);
});

test('a move of the caret that stores the cell of a squared table keeps the redo', () => {
    const { me, peer, apart } = twoTabs(table(['a', 'b'], ['c', 'd']), paragraph('Mine'));
    apart(() => {
        caret(0, 0)(me);
        me.commands.addRowAfter();
        yUndoPluginKey.getState(me.state)?.undoManager.stopCapturing();
        insert(6, 0, 'x')(me);
        me.commands.undo();
        caret(0, 0)(peer);
        peer.commands.addColumnAfter();
    });
    caret(9, 3)(me);
    me.commands.redo();
    expect(textOf(me)).toEqual(['a', '', 'b', '', '', '', 'c', '', 'd', 'xMine']);
    expect(textOf(peer)).toEqual(textOf(me));
});

test('a format picked at the caret holds until the next letter while a peer types', () => {
    const { me, peer } = twoTabs(paragraph('Mine '), paragraph('Theirs'));
    caret(0, 5)(me);
    me.commands.toggleBold();
    insert(1, 0, 'x')(peer);
    type(me, 'now');
    expect(boldText(peer)).toEqual(['now']);
    expect(textOf(peer)).toEqual(['Mine now', 'xTheirs']);
});

test('one undo takes back a word typed while a peer types', () => {
    const { me, peer } = twoTabs(paragraph('Mine '), paragraph('Theirs'));
    const undoManager = yUndoPluginKey.getState(me.state)?.undoManager;
    undoManager.stopCapturing();
    undoManager.captureTimeout = Number.POSITIVE_INFINITY;
    caret(0, 5)(me);
    for (const letter of 'now') {
        insert(1, 0, 'x')(peer);
        updateIdly(me);
        type(me, letter);
    }
    me.commands.undo();
    expect(textOf(me)).toEqual(['Mine ', 'xxxTheirs']);
    expect(textOf(peer)).toEqual(textOf(me));
});

test('an undo drops a format picked at the caret', () => {
    const { me } = twoTabs(paragraph('Mine'));
    type(me, 'x');
    caret(0, 2)(me);
    me.commands.toggleBold();
    me.commands.undo();
    type(me, 'y');
    expect(boldText(me)).toEqual([]);
});

// Built again, every line under a peer's edit is drawn again, which is slow in a long doc.
test("a peer's letter builds only the paragraph it lands in", () => {
    const { me, peer } = twoTabs(...Array.from({ length: 20 }, (_, i) => paragraph(`Line ${i}`)));
    // The first one builds the paragraphs this tab made itself.
    insert(0, 0, 'x')(peer);
    const before = new Set(me.state.doc.children);
    insert(0, 0, 'x')(peer);
    expect(me.state.doc.children.filter((node) => before.has(node)).length).toBe(19);
});

// Yjs stores no mark on a line break, so the one this tab made has a bold its peer never sees.
test("a peer's letter leaves both tabs with the same line break after one is made bold", () => {
    const { me, peer } = twoTabs(paragraph('a', { type: 'hardBreak' }, 'b'), paragraph('Theirs'));
    me.commands.setTextSelection({ from: 1, to: 4 });
    me.commands.toggleBold();
    insert(1, 0, 'x')(peer);
    expect(me.getJSON()).toEqual(peer.getJSON());
});

test('the binding lets go of the blocks this tab deleted', () => {
    const { me, peer } = twoTabs(paragraph('Mine'), paragraph('Theirs'));
    const mapped = () => ySyncPluginKey.getState(me.state)?.binding.mapping.size ?? 0;
    insert(1, 0, 'x')(peer);
    const before = mapped();
    me.commands.insertContentAt(0, table(['a', 'b'], ['c', 'd']));
    me.commands.deleteRange({ from: 0, to: me.state.doc.child(0).nodeSize });
    insert(1, 0, 'x')(peer);
    expect(mapped()).toBe(before);
});
