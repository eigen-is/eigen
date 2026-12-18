// A light editor reads a blank line of a mail as one line, however the mail wrote it, and hands its content on as plain
// text that keeps quotes and lists apart. Where Enter leaves a quote, one Enter puts the caret on a normal line between
// the two halves, for quoted paragraphs, line breaks, lists and quotes in quotes alike, and Backspace joins them again.
import { afterEach, expect, test } from 'bun:test';
import type { Editor } from '@tiptap/react';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const { LightEditor } = await import('../../../components/editor/light-editor');

let unmount = async () => {};
afterEach(() => unmount());

async function open(content: string, leaveQuoteOnEnter = true) {
    const ready: { editor?: Editor; text?: string } = {};
    ({ unmount } = await renderInDocument(
        createElement(LightEditor, {
            content,
            leaveQuoteOnEnter,
            toolbar: 'none',
            onReady: ({ editor, text }) => Object.assign(ready, { editor, text }),
        }),
    ));
    const { editor, text } = ready;
    if (!editor) throw new Error('the editor never got ready');
    const press = (key: string) =>
        act(async () => {
            editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        });
    // `|` in the content marks the caret, and leaves the text once the caret stands there.
    const placeCaret = () =>
        act(async () => {
            editor.state.doc.descendants((node, pos) => {
                const at = node.text?.indexOf('|') ?? -1;
                if (at >= 0) editor.commands.deleteRange({ from: pos + at, to: pos + at + 1 });
                if (at >= 0) editor.commands.setTextSelection(pos + at);
            });
        });
    // The empty paragraph the editor keeps below a quote or a list is no part of what a test looks at.
    const html = () => editor.getHTML().replace(/<p><\/p>$/, '');
    const write = (typed: string) => act(async () => void editor.commands.insertContent(typed));
    return { press, placeCaret, html, write, text };
}

test.each([
    ['in a paragraph', '<p>a</p><p><br></p><p>b</p>', '<p>a</p><p></p><p>b</p>'],
    ['in a div, as Gmail writes it', '<div>a</div><div><br></div><div>b</div>', '<p>a</p><p></p><p>b</p>'],
    ['in a quote', '<blockquote><p>a</p><p><br></p></blockquote>', '<blockquote><p>a</p><p></p></blockquote>'],
    ['after text, where it shows nothing', '<p>a<br></p><p>b</p>', '<p>a</p><p>b</p>'],
    ['between two lines, where it stays', '<p>a<br>b</p>', '<p>a<br>b</p>'],
])('a line break alone %s', async (_where, content, expected) => {
    const { html } = await open(content);
    expect(html()).toBe(expected);
});

test.each([
    [
        'between paragraphs',
        '<blockquote><p>a|</p><p>b</p></blockquote>',
        '<blockquote><p>a</p></blockquote><p>X</p><blockquote><p>b</p></blockquote>',
    ],
    [
        'beside blank lines, which go',
        '<blockquote><p>a|</p><p><br></p><p>&nbsp;</p><p>b</p></blockquote>',
        '<blockquote><p>a</p></blockquote><p>X</p><blockquote><p>b</p></blockquote>',
    ],
    [
        'between line breaks',
        '<blockquote><p>a|<br><br>b<br>c</p></blockquote>',
        '<blockquote><p>a</p></blockquote><p>X</p><blockquote><p>b<br>c</p></blockquote>',
    ],
    [
        'in the middle of a line',
        '<blockquote><p>a|b</p></blockquote>',
        '<blockquote><p>a</p></blockquote><p>X</p><blockquote><p>b</p></blockquote>',
    ],
    [
        'in a numbered list, which counts on',
        '<blockquote><ol><li><p>a|</p></li><li><p>b</p></li></ol></blockquote>',
        '<blockquote><ol><li><p>a</p></li></ol></blockquote><p>X</p><blockquote><ol start="2"><li><p>b</p></li></ol></blockquote>',
    ],
    [
        'above a nested list',
        '<blockquote><ul><li><p>a|</p><ul><li><p>b</p></li></ul></li></ul></blockquote>',
        '<blockquote><ul><li><p>a</p></li></ul></blockquote><p>X</p><blockquote><ul><li><p></p><ul><li><p>b</p></li></ul></li></ul></blockquote>',
    ],
    [
        'in a quote in a quote',
        '<blockquote><p>a</p><blockquote><p>b|</p><p>c</p></blockquote></blockquote>',
        '<blockquote><p>a</p><blockquote><p>b</p></blockquote></blockquote><p>X</p><blockquote><blockquote><p>c</p></blockquote></blockquote>',
    ],
    ['at the top', '<blockquote><p>|a</p></blockquote>', '<p>X</p><blockquote><p>a</p></blockquote>'],
    ['at the end', '<blockquote><p>a|</p></blockquote>', '<blockquote><p>a</p></blockquote><p>X</p>'],
    ['in an empty quote', '<p>a</p><blockquote><p>|</p></blockquote>', '<p>a</p><p>X</p>'],
])('one Enter leaves a quote %s', async (_where, content, expected) => {
    const { press, placeCaret, html, write } = await open(content);
    await placeCaret();
    await press('Enter');
    await write('X');
    expect(html()).toBe(expected);
});

test('Backspace on the line Enter made joins the quote again, with the caret where it was', async () => {
    const { press, placeCaret, html, write } = await open('<blockquote><p>a|</p><p>b</p></blockquote>');
    await placeCaret();
    await press('Enter');
    await press('Backspace');
    await write('X');
    expect(html()).toBe('<blockquote><p>aX</p><p>b</p></blockquote>');
});

test('Enter stays in the quote of an editor that does not ask to leave it', async () => {
    const { press, placeCaret, html, write } = await open('<blockquote><p>a|</p><p>b</p></blockquote>', false);
    await placeCaret();
    await press('Enter');
    await write('X');
    expect(html()).toBe('<blockquote><p>a</p><p>X</p><p>b</p></blockquote>');
});

test.each([
    ['paragraphs, with one blank line for any number', '<p>a</p><p></p><p></p><p>b<br>c</p>', 'a\n\nb\nc'],
    ['an answer between quoted lines', '<blockquote><p>a?</p></blockquote><p>b</p>', '> a?\n\nb'],
    ['the paragraphs of a quote', '<blockquote><p>a</p><p>b<br><br>c</p></blockquote>', '> a\n>\n> b\n>\n> c'],
    ['a quote in a quote', '<blockquote><p>a</p><blockquote><p>b</p></blockquote></blockquote>', '> a\n>\n> > b'],
    ['a list', '<p>a</p><ul><li><p>b</p></li><li><p>c<br>d</p></li></ul>', 'a\n\n- b\n- c\n  d'],
    [
        'a numbered list with a list in it',
        '<ol start="9"><li><p>a</p></li><li><p>b</p><ul><li><p>c</p></li></ul></li></ol>',
        '9. a\n10. b\n    - c',
    ],
])('the plain text of %s', async (_what, content, expected) => {
    const { text } = await open(content);
    expect(text).toBe(expected);
});

test('the plain text of a deeply nested quote stays in proportion to the mail', async () => {
    const { text } = await open(`${'<blockquote>'.repeat(100)}<p>a</p>${'</blockquote>'.repeat(100)}`);
    expect(text?.length).toBeLessThan(50);
});

test('text typed after a pasted URL is no part of the link', async () => {
    const { placeCaret, html } = await open('<p>See |</p>');
    await placeCaret();
    const editable: (HTMLElement & { editor?: Editor }) | null = document.querySelector('.ProseMirror');
    await act(async () => {
        editable?.editor?.view.pasteText('https://eigen.is', new ClipboardEvent('paste'));
        for (const char of '. More') editable?.editor?.view.dispatch(editable.editor.state.tr.insertText(char));
    });
    expect(html()).toEndWith('href="https://eigen.is">https://eigen.is</a>. More</p>');
});
