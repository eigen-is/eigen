import { describe, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { caretTakesRange, functionHTMLGenerate } from '../../../state/modules/formula-editor';
import { workbookContextFactory } from '../factories/context';

installHappyDom();

// The formula bar and the in-cell editor render this output through innerHTML, and a
// cell's `f` text is a schemaless CRDT string — any collaborator can author one, and an
// xlsx import carries one in. Tokens were interpolated into spans raw, so markup in a
// formula reached the DOM as markup.
describe('state/formula-editor — functionHTMLGenerate', () => {
    test('escapes markup in formula text', () => {
        const html = functionHTMLGenerate('=<img src=q onerror=alert(1)>');
        expect(html).not.toContain('<img');
    });

    test('escapes markup inside a quoted string argument', () => {
        const html = functionHTMLGenerate('=CONCAT("<img src=q onerror=alert(1)>")');
        expect(html).not.toContain('<img');
    });

    test('still colors a plain formula', () => {
        const html = functionHTMLGenerate('=SUM(A1:A3)');
        expect(html).toContain('sheet-formula-text-func');
        expect(html).toContain('SUM');
    });

    test('renders comparison and concat operators readably', () => {
        // `<` and `&` are real formula operators; escaped, innerHTML renders them back.
        const html = functionHTMLGenerate('=IF(A1<B1,A1&"x",0)');
        expect(html).toContain('&lt;');
        expect(html).toContain('&amp;');
    });

    test('passes a non-formula through untouched', () => {
        expect(functionHTMLGenerate('plain text')).toBe('plain text');
    });

    // The bar shows the text of a stored formula that never parsed without its =, and a peer writes that text.
    test('escapes markup in text that is no formula', () => {
        expect(functionHTMLGenerate('x<img src=q onerror=alert(1)>')).toBe('x&lt;img src=q onerror=alert(1)&gt;');
    });
});

// The editor puts the caret back as an offset into its whole text after a rebuild, so the
// spans must render exactly the typed formula, escaped tokens included.
describe('state/formula-editor — generated HTML measures like its rendered text', () => {
    for (const formula of [
        '=A1&B1',
        '=A1<B1',
        '=IF(A1<>2,1,0)',
        '=A1>=5',
        '=CONCAT("a&b")',
        '=A1  + B1 ',
        "='<img src=q onerror=alert(1)>'!A1",
        '=SUM("<img src=q onerror=alert(1)>")',
        '=x<img src=q onerror=alert(1)>',
        '=<b>x</b>(1,<i>)',
        '={"<b>",1}+<s>',
        "='<b>x</b>'(1)",
        "='<b>x</b>'",
        '="<img src=q onerror=alert(1)>',
        "={1,'<b>'}",
        'x<img src=q onerror=alert(1)>',
    ]) {
        test(`${formula} renders as itself, its markup as text`, () => {
            const rendered = document.createElement('div');
            rendered.innerHTML = functionHTMLGenerate(formula);
            expect(rendered.textContent).toBe(formula);
            expect(rendered.querySelector(':not(span)')).toBeNull();
        });
    }
});

describe('state/formula-editor — reference colors', () => {
    test('every reference in a long formula gets a color', () => {
        const refs = Array.from({ length: 50 }, (_, i) => `A${i + 1}`);
        const html = functionHTMLGenerate(`=SUM(${refs.join(',')})`);
        const colors = [...html.matchAll(/rangeindex="\d+" dir="auto" style="color:([^;]*);"/g)].map((m) => m[1]);
        expect(colors).toHaveLength(50);
        expect(colors.every((c) => c?.startsWith('#'))).toBe(true);
    });
});

// A picked range goes in where the character before the caret opens one: a bracket, a comma or an operator. The
// character is the last of a span, however long the span is.
describe('state/formula-editor — caretTakesRange', () => {
    function caretIn(html: string, at: (editor: HTMLElement) => [Node, number]) {
        const editor = document.createElement('div');
        editor.id = 'sheet-rich-text-editor';
        editor.innerHTML = html;
        document.body.replaceChildren(editor);
        const range = document.createRange();
        range.setStart(...at(editor));
        document.getSelection()?.removeAllRanges();
        document.getSelection()?.addRange(range);
        return editor;
    }

    test('after the last character of a span of several, the range goes after that span', () => {
        const ctx = workbookContextFactory();
        const editor = caretIn('<span>SUM(</span>', (root) => [root.firstChild?.firstChild ?? root, 4]);
        expect(caretTakesRange(ctx)).toBe(true);
        expect(ctx.picker.rangeSetValueTo).toBe(editor.firstChild);
        caretIn('<span>A1+B</span>', (root) => [root.firstChild?.firstChild ?? root, 4]);
        expect(caretTakesRange(ctx)).toBe(false);
    });

    test('at the start of a span, the span before it decides', () => {
        const ctx = workbookContextFactory();
        caretIn('<span>SUM(</span><span>A1</span>', (root) => [root.lastChild?.firstChild ?? root, 0]);
        expect(caretTakesRange(ctx)).toBe(true);
        caretIn('<span>A1+B</span><span>2</span>', (root) => [root.lastChild?.firstChild ?? root, 0]);
        expect(caretTakesRange(ctx)).toBe(false);
    });
});
