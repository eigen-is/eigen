// The doc's link autolinks the word a space or Enter ends, as TipTap's does, read through a text walk where a footnote's
// note is one space, so a URL typed after a reference links itself alone.
import { expect, test } from 'bun:test';
import type { JSONContent } from '@tiptap/core';
import { Editor } from '@tiptap/core';
import { getDocExtensions } from '../../../../docs/eigendoc';
import { costRatio } from '../../../cost-ratio';
import { installHappyDom } from '../../../happy-dom';

installHappyDom();

function typed(content: JSONContent[], at: (editor: Editor) => number, keys: (string | { paste: string })[]): string[] {
    const editor = new Editor({ extensions: getDocExtensions(), content: { type: 'doc', content } });
    editor.commands.setTextSelection(at(editor));
    for (const key of keys) {
        if (typeof key !== 'string') editor.view.pasteText(key.paste, new ClipboardEvent('paste'));
        else if (key === 'Enter') editor.commands.splitBlock();
        else for (const char of key) editor.view.dispatch(editor.state.tr.insertText(char));
    }
    const linked: string[] = [];
    editor.state.doc.descendants((node) => {
        const link = node.marks.find((mark) => mark.type.name === 'link');
        if (node.isText && link) linked.push(`${node.text} ${link.attrs.href}`);
    });
    editor.destroy();
    return linked;
}

const end = (editor: Editor) => (editor.state.doc.firstChild?.nodeSize ?? 0) - 1;
const paragraph = (...content: JSONContent[]): JSONContent => ({ type: 'paragraph', content });
const text = (t: string): JSONContent => ({ type: 'text', text: t });

test('a URL a space or Enter ends is a link, and a word is none', () => {
    expect(typed([paragraph(text('See'))], end, [' example.com '])).toEqual(['example.com http://example.com']);
    expect(typed([paragraph(text('See'))], end, [' https://eigen.is/docs', 'Enter'])).toEqual([
        'https://eigen.is/docs https://eigen.is/docs',
    ]);
    expect(typed([paragraph(text('See'))], end, [' plain words '])).toEqual([]);
});

test('past a footnote the URL links itself alone', () => {
    const note = { type: 'footnote', content: [paragraph(text('Hello world'))] };
    expect(typed([paragraph(text('Claim'), note)], end, [' then example.com '])).toEqual([
        'example.com http://example.com',
    ]);
    expect(typed([paragraph(text('Claim'), note)], end, ['example.com '])).toEqual(['example.com http://example.com']);
});

test.each([
    ['a space', ' more'],
    ['a dot', '. More'],
    ['a comma', ', more'],
    ['a letter', 's'],
])('%s typed at the end of a pasted URL is no part of the link', (_case, after) => {
    const url = 'https://eigen.is/docs';
    expect(typed([paragraph(text('See '))], end, [{ paste: url }, after])).toEqual([`${url} ${url}`]);
});

test('a link set with nothing selected inserts its address, and a refused address inserts nothing', () => {
    const editor = new Editor({ extensions: getDocExtensions(), content: '<p>See</p>' });
    editor.commands.setTextSelection(4);
    expect(editor.commands.setLink({ href: 'javascript:alert(1)' })).toBe(false);
    expect(editor.state.doc.textContent).toBe('See');
    editor.commands.setLink({ href: 'https://eigen.is' });
    editor.view.dispatch(editor.state.tr.insertText('.'));
    const [, link, after] = editor.state.doc.firstChild?.children ?? [];
    expect([link?.text, link?.marks[0]?.attrs['href']]).toEqual(['https://eigen.is', 'https://eigen.is']);
    expect([after?.text, after?.marks]).toEqual(['.', []]);
    editor.destroy();
});

// A peer can store any class, and one of Eigen's own utilities would lay the link over the page.
test('a stored class stays on the link and is not drawn', () => {
    const attrs = { href: 'https://eigen.is', class: 'fixed inset-0 z-50' };
    const editor = new Editor({
        extensions: getDocExtensions(),
        content: { type: 'doc', content: [paragraph({ ...text('link'), marks: [{ type: 'link', attrs }] })] },
    });
    expect(editor.state.doc.firstChild?.firstChild?.marks[0]?.attrs['class']).toBe(attrs.class);
    expect(editor.getHTML()).toBe(
        '<p><a target="_blank" rel="noopener noreferrer" href="https://eigen.is">link</a></p>',
    );
    editor.destroy();
});

test('a space after a long unbroken run costs about what it does in prose of that length', async () => {
    const spaces = (content: string) => ({
        setup: () => new Editor({ extensions: getDocExtensions(), content: `<p>${content}</p>` }),
        run: (editor: Editor) => {
            editor.commands.setTextSelection(end(editor));
            for (let i = 0; i < 400; i++) editor.view.dispatch(editor.state.tr.insertText('a '));
            editor.destroy();
        },
    });
    expect(await costRatio(spaces(`${'x'.repeat(4000)} a`), spaces('word '.repeat(800)))).toBeLessThan(5);
});
