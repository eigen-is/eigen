import { describe, expect, test } from 'bun:test';
import type { JSONContent } from '@tiptap/core';
import { Styles } from '../../../../lib/import/doc/docx/styles';
import { parseOoxml, W_NS } from '../../../../lib/ooxml/ooxml';
import { importDocxBody, marksOfType, nodesOfType } from '../../../fixtures/golden-docx';

// What a paragraph style means: roles come from style names along the basedOn chain, which Word keeps English.

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const styled = (style: string, text: string) => `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>${run(text)}</w:p>`;
const style = (id: string, name: string, extra = '') =>
    `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>${extra}</w:style>`;
const types = (json: JSONContent) =>
    (json.content ?? []).map((node) => (node.type === 'heading' ? `heading${node.attrs?.['level']}` : node.type));
const colored = (color: string, text: string) =>
    `<w:r><w:rPr><w:color w:val="${color}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;

describe('code block language', () => {
    // The writer's carrier is the style's name; a LibreOffice re-save renames the id and keeps the name.
    const CODE_STYLES = `${style('CodeBlock', 'Code Block', '<w:rPr><w:rFonts w:ascii="JetBrains Mono" w:hAnsi="JetBrains Mono"/></w:rPr>')}
${style('CodeBlockjavascript', 'Code Block (javascript)', '<w:basedOn w:val="CodeBlock"/>')}
${style('CodeBlock-python', 'Code Block (python)', '<w:basedOn w:val="CodeBlock"/>')}
${style('CodeBlock-klingon', 'Code Block (klingon)', '<w:basedOn w:val="CodeBlock"/>')}`;

    test('the language rides the style name, and blocks of two languages stay apart', async () => {
        const body = [
            styled('CodeBlockjavascript', 'const a = 1;'),
            styled('CodeBlockjavascript', 'const b = 2;'),
            styled('CodeBlock-python', 'print(a)'),
            styled('CodeBlock-klingon', 'Qapla'),
            styled('CodeBlock', 'plain'),
        ].join('');
        const { json } = await importDocxBody(body, { styles: CODE_STYLES });
        expect(
            nodesOfType(json, 'codeBlock').map((block) => [
                block.attrs?.['language'],
                nodesOfType(block, 'text')[0]?.text,
            ]),
        ).toEqual([
            ['javascript', 'const a = 1;\nconst b = 2;'],
            ['python', 'print(a)'],
            [null, 'Qapla\nplain'],
        ]);
    });
});

describe('roles', () => {
    test('headings, the Title and the Subtitle by name whatever the id', async () => {
        const styles = `${style('Kop2', 'heading 2')}${style('Titel', 'Title')}${style('Ondertitel', 'Subtitle')}`;
        const body = [styled('Kop2', 'Two'), styled('Titel', 'Title'), styled('Ondertitel', 'Sub')].join('');
        expect(types((await importDocxBody(body, { styles })).json)).toEqual(['heading2', 'title', 'subtitle']);
    });

    test("a custom style's outline level is a heading; a TOC entry's is not", async () => {
        const styles = `${style('Chapter', 'Chapter', '<w:pPr><w:outlineLvl w:val="1"/></w:pPr>')}${style('TOC1', 'toc 1', '<w:pPr><w:outlineLvl w:val="0"/></w:pPr>')}`;
        const body = [styled('Chapter', 'Chapter'), styled('TOC1', 'Entry')].join('');
        expect(types((await importDocxBody(body, { styles })).json)).toEqual(['heading2', 'paragraph']);
    });

    // Word's TOC Heading is based on Heading 1 at outline level 9, which in Word is body text: its "Contents" lists
    // in no outline. The writer sets 9 on a split heading's later pieces directly, and those stay headings.
    test('a style whose chain sets outline level 9 is body text, a paragraph that sets it directly is not', async () => {
        const styles = `${style('Heading1', 'heading 1', '<w:pPr><w:outlineLvl w:val="0"/></w:pPr>')}${style('TOCHeading', 'TOC Heading', '<w:basedOn w:val="Heading1"/><w:pPr><w:outlineLvl w:val="9"/></w:pPr>')}`;
        const direct = `<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:outlineLvl w:val="9"/></w:pPr>${run('Piece')}</w:p>`;
        const body = [styled('TOCHeading', 'Contents'), styled('Heading1', 'One'), direct].join('');
        expect(types((await importDocxBody(body, { styles })).json)).toEqual(['paragraph', 'heading1', 'heading1']);
    });

    test("a heading style's bold is the heading's, no mark; a Quote's italic is the quote's", async () => {
        const styles = `${style('Heading2', 'heading 2', '<w:rPr><w:b/></w:rPr>')}${style('Quote', 'Quote', '<w:rPr><w:i/></w:rPr>')}`;
        const { json } = await importDocxBody(`${styled('Heading2', 'Head')}${styled('Quote', 'Said')}`, { styles });
        expect(types(json)).toEqual(['heading2', 'blockquote']);
        expect([...marksOfType(json, 'bold'), ...marksOfType(json, 'italic')]).toEqual([]);
    });

    // A heading draws its own size and weight; Word's italic Heading 4 and its color are looks Eigen's heading lacks.
    test("a heading style's italic and color stay marks, as its bold and size don't", async () => {
        const styles = style(
            'Heading4',
            'heading 4',
            '<w:rPr><w:b/><w:i/><w:color w:val="2F5496"/><w:sz w:val="28"/></w:rPr>',
        );
        const { json } = await importDocxBody(styled('Heading4', 'Four'), { styles });
        expect(types(json)).toEqual(['heading4']);
        expect(nodesOfType(json, 'text')[0]?.marks).toEqual([
            { type: 'textStyle', attrs: { color: '#2f5496', fontFamily: null, fontSize: null, caps: null } },
            { type: 'italic' },
        ]);
    });

    // A title and a subtitle draw their size at the body's weight, upright: a style's bold and italic stay marks.
    test.each([
        ['Title', 'title'],
        ['Subtitle', 'subtitle'],
    ])("a %s style's bold and italic stay marks, its size is the node's", async (name, type) => {
        const styles = `<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>${style(name, name, '<w:rPr><w:b/><w:i/><w:sz w:val="16"/></w:rPr>')}`;
        const { json } = await importDocxBody(styled(name, 'Big'), { styles });
        expect(types(json)).toEqual([type]);
        expect(nodesOfType(json, 'text')[0]?.marks).toEqual([{ type: 'bold' }, { type: 'italic' }]);
    });

    // The subtitle draws Google Docs' grey, which a Google Docs re-save writes on each run: there it is no mark. Another
    // grey on a subtitle, and that grey on a title, stay.
    test("the subtitle's own grey is no mark, any other color is", async () => {
        const styles = `${style('Title', 'Title')}${style('Subtitle', 'Subtitle')}`;
        const body = `<w:p><w:pPr><w:pStyle w:val="Subtitle"/></w:pPr>${colored('666666', 'Sub ')}${colored('5A5A5A', 'dark')}</w:p><w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr>${colored('666666', 'Grey')}</w:p>`;
        const { json } = await importDocxBody(body, { styles });
        expect(nodesOfType(json, 'text').map((node) => [node.text, node.marks?.[0]?.attrs?.['color']])).toEqual([
            ['Sub ', undefined],
            ['dark', '#5a5a5a'],
            ['Grey', '#666666'],
        ]);
    });
});

// G6: a heading set in body-sized text by hand reads as body text in Word; size alone demotes nothing, as Word's
// Heading 4 to 6 are 11 pt on an 11 pt Normal.
describe('headings in body-sized text', () => {
    const STYLES = `<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>${style('Heading1', 'heading 1', '<w:rPr><w:b/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr>')}${style('Heading4', 'heading 4', '<w:rPr><w:b/><w:i/></w:rPr>')}${style('Heading6', 'heading 6', '<w:rPr><w:sz w:val="20"/></w:rPr>')}`;
    const sized = (text: string, size?: number) =>
        `<w:r>${size ? `<w:rPr><w:sz w:val="${size}"/></w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
    const heading = (id: string, runs: string) => `<w:p><w:pPr><w:pStyle w:val="${id}"/></w:pPr>${runs}</w:p>`;
    const read = async (body: string) => {
        const { json } = await importDocxBody(body, { styles: STYLES });
        return {
            types: types(json),
            bold: marksOfType(json, 'bold').map((mark) => mark.text),
            italic: marksOfType(json, 'italic').map((mark) => mark.text),
        };
    };

    test('a Heading 1 whose runs all carry a direct size of 9 pt on an 11 pt body is a bold paragraph', async () => {
        expect(await read(heading('Heading1', `${sized('Small ', 18)}${sized('title', 18)}`))).toEqual({
            types: ['paragraph'],
            bold: ['Small title'],
            italic: [],
        });
    });

    test('a Heading 4 at the body size with no direct size stays a heading', async () => {
        expect(await read(heading('Heading4', sized('Four')))).toEqual({
            types: ['heading4'],
            bold: [],
            italic: ['Four'],
        });
    });

    test('a Heading 4 whose runs carry the body size directly is a bold italic paragraph', async () => {
        expect(await read(heading('Heading4', sized('Four', 20)))).toEqual({
            types: ['paragraph'],
            bold: ['Four'],
            italic: ['Four'],
        });
    });

    test.each([
        ['Title', 'Title'],
        ['Subtitle', 'Subtitle'],
    ])('a 28 pt %s whose runs carry the 11 pt body size directly is a paragraph', async (_name, name) => {
        const { json } = await importDocxBody(heading(name, sized('Plain', 22)), {
            styles: `${STYLES}${style(name, name, '<w:rPr><w:sz w:val="56"/></w:rPr>')}`,
        });
        expect(types(json)).toEqual(['paragraph']);
    });

    test.each([
        ['Heading 1 with a direct size above the body', heading('Heading1', sized('Big', 24)), 'heading1'],
        ['Heading 6 of 10 pt with its own size set directly', heading('Heading6', sized('Six', 20)), 'heading6'],
        [
            'Heading 1 with a run without a direct size',
            heading('Heading1', `${sized('Small ', 18)}${sized('and not')}`),
            'heading1',
        ],
    ])('a %s stays a heading', async (_name, body, type) => {
        expect((await read(body)).types).toEqual([type]);
    });

    // Word draws complex script at szCs, so an Arabic heading is body-sized by it, not by sz.
    test.each([
        [
            'Arabic at a direct szCs of 9 pt reads as body text',
            'عنوان صغير',
            '<w:sz w:val="36"/><w:szCs w:val="18"/>',
            'paragraph',
        ],
        [
            'Arabic at a direct sz of 9 pt and szCs of 18 pt stays a heading',
            'عنوان صغير',
            '<w:sz w:val="18"/><w:szCs w:val="36"/>',
            'heading1',
        ],
        [
            'Latin and Arabic at a direct sz of 18 pt and szCs of 9 pt stays a heading',
            'Title عنوان',
            '<w:sz w:val="36"/><w:szCs w:val="18"/>',
            'heading1',
        ],
        [
            'Latin and Arabic at a direct sz and szCs of 9 pt reads as body text',
            'Title عنوان',
            '<w:sz w:val="18"/><w:szCs w:val="18"/>',
            'paragraph',
        ],
        [
            'Latin marked rtl at a direct szCs of 9 pt reads as body text',
            'Title',
            '<w:rtl/><w:sz w:val="36"/><w:szCs w:val="18"/>',
            'paragraph',
        ],
    ])('a Heading 1 of %s', async (_name, text, rPr, type) => {
        const body = heading('Heading1', `<w:r><w:rPr>${rPr}</w:rPr><w:t>${text}</w:t></w:r>`);
        expect((await read(body)).types).toEqual([type]);
    });

    // A numbered heading is outline structure; demoted, its number would read as a list.
    test.each([
        ['its style', 'Numbered', ''],
        ['the paragraph', 'Heading1', '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>'],
    ])('a Heading 1 numbered by %s, its runs at 9 pt, stays a heading with its label', async (_name, id, numPr) => {
        const numbered = style(
            'Numbered',
            'Numbered Heading',
            '<w:basedOn w:val="Heading1"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr>',
        );
        const numbering =
            '<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>';
        const body = `<w:p><w:pPr><w:pStyle w:val="${id}"/>${numPr}</w:pPr>${sized('Small ', 18)}${sized('title', 18)}</w:p>`;
        const { json } = await importDocxBody(body, { styles: `${STYLES}${numbered}`, numbering });
        const text = nodesOfType(json, 'text')
            .map((node) => node.text)
            .join('');
        expect([types(json), text]).toEqual([['heading1'], '1. Small title']);
    });

    // In a cell the table style's size is the heading's where its own style sets none, as it is the runs'.
    test.each([
        ['14 pt, its runs set to the 11 pt body', 28, 22, 'paragraph'],
        ['8 pt, its runs set to 9 pt', 16, 18, 'heading4'],
    ])('a Heading 4 in a table whose style is %s', async (_name, tableSize, runSize, type) => {
        const table = `<w:style w:type="table" w:styleId="Sized"><w:name w:val="Sized"/><w:rPr><w:sz w:val="${tableSize}"/></w:rPr></w:style>`;
        const body = `<w:tbl><w:tblPr><w:tblStyle w:val="Sized"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>${heading('Heading4', sized('Four', runSize))}</w:tc></w:tr></w:tbl><w:p/>`;
        const { json } = await importDocxBody(body, { styles: `${STYLES}${table}` });
        expect(types(nodesOfType(json, 'tableCell')[0] ?? {})).toEqual([type]);
    });
});

describe('a style with no id', () => {
    const NAMELESS = `<w:styles xmlns:w="${W_NS}"><w:style w:type="character"><w:name w:val="Nameless"/><w:rPr><w:b/></w:rPr></w:style></w:styles>`;
    const styles = () => new Styles(parseOoxml(NAMELESS) ?? undefined, { font: () => undefined });

    test('is not the look of no style, whichever is resolved first', () => {
        const noneFirst = styles();
        expect(noneFirst.run(undefined)).toEqual({});
        expect(noneFirst.run('')).toEqual({ bold: true });
        const emptyFirst = styles();
        expect(emptyFirst.run('')).toEqual({ bold: true });
        expect(emptyFirst.run(undefined)).toEqual({});
    });
});

// Only a paragraph style is a paragraph's default; a character or table style with the id Normal is none.
describe('the default paragraph style', () => {
    const stylesOf = (inner: string) =>
        new Styles(parseOoxml(`<w:styles xmlns:w="${W_NS}">${inner}</w:styles>`) ?? undefined, {
            font: () => undefined,
        });

    test('is the style marked default, else a paragraph style with the id Normal', () => {
        expect(stylesOf(style('Normal', 'Normal')).defaultParagraph).toBe('Normal');
        expect(
            stylesOf('<w:style w:type="character" w:styleId="Normal"><w:name w:val="Normal"/></w:style>')
                .defaultParagraph,
        ).toBeUndefined();
    });
});
