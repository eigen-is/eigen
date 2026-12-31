// Each keystroke in a formula rebuilds the editor's colored spans, then puts the caret back. Typing key by key
// must end with the text as typed, wherever the spans split: at a newline, a string literal or a reference.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import type { Context } from '../../../state/context';
import { handleFormulaInput } from '../../../state/modules/formula-editor';
import { workbookContextFactory } from '../factories/context';

installHappyDom();

let input: HTMLDivElement;
let bar: HTMLDivElement;
let ctx: Context;
beforeEach(() => {
    input = document.createElement('div');
    input.id = 'sheet-rich-text-editor';
    input.contentEditable = 'true';
    bar = document.createElement('div');
    bar.id = 'sheet-functionbox-cell';
    // The editors are pre-wrap, so a browser reads a typed newline back; happy-dom's innerText drops it.
    for (const editor of [input, bar]) Object.defineProperty(editor, 'innerText', { get: () => editor.textContent });
    document.body.append(input);
    input.focus();
    document.getSelection()?.collapse(input, 0);
    ctx = workbookContextFactory({ editingCellPosition: [0, 0] });
});
afterEach(() => input.remove());

// What the browser does with a typed key: it adds the text to the text node at the caret, the caret after it.
function typeAtCaret(text: string) {
    const selection = document.getSelection();
    const { anchorNode, anchorOffset } = selection ?? {};
    if (!(anchorNode instanceof Text) || anchorOffset == null) return pasteAtCaret(text);
    anchorNode.insertData(anchorOffset, text);
    selection?.collapse(anchorNode, anchorOffset + text.length);
}

// What insertHTML does, as Alt+Enter uses it: the text is a node of its own at the caret.
function pasteAtCaret(text: string) {
    const caret = document.getSelection()?.getRangeAt(0);
    if (!caret) throw new Error('no caret');
    const node = document.createTextNode(text);
    caret.insertNode(node);
    document.getSelection()?.collapse(node, text.length);
}

function backspace() {
    const selection = document.getSelection();
    const { anchorNode, anchorOffset } = selection ?? {};
    if (!(anchorNode instanceof Text) || !anchorOffset) throw new Error('no character before the caret');
    anchorNode.deleteData(anchorOffset - 1, 1);
    selection?.collapse(anchorNode, anchorOffset - 1);
}

// Each key, then the editor's input event. Alt+Enter is two: a newline with a space, and the delete of that space.
function type(keys: string) {
    for (const key of keys) {
        if (key === '\n') {
            pasteAtCaret('\n ');
            handleFormulaInput(ctx, bar, input);
            backspace();
            handleFormulaInput(ctx, bar, input);
            continue;
        }
        typeAtCaret(key);
        handleFormulaInput(ctx, bar, input);
    }
}

describe('typing a formula key by key', () => {
    for (const formula of ['=SUM(A2:\nA4)', '=VLOOKUP("k3",A1:B4,2)', '="ab"&"c"', '=1+\n2']) {
        test(JSON.stringify(formula), () => {
            type(formula);
            expect([input.textContent, bar.textContent]).toEqual([formula, formula]);
        });
    }

    test('inside a closed call, as after an arrow key', () => {
        type('=SUM()');
        const rpar = input.querySelector('.sheet-formula-text-rpar')?.firstChild;
        if (!rpar) throw new Error('no closing parenthesis');
        document.getSelection()?.collapse(rpar, 0);
        type('A1,"x"');
        expect(input.textContent).toBe('=SUM(A1,"x")');
    });

    test('a text over all of it', () => {
        type('=A1');
        input.replaceChildren();
        document.getSelection()?.collapse(input, 0);
        type('hello');
        expect(input.textContent).toBe('hello');
    });
});

describe('the functions offered for a name being typed', () => {
    const offered = () => ctx.functionCandidates.map(({ n }) => n);

    test('the one of that name first, then those that start with it, then those that hold it, ten in all', () => {
        type('=N');
        expect(offered().slice(0, 4)).toEqual(['N', 'NA', 'NETWORKDAYS', 'NETWORKDAYS.INTL']);
        expect(offered()).toHaveLength(10);
        input.replaceChildren();
        document.getSelection()?.collapse(input, 0);
        type('=OR');
        expect(offered().slice(0, 4)).toEqual(['OR', 'CORREL', 'ERROR.TYPE', 'FLOOR']);
    });

    test('a name no function holds closes the list', () => {
        type('=SUM');
        expect(offered()).toContain('SUM');
        type('ZZ');
        expect(offered()).toEqual([]);
    });
});
