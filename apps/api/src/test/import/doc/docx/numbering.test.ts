import { describe, expect, test } from 'bun:test';
import type { JSONContent } from '@tiptap/core';
import { importDocxBody, nodesOfType } from '../../../fixtures/golden-docx';

// Word's counters, in document order.

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const numbered = (numId: number, text: string, ilvl = 0, pPr = '') =>
    `<w:p><w:pPr>${pPr}<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr></w:pPr>${run(text)}</w:p>`;
const plain = (text: string) => `<w:p>${run(text)}</w:p>`;
const level = (ilvl: number, format: string, text: string, extra = '') =>
    `<w:lvl w:ilvl="${ilvl}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/>${extra}</w:lvl>`;

const NUMBERING = `<w:abstractNum w:abstractNumId="10">${level(0, 'decimal', '%1.')}${level(1, 'decimal', '%1.%2.')}</w:abstractNum>
<w:abstractNum w:abstractNumId="11">${level(0, 'lowerLetter', '%1)')}</w:abstractNum>
<w:abstractNum w:abstractNumId="12">${level(0, 'upperRoman', '%1.')}</w:abstractNum>
<w:abstractNum w:abstractNumId="13">${level(0, 'none', '')}</w:abstractNum>
<w:num w:numId="10"><w:abstractNumId w:val="10"/></w:num>
<w:num w:numId="11"><w:abstractNumId w:val="10"/></w:num>
<w:num w:numId="12"><w:abstractNumId w:val="10"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>
<w:num w:numId="13"><w:abstractNumId w:val="11"/></w:num>
<w:num w:numId="14"><w:abstractNumId w:val="12"/></w:num>
<w:num w:numId="15"><w:abstractNumId w:val="13"/></w:num>`;

const imported = async (body: string) => (await importDocxBody(body, { numbering: NUMBERING })).json;
const lists = (json: JSONContent) =>
    nodesOfType(json, 'orderedList').map((list) => [
        list.attrs?.['start'],
        list.attrs?.['type'],
        (list.content ?? []).length,
    ]);

describe('counters', () => {
    test('lists sharing a definition continue across a paragraph between them', async () => {
        const json = await imported(
            [numbered(10, 'One'), numbered(10, 'Two'), plain('Between'), numbered(11, 'Three')].join(''),
        );
        expect(lists(json)).toEqual([
            [1, null, 2],
            [3, null, 1],
        ]);
    });

    test('a start override restarts the shared counter once', async () => {
        const json = await imported(
            [numbered(10, 'One'), numbered(10, 'Two'), plain('Between'), numbered(12, 'One'), numbered(12, 'Two')].join(
                '',
            ),
        );
        expect(lists(json)).toEqual([
            [1, null, 2],
            [1, null, 2],
        ]);
    });

    test('letters and roman numerals keep their type', async () => {
        const json = await imported([numbered(13, 'a'), plain('Between'), numbered(14, 'I')].join(''));
        expect(lists(json)).toEqual([
            [1, 'a', 1],
            [1, 'I', 1],
        ]);
    });

    // An untyped list numbers by depth, 1. a. i. as Google's default: a level drawn so stores no type, a nested decimal '1'.
    test('a nested decimal level is type 1, and a level that draws as its depth does stores none', async () => {
        const numbering = `<w:abstractNum w:abstractNumId="1">${level(0, 'decimal', '%1.')}${level(1, 'decimal', '%2.')}${level(2, 'lowerRoman', '%3.')}</w:abstractNum>
<w:abstractNum w:abstractNumId="2">${level(0, 'lowerLetter', '%1.')}${level(1, 'lowerLetter', '%2.')}${level(2, 'upperLetter', '%3.')}</w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num>`;
        const body = [0, 1, 2, 0, 1, 2].map((ilvl, index) => numbered(index < 3 ? 1 : 2, `${index}`, ilvl)).join('');
        expect(lists((await importDocxBody(body, { numbering })).json)).toEqual([
            [1, null, 1],
            [1, '1', 1],
            [1, null, 1],
            [1, 'a', 1],
            [1, null, 1],
            [1, 'A', 1],
        ]);
    });

    // eigen-prose.css counts the numbered lists around a list through a table, as the writer does.
    test('a list in a table in a numbered item numbers by the lists around the table', async () => {
        const indent = '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr>';
        const numbering = [1, 2, 3]
            .map((id) => {
                const format = id === 2 ? 'lowerLetter' : 'decimal';
                return `<w:abstractNum w:abstractNumId="${id}">${level(0, format, '%1.', indent)}</w:abstractNum><w:num w:numId="${id}"><w:abstractNumId w:val="${id}"/></w:num>`;
            })
            .join('');
        const cell = `${numbered(2, 'a')}${plain('between')}${numbered(3, 'b')}`;
        const body = `${numbered(1, 'One')}<w:tbl><w:tblPr><w:tblInd w:w="720" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc>${cell}</w:tc></w:tr></w:tbl>`;
        const json = (await importDocxBody(body, { numbering })).json;
        expect(nodesOfType(json, 'table')).toHaveLength(1);
        expect(nodesOfType(nodesOfType(json, 'listItem')[0] ?? {}, 'table')).toHaveLength(1);
        expect(lists(json)).toEqual([
            [1, null, 1],
            [1, null, 1],
            [1, '1', 1],
        ]);
    });

    // A plain object would read the prototype's constructor as a type.
    test('a format named after an object key is a decimal list', async () => {
        const numbering = `<w:abstractNum w:abstractNumId="1">${level(0, 'constructor', '%1.')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>`;
        expect(lists((await importDocxBody(numbered(1, 'One'), { numbering })).json)).toEqual([[1, null, 1]]);
    });

    test('a level numbered none is no list', async () => {
        expect(lists(await imported(numbered(15, 'Plain')))).toEqual([]);
    });

    // The schema holds no numbered heading, so its label is text, as Word draws it.
    test('a numbered heading keeps its label as text', async () => {
        const heading = '<w:pStyle w:val="Heading1"/>';
        const json = await imported(
            [
                numbered(10, 'Intro', 0, heading),
                numbered(10, 'Scope', 1, heading),
                numbered(10, 'Method', 0, heading),
            ].join(''),
        );
        expect(nodesOfType(json, 'heading').map((node) => nodesOfType(node, 'text')[0]?.text)).toEqual([
            '1. Intro',
            '1.1. Scope',
            '2. Method',
        ]);
    });

    test('the numbers one level down start again under the next item', async () => {
        const heading = '<w:pStyle w:val="Heading1"/>';
        const json = await imported([0, 1, 1, 0, 1].map((ilvl) => numbered(10, 'Part', ilvl, heading)).join(''));
        expect(nodesOfType(json, 'heading').map((node) => nodesOfType(node, 'text')[0]?.text)).toEqual([
            '1. Part',
            '1.1. Part',
            '1.2. Part',
            '2. Part',
            '2.1. Part',
        ]);
    });

    // No list holds a title either: it keeps its look and its number as text.
    test.each(['Title', 'Subtitle'])('a numbered %s keeps its label as text', async (name) => {
        const styles = `<w:style w:type="paragraph" w:styleId="${name}"><w:name w:val="${name}"/></w:style>`;
        const { json } = await importDocxBody(numbered(10, 'Report', 0, `<w:pStyle w:val="${name}"/>`), {
            numbering: NUMBERING,
            styles,
        });
        expect((json.content ?? []).map((node) => [node.type, nodesOfType(node, 'text')[0]?.text])).toEqual([
            [name.toLowerCase(), '1. Report'],
        ]);
    });

    const headings = async (body: string, numbering: string, styles = '') =>
        nodesOfType((await importDocxBody(body, { numbering, styles })).json, 'heading').map(
            (node) => nodesOfType(node, 'text')[0]?.text,
        );
    const heading = (style: string, text: string, pPr = '') =>
        `<w:p><w:pPr><w:pStyle w:val="${style}"/>${pPr}</w:pPr>${run(text)}</w:p>`;

    // ECMA-376 §17.9.23: a style's numbering without a level takes the level whose pStyle names the style.
    test("a heading style's numbering without a level takes the level that names the style", async () => {
        const numbering = `<w:abstractNum w:abstractNumId="1">${level(0, 'decimal', '%1.', '<w:pStyle w:val="Heading2"/>')}${level(1, 'decimal', '%1.%2', '<w:pStyle w:val="Heading3"/>')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>`;
        const style = (id: string, name: string) =>
            `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style>`;
        const body = [
            heading('Heading2', 'Intro'),
            heading('Heading3', 'Scope'),
            heading('Heading3', 'Method'),
            heading('Heading2', 'Results'),
        ].join('');
        expect(
            await headings(body, numbering, `${style('Heading2', 'heading 2')}${style('Heading3', 'heading 3')}`),
        ).toEqual(['1. Intro', '1.1 Scope', '1.2 Method', '2. Results']);
    });

    test('a legal level shows every number in its label in arabic', async () => {
        const numbering = `<w:abstractNum w:abstractNumId="1">${level(0, 'upperRoman', '%1.')}${level(1, 'lowerLetter', '%1.%2', '<w:isLgl/>')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>`;
        const body = [
            numbered(1, 'Intro', 0, '<w:pStyle w:val="Heading1"/>'),
            numbered(1, 'Scope', 1, '<w:pStyle w:val="Heading1"/>'),
        ].join('');
        expect(await headings(body, numbering)).toEqual(['I. Intro', '1.1 Scope']);
    });

    // Word spells a Symbol bullet in the private use area, which no font of Eigen's draws.
    test("a heading's Symbol bullet is the character the font draws", async () => {
        const numbering = `<w:abstractNum w:abstractNumId="1">${level(0, 'bullet', '\uf0b7', '<w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol" w:hint="default"/></w:rPr>')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>`;
        expect(await headings(numbered(1, 'Intro', 0, '<w:pStyle w:val="Heading1"/>'), numbering)).toEqual(['• Intro']);
    });
});
