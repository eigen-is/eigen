import { describe, expect, test } from 'bun:test';
import { MAX_HTML_BYTES } from '@workspace/lib/vector';
import { at, graphic, p, page, readParts } from '../../../fixtures/odp';

// A slide's speaker notes come from the notes frame of the page inside its page.

const frame = (kind: string, inner: string) =>
    `<draw:frame ${at(10, 10, 200, 200)} presentation:class="${kind}"><draw:text-box>${inner}</draw:text-box></draw:frame>`;
const notesPage = (inner: string) => `<presentation:notes>${inner}</presentation:notes>`;
const notesOf = (shapes: string, automatic = '') => {
    const { slides, warnings } = readParts({ shapes, automatic });
    expect(warnings).toEqual([]);
    return slides[0].notes;
};

const BOLD =
    '<style:style style:name="B" style:family="text"><style:text-properties fo:font-weight="bold" fo:font-size="40pt" fo:color="#ff0000"/></style:style>';
const bold = (text: string) => `<text:span text:style-name="B">${text}</text:span>`;

describe("a slide's notes", () => {
    test('are its paragraphs with their marks, links and lists, without the empty lines at the end', () => {
        const list =
            '<text:list><text:list-item><text:p>a</text:p><text:list><text:list-item><text:p>b</text:p></text:list-item></text:list></text:list-item></text:list>';
        const link = '<text:a xlink:href="https://example.com">site</text:a>';
        const inner = `${p('Welcome')}${p('')}${p(`one<text:line-break/>${bold('two')} ${link}`)}${list}${p('')}${p(bold(' '))}`;
        expect(notesOf(notesPage(frame('notes', inner)), BOLD)).toBe(
            '<p>Welcome</p><p></p><p>one<br><strong>two</strong> <a href="https://example.com">site</a></p><ul><li><p>a</p><ul><li><p>b</p></li></ul></li></ul>',
        );
    });

    test('keep a mark that all of their text has', () => {
        expect(notesOf(notesPage(frame('notes', p(bold('all bold')))), BOLD)).toBe('<p><strong>all bold</strong></p>');
    });

    test('are not what else the page holds, and none of it is on the slide', () => {
        const others = `<draw:page-thumbnail ${at(0, 0, 9, 9)} presentation:class="page"/>${frame('page-number', p('7'))}${frame('footer', p('Foot'))}`;
        const { slides } = readParts({ pages: page(notesPage(others + frame('notes', p('Mine')))) + page(others) });
        expect(slides.map(({ notes }) => notes)).toEqual(['<p>Mine</p>', '']);
        expect(readParts({ shapes: notesPage(others) }).slides[0].elements).toEqual([]);
    });

    test('say the number of their slide', () => {
        const inner = p('Slide <text:page-number>&lt;number&gt;</text:page-number>');
        const { slides } = readParts({ pages: page('') + page(notesPage(frame('notes', inner))) });
        expect(slides[1].notes).toBe('<p>Slide 2</p>');
    });

    test('are none where nobody wrote any', () => {
        for (const inner of ['', p(''), p('<text:line-break/>')])
            expect(notesOf(notesPage(frame('notes', inner)), graphic('Text', ''))).toBe('');
        expect(notesOf('')).toBe('');
    });

    test('are cut to their cap, and weigh on the deck', () => {
        const deck = (slides: number) =>
            readParts({ pages: page(notesPage(frame('notes', p('x'.repeat(MAX_HTML_BYTES + 1))))).repeat(slides) });
        expect(deck(1).slides[0].notes.length).toBe(MAX_HTML_BYTES);
        expect(() => deck(500)).toThrow('too large');
    });
});
