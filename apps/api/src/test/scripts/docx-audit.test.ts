import { afterAll, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { JSONContent } from '@tiptap/core';
import { DEFAULT_NORMAL_STYLE, DEFAULT_PAGE_SETUP } from '@workspace/lib/docs/eigendoc';
import { costRatio } from '@workspace/lib/test/cost-ratio';
import { writeZip } from '../../lib/core/zip';
import { writeDocx } from '../../lib/export/doc/docx/to-docx';
import { docxToPmJson } from '../../lib/import/doc/docx/from-docx';
import type { Feature, Tally } from '../../scripts/docx-audit';
import {
    auditImported,
    auditSource,
    classifyDocx,
    compareRuns,
    compareTallies,
    runAudit,
    runRoundtrip,
} from '../../scripts/docx-audit';
import { sampleChartParts } from '../fixtures/chart-parts';
import { buildAllFeaturesDocJson, buildAllFeaturesDocMedia } from '../fixtures/golden-documents';
import { buildDocxWithBody, GOLDEN_DOCX_IMAGE_RUN } from '../fixtures/golden-docx';
import { PIXEL_PNG } from '../fixtures/pptx';
import { rejectionOf } from '../rejection-test-helpers';

// The audit measures a docx importer against what Word shows, so what it counts is pinned here: Word's semantics on
// the source side, the eigendoc JSON on the other, and one measure for every importer.

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'docx-audit-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const HEADING_STYLES =
    '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="Heading 2"/><w:basedOn w:val="Heading1"/></w:style>';

const BOLD_STYLES = `<w:style w:type="paragraph" w:styleId="Loud"><w:name w:val="Loud"/><w:rPr><w:b/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Louder"><w:name w:val="Louder"/><w:basedOn w:val="Loud"/></w:style>
<w:style w:type="character" w:styleId="Strong"><w:name w:val="Strong"/><w:rPr><w:b/></w:rPr></w:style>`;

// Numbered from 1 with a visible label; numId 8 shares its counters, numId 9 restarts them at 5.
const NUMBERING = `<w:abstractNum w:abstractNumId="7"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%1.%2)"/><w:suff w:val="space"/></w:lvl></w:abstractNum>
<w:num w:numId="7"><w:abstractNumId w:val="7"/></w:num>
<w:num w:numId="8"><w:abstractNumId w:val="7"/></w:num>
<w:num w:numId="9"><w:abstractNumId w:val="7"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="5"/></w:lvlOverride></w:num>`;

async function source(body: string, styles = ''): Promise<Tally> {
    return auditSource(await buildDocxWithBody(body, { styles, numbering: NUMBERING }));
}

function count(tally: Tally, feature: Feature): number {
    return tally.counts.get(feature) ?? 0;
}

const run = (text: string, rPr = '') =>
    `<w:r>${rPr && `<w:rPr>${rPr}</w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r>`;

const paragraph = (text: string, pPr = '') => `<w:p>${pPr && `<w:pPr>${pPr}</w:pPr>`}${text && run(text)}</w:p>`;

const styled = (style: string, text: string, pPr = '') => paragraph(text, `<w:pStyle w:val="${style}"/>${pPr}`);

const item = (numId: number, text: string, ilvl = 0) =>
    paragraph(text, `<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr>`);

describe('source side', () => {
    // A trim that backtracks per start position is quadratic in a run of spaces: 100,000 of them took 7 s.
    test("a w:t's interior spaces cost the trim what letters do", async () => {
        const docx = (filler: string) => buildDocxWithBody(`<w:p><w:r><w:t> a${filler}b </w:t></w:r></w:p>`);
        const [spaces, letters] = [await docx(' '.repeat(10_000)), await docx('x'.repeat(10_000))];
        expect(auditSource(spaces).words).toEqual(['a', 'b']);
        const rounds = (input: ArrayBuffer) => () => {
            for (let i = 0; i < 80; i++) auditSource(input);
        };
        const ratio = await costRatio({ run: rounds(spaces) }, { run: rounds(letters) });
        expect(ratio).toBeLessThan(5);
    });

    test('an equation counts as one and is no text, each of an m:oMathPara, a deleted one or one in a field code none', async () => {
        const math =
            '<m:oMath><m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:oMath>';
        const p = (inner: string) =>
            `<w:p xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">${inner}</w:p>`;
        const sentence = p(`${run('So')}${math}${run('holds')}`);
        const field = `<w:r><w:fldChar w:fldCharType="begin"/></w:r>${math}<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
        const body = `${sentence}${p(`<w:del w:id="1" w:author="a">${math}</w:del>${field}`)}${p(`<m:oMathPara>${math}${math}</m:oMathPara>`)}`;
        const tally = await source(body);
        expect([tally.words, count(tally, 'equations')]).toEqual([['So', 'holds'], 3]);
        const imported = auditImported(docxToPmJson(Buffer.from(await buildDocxWithBody(body))).json);
        expect([imported.words, count(imported, 'equations')]).toEqual([['So', 'holds'], 3]);
    });

    // CT_R holds no math, but the reader reads it there, so the audit counts it too.
    test('an equation directly in a run counts, each of an m:oMathPara there too', async () => {
        const math = '<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>';
        const body = `<w:p xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:r>${math}<m:oMathPara>${math}${math}</m:oMathPara></w:r></w:p>`;
        const imported = auditImported(docxToPmJson(Buffer.from(await buildDocxWithBody(body))).json);
        expect([count(await source(body), 'equations'), count(imported, 'equations')]).toEqual([3, 3]);
    });

    test("a w:t's surrounding whitespace counts only where xml:space preserves it, as Word draws it", async () => {
        const tally = await source(
            '<w:p><w:r><w:t>question\n</w:t></w:r><w:r><w:t>2</w:t></w:r><w:r><w:t xml:space="preserve"> and</w:t></w:r></w:p>',
        );
        expect(tally.words).toEqual(['question2', 'and']);
    });

    test('bold from a paragraph style counts through basedOn, and direct formatting wins over it', async () => {
        const tally = await source(
            `<w:p><w:pPr><w:pStyle w:val="Louder"/></w:pPr>${run('Loud words')}${run(' quiet', '<w:b w:val="0"/>')}</w:p>`,
            BOLD_STYLES,
        );
        expect(tally.marks.get('bold')).toEqual(['Loud', 'words']);
    });

    test('a bold character style in a bold paragraph style toggles bold off, as Word does', async () => {
        const tally = await source(
            `<w:p><w:pPr><w:pStyle w:val="Loud"/></w:pPr>${run('both', '<w:rStyle w:val="Strong"/>')}${run(' one')}</w:p><w:p>${run('strong', '<w:rStyle w:val="Strong"/>')}</w:p>`,
            BOLD_STYLES,
        );
        expect(tally.marks.get('bold')).toEqual(['one', 'strong']);
    });

    test('deleted and moved-away text and field instructions are no text; inserted text and field results are', async () => {
        const field = (instruction: string) =>
            `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve">${instruction}</w:instrText></w:r>`;
        const separate = '<w:r><w:fldChar w:fldCharType="separate"/></w:r>';
        const end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
        const tally = await source(
            `<w:p>${run('Kept ')}<w:del w:id="1" w:author="a"><w:r><w:delText>gone</w:delText></w:r></w:del><w:ins w:id="2" w:author="a">${run('added ')}</w:ins><w:moveFrom w:id="3" w:author="a">${run('moved')}</w:moveFrom></w:p>
<w:p><w:moveTo w:id="4" w:author="a">${run('moved')}</w:moveTo></w:p>
<w:p>${run('Page ')}${field(' PAGE ')}${separate}${run('7')}${end}</w:p>
<w:p>${field(' IF ')}${field(' PAGE ')}${separate}${run('1')}${end}<w:r><w:instrText xml:space="preserve"> = 1 "one" "many" </w:instrText></w:r>${separate}${run('one')}${end}</w:p>`,
        );
        expect(tally.words).toEqual(['Kept', 'added', 'moved', 'Page', '7', 'one']);
    });

    test('a link to a bookmark alone is no link drawing its style but in a TOC, one out of the document a link drawing none', async () => {
        const linkRun = (text: string) => run(text, '<w:rStyle w:val="Hyperlink"/>');
        const begin = (instruction: string) =>
            `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve">${instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>`;
        const end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
        const field = (instruction: string, text: string) => `${begin(instruction)}${linkRun(text)}${end}`;
        const tally = await source(
            `<w:p><w:hyperlink w:anchor="_Toc1">${linkRun('anchor')}</w:hyperlink>${run(' ')}<w:hyperlink r:id="rId3" w:anchor="part">${linkRun('out')}</w:hyperlink></w:p>
<w:p>${field(' HYPERLINK \\l "_Toc2" ', 'field')}${run(' ')}${field(' HYPERLINK "https://example.com" \\l "x" ', 'web')}</w:p>
<w:p><w:fldSimple w:instr=' HYPERLINK \\l "_Toc3" \\h '>${linkRun('simple')}</w:fldSimple>${run(' ')}<w:fldSimple w:instr=" HYPERLINK https://example.org ">${linkRun('bare')}</w:fldSimple></w:p>
<w:p>${begin(' TOC \\o "1-3" \\h ')}<w:hyperlink w:anchor="_Toc4">${linkRun('entry')}</w:hyperlink></w:p>
<w:p>${field(' HYPERLINK \\l "_Toc5" ', 'nested')}${end}</w:p>`,
            '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>',
        );
        const words = (feature: Feature) => tally.marks.get(feature) ?? [];
        expect([words('link'), words('underline'), words('color')]).toEqual([
            ['out', 'web', 'bare'],
            ['anchor', 'field', 'simple'],
            ['anchor', 'field', 'simple'],
        ]);
    });

    test('a merged cell counts once', async () => {
        const cell = (tcPr: string, text: string) =>
            `<w:tc><w:tcPr>${tcPr}</w:tcPr><w:p>${text && run(text)}</w:p></w:tc>`;
        const tally = await source(
            `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>
<w:tr>${cell('<w:vMerge w:val="restart"/>', 'A')}${cell('', 'B')}</w:tr>
<w:tr>${cell('<w:vMerge/>', '')}${cell('', 'C')}</w:tr>
<w:tr>${cell('<w:gridSpan w:val="2"/>', 'D')}</w:tr></w:tbl><w:p/>`,
        );
        expect([
            count(tally, 'tables'),
            count(tally, 'cells'),
            count(tally, 'rowspanCells'),
            count(tally, 'colspanCells'),
        ]).toEqual([1, 4, 1, 1]);
    });

    test('a mark counts the words it touches, however Word splits the runs', async () => {
        const tally = await source(`<w:p>${run('bo', '<w:b/>')}${run('ld x', '<w:b/>')}${run(' plain')}</w:p>`);
        const imported = auditImported({
            type: 'doc',
            content: [
                {
                    type: 'paragraph',
                    content: [
                        { type: 'text', text: 'bold x', marks: [{ type: 'bold' }] },
                        { type: 'text', text: ' plain' },
                    ],
                },
            ],
        });
        expect([tally.marks.get('bold'), imported.marks.get('bold')]).toEqual([
            ['bold', 'x'],
            ['bold', 'x'],
        ]);
    });

    test('a font size is a size other than the body', async () => {
        // No size in the styles: Word's 10 pt body.
        const tally = await source(
            `<w:p>${run('body', '<w:sz w:val="20"/>')}${run(' small', '<w:sz w:val="16"/>')}${run(' big', '<w:sz w:val="28"/>')}</w:p>`,
        );
        expect(tally.marks.get('size')).toEqual(['small', 'big']);
    });

    // As the import reads it: a heading draws its own size, so only a run set apart from its style's has one.
    test("a heading's style size is no font size, a run's own is", async () => {
        const tally = await source(
            `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${run('Plan')}${run(' big', '<w:sz w:val="48"/>')}</w:p>`,
            '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:sz w:val="32"/></w:rPr></w:style>',
        );
        expect(tally.marks.get('size')).toEqual(['big']);
    });

    // As the editor reads it: a size the schema drops draws at the node's own.
    test('an imported font size is one readFontSize reads', () => {
        const sized = (text: string, fontSize: unknown) => ({
            type: 'text',
            text,
            marks: [{ type: 'textStyle', attrs: { fontSize } }],
        });
        const imported = auditImported({
            type: 'doc',
            content: [{ type: 'paragraph', content: [sized('big ', 14), sized('odd', '14pt')] }],
        });
        expect(imported.marks.get('size')).toEqual(['big']);
    });

    test("a footnote's marker is no text on either side", async () => {
        const tally = await source(
            `<w:p>${run('Ouch')}<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="1"/></w:r>${run('.')}</w:p>`,
        );
        // As the reader writes it: the node, holding the note's paragraphs.
        const imported = auditImported({
            type: 'doc',
            content: [
                {
                    type: 'paragraph',
                    content: [
                        { type: 'text', text: 'Ouch' },
                        { type: 'footnote', content: [{ type: 'paragraph' }] },
                        { type: 'text', text: '.' },
                    ],
                },
            ],
        });
        expect([tally.words, count(tally, 'footnotes')]).toEqual([['Ouch', '.'], 1]);
        expect([imported.words, count(imported, 'footnotes'), count(imported, 'superscript')]).toEqual([
            ['Ouch', '.'],
            1,
            0,
        ]);
    });

    test('a numbered heading is a heading whose number is its text, not a list item', async () => {
        const tally = await source(
            `${styled('Heading1', 'Scope', '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="7"/></w:numPr>')}${styled('Heading2', 'Aims', '<w:numPr><w:ilvl w:val="1"/><w:numId w:val="7"/></w:numPr>')}${styled('Heading1', '2023 Budget')}`,
            HEADING_STYLES,
        );
        expect([count(tally, 'numberedHeadings'), count(tally, 'listItems'), count(tally, 'heading1')]).toEqual([
            2, 0, 2,
        ]);
        expect(tally.headings).toEqual([
            { line: '1. Scope', numbered: true },
            { line: '1.a) Aims', numbered: true },
            { line: '2023 Budget', numbered: false },
        ]);
        // Word shows the number, so it is text.
        expect(tally.words.slice(0, 2)).toEqual(['1.', 'Scope']);
    });

    test('a numbered heading is kept when the imported heading starts with the number Word shows', async () => {
        const tally = await source(
            `${styled('Heading1', 'Scope', '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="7"/></w:numPr>')}${styled('Heading1', '2023 Budget')}`,
            HEADING_STYLES,
        );
        const imported = (...texts: string[]) =>
            auditImported({
                type: 'doc',
                content: texts.map((text) => ({
                    type: 'heading',
                    attrs: { level: 1 },
                    content: [{ type: 'text', text }],
                })),
            });
        expect(compareTallies(tally, imported('1. Scope', '2023 Budget')).features['numberedHeadings']).toEqual({
            source: 1,
            imported: 2,
            matched: 1,
            invented: 0,
            kept: 1,
        });
        // A heading that starts with a number of its own is no number Word shows.
        expect(compareTallies(tally, imported('Scope', '2023 Budget')).features['numberedHeadings']).toEqual({
            source: 1,
            imported: 1,
            matched: 0,
            invented: 0,
            kept: 0,
        });
        expect(compareTallies(tally, imported('1. Scope', '2. Budget')).features['numberedHeadings']).toEqual({
            source: 1,
            imported: 2,
            matched: 1,
            invented: 1,
            kept: 1,
        });
    });

    // MS-OI29500 2.1.100 on ECMA-376 17.3.2.40: with no w:val, Word takes the style hierarchy's underline, else none.
    test('an underline without w:val inherits, and is none where nothing underlines', async () => {
        const tally = await source(
            `<w:p>${run('bare', '<w:u/>')}${run(' single', '<w:u w:val="single"/>')}</w:p><w:p><w:pPr><w:pStyle w:val="Under"/></w:pPr>${run('inherited', '<w:u/>')}${run(' off', '<w:u w:val="none"/>')}</w:p>`,
            '<w:style w:type="paragraph" w:styleId="Under"><w:name w:val="Under"/><w:rPr><w:u w:val="single"/></w:rPr></w:style>',
        );
        expect(tally.marks.get('underline')).toEqual(['single', 'inherited']);
    });

    test('a box is no quote and no rule; a left border alone is a quote, a lone bottom border on an empty paragraph a rule', async () => {
        const border = (...sides: string[]) =>
            `<w:pPr><w:pBdr>${sides.map((side) => `<w:${side} w:val="single" w:sz="4" w:space="1" w:color="auto"/>`).join('')}</w:pBdr></w:pPr>`;
        const tally = await source(
            [
                styled('Box', 'Do this'),
                styled('Box', ''),
                styled('Box', 'then that'),
                paragraph('Plain'),
                styled('Box', ''),
                paragraph('Plain'),
                styled('SideHeading', 'Chapter'),
                paragraph('Plain'),
                styled('Ruled', ''),
                paragraph('Plain'),
                styled('Ruled', ''),
                styled('Ruled', ''),
                paragraph('Plain'),
                styled('Aside', 'quoted'),
            ].join(''),
            `${HEADING_STYLES}
<w:style w:type="paragraph" w:styleId="Box"><w:name w:val="Box"/>${border('top', 'left', 'bottom', 'right')}</w:style>
<w:style w:type="paragraph" w:styleId="SideHeading"><w:name w:val="Side Heading"/><w:basedOn w:val="Heading1"/>${border('left')}</w:style>
<w:style w:type="paragraph" w:styleId="Ruled"><w:name w:val="Ruled"/>${border('bottom')}</w:style>
<w:style w:type="paragraph" w:styleId="Aside"><w:name w:val="Aside"/>${border('left')}</w:style>`,
        );
        expect([count(tally, 'blockquotes'), count(tally, 'rules'), count(tally, 'heading1')]).toEqual([1, 1, 1]);
    });

    test('a TOC Heading at outline level 9 is body text, though based on Heading 1', async () => {
        const tally = await source(
            `${styled('TOCHeading', 'Contents')}${styled('Heading1', 'Intro')}`,
            '<w:style w:type="paragraph" w:styleId="TOCHeading"><w:name w:val="TOC Heading"/><w:basedOn w:val="Heading1"/><w:pPr><w:outlineLvl w:val="9"/></w:pPr></w:style>',
        );
        expect([count(tally, 'heading1'), count(tally, 'paragraphs')]).toEqual([1, 2]);
    });

    test("an indent in docDefaults is every paragraph's: a body paragraph still ends the list, a further indented one doesn't", async () => {
        const defaults =
            '<w:docDefaults><w:pPrDefault><w:pPr><w:ind w:left="86"/></w:pPr></w:pPrDefault></w:docDefaults>';
        const ended = await source(
            `${item(7, 'one')}${item(7, 'two')}${paragraph('Between')}${item(7, 'three')}`,
            defaults,
        );
        const continued = await source(
            `${item(7, 'one')}${item(7, 'two')}${paragraph('More of two', '<w:ind w:left="720"/>')}${item(7, 'three')}`,
            defaults,
        );
        expect([count(ended, 'orderedLists'), count(continued, 'orderedLists')]).toEqual([2, 1]);
    });

    test('a checkbox control around a paragraph, a row or a cell is a task, and its glyph no text', async () => {
        const box = (content: string, checked = false) =>
            `<w:sdt><w:sdtPr><w14:checkbox xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w14:checked w14:val="${checked ? 1 : 0}"/></w14:checkbox></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
        const cell = (text: string) => `<w:tc>${paragraph(text)}</w:tc>`;
        const table = (rows: string) => `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl>`;
        const tally = await source(
            `${box(paragraph('☒'), true)}${table(`<w:tr>${cell('Agree')}${box(cell('☐'))}</w:tr>${box(`<w:tr>${cell('☐')}</w:tr>`)}`)}${paragraph('End')}`,
        );
        expect([count(tally, 'taskItems'), count(tally, 'checkedTasks'), count(tally, 'cells')]).toEqual([3, 1, 3]);
        expect(tally.words).toEqual(['Agree', 'End']);
    });

    test("the reader's code style names are code on the source side", async () => {
        const tally = await source(
            `${styled('CodeParagraph', 'let x')}<w:p>${run('cargo', '<w:rStyle w:val="SourceText"/>')}${run(' build')}</w:p>`,
            `<w:style w:type="paragraph" w:styleId="CodeParagraph"><w:name w:val="Code"/></w:style>
<w:style w:type="character" w:styleId="SourceText"><w:name w:val="Source Text"/></w:style>`,
        );
        expect([count(tally, 'codeBlocks'), tally.marks.get('code')]).toEqual([1, ['cargo']]);
    });

    test('a Strict package reads as its transitional twin', () => {
        const strict = 'http://purl.oclc.org/ooxml';
        const rel = (id: string, type: string, target: string) =>
            `<Relationship Id="${id}" Type="${strict}/officeDocument/relationships/${type}" Target="${target}"/>`;
        const rels = (...list: string[]) =>
            `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.join('')}</Relationships>`;
        const docx = writeZip(
            Object.entries({
                '_rels/.rels': rels(rel('rId1', 'officeDocument', 'word/document.xml')),
                'word/_rels/document.xml.rels': rels(rel('rId1', 'styles', 'styles.xml')),
                'word/styles.xml': `<w:styles xmlns:w="${strict}/wordprocessingml/main"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>`,
                'word/document.xml': `<w:document xmlns:w="${strict}/wordprocessingml/main"><w:body>${styled('Heading1', 'Strict title')}${paragraph('Two words')}</w:body></w:document>`,
            }).map(([name, data]) => ({ name, data })),
        );
        const tally = auditSource(docx);
        expect([tally.words, count(tally, 'heading1')]).toEqual([['Strict', 'title', 'Two', 'words'], 1]);
    });

    test('the source is read with core/zip, not JSZip', () => {
        const script = fs.readFileSync(new URL('../../scripts/docx-audit.ts', import.meta.url), 'utf8');
        expect(script).not.toContain("from 'jszip'");
        expect(script).toContain("from '../lib/core/zip'");
    });

    test('a start override restarts its list once', async () => {
        const tally = await source(`${item(7, 'one')}${item(7, 'two')}${item(9, 'five')}${item(9, 'six')}`);
        expect([tally.numbers, count(tally, 'orderedLists'), count(tally, 'orderedStarts')]).toEqual([
            [1, 2, 5, 6],
            2,
            1,
        ]);
    });

    test('lists sharing an abstract definition number on across a paragraph between them', async () => {
        const tally = await source(`${item(7, 'one')}${item(7, 'two')}${paragraph('Between')}${item(8, 'three')}`);
        expect([tally.numbers, count(tally, 'orderedLists'), count(tally, 'orderedStarts')]).toEqual([[1, 2, 3], 2, 1]);
    });
});

describe('both sides', () => {
    // Word draws each character in the face of its script, and a *Bidi theme font in the theme's complex script face.
    test('fonts by script and a Bidi theme font read alike on both sides', async () => {
        const theme = `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office"><a:themeElements><a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri Light"/><a:cs typeface="Times New Roman"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`;
        const docx = await buildDocxWithBody(
            `<w:p>${run('Data 数据', '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Courier New"/>')}${run(' Bidi', '<w:rFonts w:asciiTheme="majorBidi" w:hAnsiTheme="majorBidi"/>')}${run(' Code كود', '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Courier New"/>')}</w:p>`,
            { theme },
        );
        const source = auditSource(docx);
        expect(source.marks.get('font')).toEqual([
            '数据 (JetBrains Mono)',
            'Bidi (Source Serif 4)',
            'كود (JetBrains Mono)',
        ]);
        const { features } = compareTallies(source, auditImported(docxToPmJson(Buffer.from(docx)).json));
        expect(features['font']).toEqual({ source: 3, imported: 3, matched: 3, invented: 0, kept: 1 });
    });

    // Word draws a complex script character's bold, italic and size from bCs, iCs and szCs.
    test('complex script bold and italic read alike on both sides', async () => {
        const docx = await buildDocxWithBody(
            `<w:p>${run('مملكة', '<w:bCs/>')}${run(' Spain', '<w:bCs/><w:iCs/>')}${run(' إسبانيا', '<w:b/><w:iCs/>')}${run(' Madrid', '<w:rtl/><w:bCs/>')}</w:p>`,
        );
        const source = auditSource(docx);
        expect([source.marks.get('bold'), source.marks.get('italic')]).toEqual([['مملكة', 'Madrid'], ['إسبانيا']]);
        const { features } = compareTallies(source, auditImported(docxToPmJson(Buffer.from(docx)).json));
        expect([features['bold']?.kept, features['italic']?.kept]).toEqual([1, 1]);
    });

    // The reader reads a heading of only runs set by hand at most at the body's size as body text.
    test('a heading the reader reads as body text sizes its runs against the body on both sides', async () => {
        const docx = await buildDocxWithBody(
            `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${run('Question', '<w:sz w:val="20"/>')}${run(' fine', '<w:sz w:val="16"/>')}</w:p>`,
            {
                styles: '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:sz w:val="32"/></w:rPr></w:style>',
            },
        );
        const source = auditSource(docx);
        expect(source.marks.get('size')).toEqual(['fine']);
        const { features } = compareTallies(source, auditImported(docxToPmJson(Buffer.from(docx)).json));
        expect([features['size']?.kept, features['size']?.invented]).toEqual([1, 0]);
    });

    // A link style in a color of its own is Word's look; one in the link look is the link's.
    test('a link style in a color of its own counts as color and underline on both sides, the link look on neither', async () => {
        const style = (id: string, color: string) =>
            `<w:style w:type="character" w:styleId="${id}"><w:name w:val="${id}"/><w:rPr><w:color w:val="${color}"/><w:u w:val="single"/></w:rPr></w:style>`;
        const linked = (text: string, id: string) =>
            `<w:hyperlink r:id="rId3">${run(text, `<w:rStyle w:val="${id}"/>`)}</w:hyperlink>`;
        const docx = await buildDocxWithBody(
            `<w:p>${linked('pink', 'Pink')}${run(' ')}${linked('blue', 'Blue')}</w:p>`,
            {
                styles: `${style('Pink', 'E91D63')}${style('Blue', '0000FF')}`,
            },
        );
        const source = auditSource(docx);
        expect([source.marks.get('color'), source.marks.get('underline')]).toEqual([['pink'], ['pink']]);
        const { features } = compareTallies(source, auditImported(docxToPmJson(Buffer.from(docx)).json));
        expect([features['color']?.invented, features['underline']?.invented]).toEqual([0, 0]);
    });

    const fontRun = (text: string, font: string) => run(text, `<w:rFonts w:ascii="${font}" w:hAnsi="${font}"/>`);

    // A body in `font` with one word in `other`, read by the audit and imported by the reader.
    async function fonts(font: string, other: string, heading = '') {
        const docx = await buildDocxWithBody(
            `${styled('Chapter', 'Title')}<w:p>${run('Body text ')}${fontRun('other', other)}</w:p>`,
            {
                styles: `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/></w:rPr></w:rPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:styleId="Chapter"><w:name w:val="heading 1"/>${heading}</w:style>`,
            },
        );
        const { json, style } = docxToPmJson(Buffer.from(docx));
        return { source: auditSource(docx), imported: auditImported(json, style.font) };
    }

    const NO_FONT = { source: 0, imported: 0, matched: 0, invented: 0, kept: null };

    const allIn = (fontFamily: string) =>
        auditImported({
            type: 'doc',
            content: [
                {
                    type: 'paragraph',
                    content: [
                        {
                            type: 'text',
                            text: 'Title Body text other',
                            marks: [{ type: 'textStyle', attrs: { fontFamily } }],
                        },
                    ],
                },
            ],
        });

    test('a Times body is Source Serif 4 on every word, on both sides, and kept only in that font', async () => {
        const { source, imported } = await fonts('Times New Roman', 'Georgia');
        expect(compareTallies(source, imported).features['font']).toEqual({
            source: 4,
            imported: 4,
            matched: 4,
            invented: 0,
            kept: 1,
        });
        expect(compareTallies(source, allIn('JetBrains Mono')).features['font']).toEqual({
            source: 4,
            imported: 4,
            matched: 0,
            invented: 4,
            kept: 0,
        });
    });

    test('a Calibri body is no font on either side, nor a word in Arial or in the document font', async () => {
        const { source, imported } = await fonts('Calibri', 'Arial');
        expect(compareTallies(source, imported).features['font']).toEqual(NO_FONT);
        expect(compareTallies(source, allIn('Inter')).features['font']).toEqual(NO_FONT);
    });

    test('an unknown body font is no font on either side, nor another unknown one', async () => {
        const { source, imported } = await fonts('Zapfino Pro', 'Fraktur Old');
        expect(compareTallies(source, imported).features['font']).toEqual(NO_FONT);
    });

    // fontTable.xml's pitch places a font the map doesn't know, on the source side as in the reader.
    test('an unknown font of fixed pitch is JetBrains Mono on both sides', async () => {
        const docx = await buildDocxWithBody(`<w:p>${run('Body text ')}${fontRun('other', 'Zed Mono')}</w:p>`, {
            fontTable: '<w:font w:name="Zed Mono"><w:family w:val="modern"/><w:pitch w:val="fixed"/></w:font>',
        });
        const { json } = docxToPmJson(Buffer.from(docx));
        expect(compareTallies(auditSource(docx), auditImported(json)).features['font']).toEqual({
            source: 1,
            imported: 1,
            matched: 1,
            invented: 0,
            kept: 1,
        });
    });

    test("a heading style's own font is its words' font, as Word draws them", async () => {
        const { source, imported } = await fonts(
            'Calibri',
            'Calibri',
            '<w:rPr><w:rFonts w:ascii="Cambria" w:hAnsi="Cambria"/></w:rPr>',
        );
        expect([count(source, 'font'), compareTallies(source, imported).features['font']?.kept]).toEqual([1, 1]);
    });

    // Toggles as bold is, and capitals win over small caps on both sides.
    test("caps and small caps count the words Word draws them on, a Title's included, and the reader keeps them", async () => {
        const docx = await buildDocxWithBody(
            `${styled('Title', 'Big Title')}<w:p>${run('both', '<w:caps/><w:smallCaps/>')}${run(' small', '<w:smallCaps/>')}${run(' plain')}</w:p>`,
            {
                styles: '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:rPr><w:caps/></w:rPr></w:style>',
            },
        );
        const { json } = docxToPmJson(Buffer.from(docx));
        const tally = auditSource(docx);
        expect([tally.marks.get('caps'), tally.marks.get('smallCaps')]).toEqual([['Big', 'Title', 'both'], ['small']]);
        const { features } = compareTallies(tally, auditImported(json));
        expect([features['caps'], features['smallCaps']]).toEqual([
            { source: 3, imported: 3, matched: 3, invented: 0, kept: 1 },
            { source: 1, imported: 1, matched: 1, invented: 0, kept: 1 },
        ]);
    });

    test('a paragraph naming a style the file lacks takes the default paragraph style, as Word draws it', async () => {
        const docx = await buildDocxWithBody(`${styled('Gone', 'Lost style')}${paragraph('Body text')}`, {
            styles: `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/></w:rPr></w:rPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/></w:rPr></w:style>`,
        });
        const tally = auditSource(docx);
        const { json, style } = docxToPmJson(Buffer.from(docx));
        const { features } = compareTallies(tally, auditImported(json, style.font));
        expect([count(tally, 'font'), features['font']?.kept]).toEqual([4, 1]);
    });

    test("a heading style's color and italic are its words' marks, its bold the heading's", async () => {
        const docx = await buildDocxWithBody(`${styled('Heading2', 'Blue Aims')}${paragraph('Body text')}`, {
            styles: '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:rPr><w:b/><w:i/><w:color w:val="2F5496"/><w:sz w:val="32"/></w:rPr></w:style>',
        });
        const tally = auditSource(docx);
        expect([tally.marks.get('color'), tally.marks.get('italic'), count(tally, 'bold')]).toEqual([
            ['Blue', 'Aims'],
            ['Blue', 'Aims'],
            0,
        ]);
        const { features } = compareTallies(tally, auditImported(docxToPmJson(Buffer.from(docx)).json));
        expect([features['color']?.invented, features['italic']?.invented]).toEqual([0, 0]);
    });

    // The writer's mapping read back: what the doc holds, the audit finds in its docx. A Word drawing always has a
    // size, so the photo the doc leaves at its own width has one there; the display equation is a paragraph of its own,
    // so the text after it is one more; and a page number is its field's cached 1.
    test("the writer's docx holds what its doc holds", async () => {
        const json = buildAllFeaturesDocJson();
        const docx = writeDocx(
            { json, bands: {}, page: DEFAULT_PAGE_SETUP, style: DEFAULT_NORMAL_STYLE },
            { title: 'Report.eigendoc', media: buildAllFeaturesDocMedia(), lost: () => {} },
        );
        const written = auditSource(docx);
        const cached = (node: JSONContent): JSONContent =>
            node.type === 'pageNumber' ? { type: 'text', text: '1' } : { ...node, content: node.content?.map(cached) };
        const held = auditImported(cached(json));
        expect(Object.fromEntries(written.counts)).toEqual({
            ...Object.fromEntries(held.counts),
            imageWidths: count(held, 'images'),
            paragraphs: count(held, 'paragraphs') + 1,
        });
        expect(count(written, 'equations')).toBe(2);
        expect(written.words.toSorted()).toEqual(held.words.toSorted());
        expect(written.numbers.toSorted()).toEqual(held.numbers.toSorted());
        const marked = (tally: Tally) =>
            Object.fromEntries([...tally.marks].map(([mark, words]) => [mark, words.toSorted()]));
        expect(marked(written)).toEqual(marked(held));
        expect(written.headings).toEqual(held.headings);
    });

    test("the quote's look on a block that keeps its style in a quote is no mark, a color of the user's is", () => {
        const content = [
            { type: 'text', text: 'Plain ' },
            { type: 'text', text: 'red', marks: [{ type: 'textStyle', attrs: { color: '#ff0000' } }] },
        ];
        const done = { type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph', content }] };
        const json: JSONContent = {
            type: 'doc',
            content: [
                {
                    type: 'blockquote',
                    content: [
                        ...[1, 5, 6].map((level) => ({ type: 'heading', attrs: { level }, content })),
                        { type: 'title', content },
                        { type: 'taskList', content: [done] },
                    ],
                },
            ],
        };
        const docx = writeDocx(
            { json, bands: {}, page: DEFAULT_PAGE_SETUP, style: DEFAULT_NORMAL_STYLE },
            { title: 'Quote', media: [], lost: () => {} },
        );
        const { marks } = auditSource(docx);
        expect([marks.get('italic') ?? [], marks.get('color')]).toEqual([[], Array(5).fill('red')]);
    });
});

describe('comparing', () => {
    test('a mark an importer adds where Word has none is invented, and a misplaced one is no keep', async () => {
        const tally = await source(`<w:p>${run('Loud', '<w:b/>')}${run(' quiet words')}</w:p>`);
        const bolded = (bold: (word: string) => boolean) =>
            auditImported({
                type: 'doc',
                content: [
                    {
                        type: 'paragraph',
                        content: ['Loud', ' quiet', ' words'].map((text) => ({
                            type: 'text',
                            text,
                            marks: bold(text.trim()) ? [{ type: 'bold' }] : [],
                        })),
                    },
                ],
            });
        expect(
            compareTallies(
                tally,
                bolded(() => true),
            ).features['bold'],
        ).toEqual({
            source: 1,
            imported: 3,
            matched: 1,
            invented: 2,
            kept: 1,
        });
        expect(
            compareTallies(
                tally,
                bolded((word) => word !== 'Loud'),
            ).features['bold'],
        ).toEqual({
            source: 1,
            imported: 2,
            matched: 0,
            invented: 2,
            kept: 0,
        });
    });

    test('a counted feature invents what the import holds beyond the source', async () => {
        const tally = await source(paragraph('Only text'));
        const imported = auditImported({
            type: 'doc',
            content: [
                { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Only' }] },
                { type: 'paragraph', content: [{ type: 'text', text: 'text' }] },
            ],
        });
        const { features } = compareTallies(tally, imported);
        expect([features['heading1'], features['paragraphs'], features['text']]).toEqual([
            { source: 0, imported: 1, matched: 0, invented: 1, kept: null },
            { source: 1, imported: 2, matched: 1, invented: 1, kept: 1 },
            { source: 2, imported: 2, matched: 2, invented: 0, kept: 1 },
        ]);
    });
});

describe('runs', () => {
    async function corpus(name: string, files: Record<string, ArrayBuffer>): Promise<string> {
        const dir = path.join(scratch, name);
        for (const [file, bytes] of Object.entries(files)) {
            fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
            await Bun.write(path.join(dir, file), bytes);
        }
        return dir;
    }

    test('a crash and a timeout are results, and compare names the files the importers differ on', async () => {
        const dir = await corpus('mixed', {
            'hang.docx': await buildDocxWithBody(`<w:p>${run('HANG')}</w:p>`),
            'nested/throw.docx': await buildDocxWithBody(`<w:p>${run('strong', '<w:rStyle w:val="Strong"/>')}</w:p>`, {
                styles: BOLD_STYLES,
            }),
        });
        const stub = path.join(scratch, 'stub-importer.ts');
        await Bun.write(
            stub,
            `export async function docxToPmJson(buffer) {
                if (buffer.toString('latin1').includes('HANG')) while (true) {}
                throw new Error('stub refuses');
            }`,
        );
        const stubOut = path.join(scratch, 'out-stub');
        const stubRun = await runAudit({ corpus: dir, out: stubOut, importer: stub, name: 'stub', timeoutMs: 1000 });
        expect([stubRun.files, stubRun.crashes, stubRun.timeouts]).toEqual([2, 1, 1]);
        const crashed = JSON.parse(fs.readFileSync(path.join(stubOut, 'files/nested/throw.docx.json'), 'utf8'));
        expect([crashed.import, crashed.error, crashed.features.bold]).toEqual([
            'crash',
            'stub refuses',
            { source: 1, imported: 0, matched: 0, invented: 0, kept: 0 },
        ]);
        expect(fs.readFileSync(path.join(stubOut, 'summary.md'), 'utf8')).toContain(
            '| Bold (words) | 1 | 1 | 0 | 0.0% | 0 |',
        );

        // The reader maps the Strong run style to bold, which the source side counts too: kept, not invented.
        const readerOut = path.join(scratch, 'out-reader');
        const readerRun = await runAudit({ corpus: dir, out: readerOut, name: 'reader', timeoutMs: 30_000 });
        expect([readerRun.crashes, readerRun.timeouts]).toEqual([0, 0]);
        const kept = JSON.parse(fs.readFileSync(path.join(readerOut, 'files/nested/throw.docx.json'), 'utf8'));
        expect(kept.features.bold).toEqual({ source: 1, imported: 1, matched: 1, invented: 0, kept: 1 });

        const comparison = compareRuns(stubOut, readerOut);
        expect(comparison).toContain('| Bold (words) | 1 | 1 | 0.0% | 100.0% | +100.0 | 0 | 0 |');
        expect(comparison).toContain('nested/throw.docx');
    });

    test('a worker that dies and an importer that then fails to load are crashes, and the run goes on to its summary', async () => {
        const dir = await corpus('dying', {
            'a.docx': await buildDocxWithBody(paragraph('first')),
            'b.docx': await buildDocxWithBody(paragraph('second')),
        });
        const marker = path.join(scratch, 'loaded-once');
        // Its own directory: Bun's resolver keeps a listing of scratch from the stub loaded before.
        const stub = path.join(fs.mkdtempSync(path.join(scratch, 'importer-')), 'dying.ts');
        await Bun.write(
            stub,
            `import * as fs from 'node:fs';
            if (fs.existsSync(${JSON.stringify(marker)})) throw new Error('reload refused');
            fs.writeFileSync(${JSON.stringify(marker)}, '');
            export async function docxToPmJson() {
                setTimeout(() => { throw new Error('worker dies'); });
                return new Promise(() => {});
            }`,
        );
        const out = path.join(scratch, 'out-dying');
        const meta = await runAudit({ corpus: dir, out, importer: stub, name: 'dying', timeoutMs: 5000 });
        expect([meta.files, meta.crashes, meta.sourceErrors]).toEqual([2, 2, 0]);
        const second = JSON.parse(fs.readFileSync(path.join(out, 'files/b.docx.json'), 'utf8'));
        expect([second.import, second.error, second.features.text.source]).toEqual([
            'crash',
            expect.stringContaining('reload refused'),
            1,
        ]);
        expect(fs.existsSync(path.join(out, 'summary.md'))).toBe(true);
    });

    test('a reply that is no eigendoc is a crash', async () => {
        const dir = await corpus('malformed', { 'a.docx': await buildDocxWithBody(paragraph('first')) });
        const stub = path.join(fs.mkdtempSync(path.join(scratch, 'importer-')), 'malformed.ts');
        await Bun.write(
            stub,
            'export async function docxToPmJson() { return { json: null, media: [], style: { font: "Inter" } }; }',
        );
        const out = path.join(scratch, 'out-malformed');
        const meta = await runAudit({ corpus: dir, out, importer: stub, name: 'malformed', timeoutMs: 5000 });
        const result = JSON.parse(fs.readFileSync(path.join(out, 'files/a.docx.json'), 'utf8'));
        expect([meta.crashes, result.error]).toEqual([1, 'malformed reply']);
    });

    test('a corpus reached through a symlink is read, and an empty one is refused', async () => {
        const real = await corpus('real', { 'linked.docx': await buildDocxWithBody(paragraph('linked')) });
        const dir = await corpus('symlinked', {});
        fs.mkdirSync(dir, { recursive: true });
        fs.symlinkSync(real, path.join(dir, 'through'));
        const out = path.join(scratch, 'out-symlinked', 'deeper');
        const meta = await runAudit({ corpus: dir, out, name: 'reader', timeoutMs: 30_000 });
        expect([meta.files, fs.existsSync(path.join(out, 'files/through/linked.docx.json'))]).toEqual([1, true]);

        const empty = await corpus('empty', {});
        fs.mkdirSync(empty, { recursive: true });
        expect(
            (await rejectionOf(runAudit({ corpus: empty, out: path.join(scratch, 'out-empty'), name: 'reader' })))
                .message,
        ).toContain('No .docx files');
    });

    test('a run is named after its importer module, the reader by default', async () => {
        const dir = await corpus('named', { 'a.docx': await buildDocxWithBody(paragraph('named')) });
        const stub = path.join(fs.mkdtempSync(path.join(scratch, 'importer-')), 'foreign.ts');
        await Bun.write(stub, 'export async function docxToPmJson() { return { json: { type: "doc" }, media: [] }; }');
        const script = fileURLToPath(new URL('../../scripts/docx-audit.ts', import.meta.url));
        const names = await Promise.all(
            [[], ['--importer', stub]].map(async (args, index) => {
                const out = path.join(scratch, `out-named-${index}`);
                const audit = Bun.spawn([process.execPath, script, dir, '--out', out, ...args], { stdout: 'ignore' });
                expect(await audit.exited).toBe(0);
                return JSON.parse(fs.readFileSync(path.join(out, 'run.json'), 'utf8')).name;
            }),
        );
        expect(names).toEqual(['from-docx', 'foreign']);
    });
});

describe('round trip', () => {
    const WRITER = fileURLToPath(new URL('../../lib/export/doc/docx/to-docx.ts', import.meta.url));
    const script = fileURLToPath(new URL('../../scripts/docx-audit.ts', import.meta.url));
    const text = (value: string, ...marks: { type: string; attrs?: Record<string, unknown> }[]): JSONContent => ({
        type: 'text',
        text: value,
        ...(marks.length > 0 && { marks }),
    });
    const figure = { type: 'figure', attrs: { mediaName: 'pixel.png', width: 40, alignment: 'center' } };
    // A heading, marks and a link, a list, a table and a picture, which our writer gives a paragraph of its own.
    const DOC: JSONContent = {
        type: 'doc',
        content: [
            { type: 'heading', attrs: { level: 1 }, content: [text('A heading')] },
            {
                type: 'paragraph',
                content: [
                    text('Plain, '),
                    text('bold', { type: 'bold' }),
                    text(' and a link', { type: 'link', attrs: { href: 'https://eigen.is/' } }),
                ],
            },
            {
                type: 'bulletList',
                content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [text('An item')] }] }],
            },
            {
                type: 'table',
                content: [
                    {
                        type: 'tableRow',
                        content: ['One', 'Two'].map((cell) => ({
                            type: 'tableCell',
                            content: [{ type: 'paragraph', content: [text(cell)] }],
                        })),
                    },
                ],
            },
            { type: 'paragraph', content: [text('Before the picture'), figure, text('after it')] },
        ],
    };
    const docx = async () =>
        new Uint8Array(
            writeDocx(
                { json: DOC, bands: {}, page: DEFAULT_PAGE_SETUP, style: DEFAULT_NORMAL_STYLE },
                {
                    title: 'Round trip',
                    media: [
                        {
                            name: 'pixel.png',
                            contentType: 'image/png',
                            data: PIXEL_PNG.slice().buffer,
                            width: 1,
                            height: 1,
                        },
                    ],
                    lost: () => {},
                },
            ),
        );
    const corpus = async (name: string, files: Record<string, Uint8Array | string>) => {
        const dir = path.join(scratch, name);
        for (const [file, bytes] of Object.entries(files)) await Bun.write(path.join(dir, file), bytes);
        return dir;
    };
    // Its own directory: Bun's resolver keeps a listing of a directory it loaded a module from.
    const writer = async (name: string, source: string) => {
        const module = path.join(fs.mkdtempSync(path.join(scratch, 'writer-')), `${name}.ts`);
        await Bun.write(module, source);
        return module;
    };

    test('our writer brings its own doc back; a refused file is skipped', async () => {
        const dir = await corpus('roundtrip', { 'doc.docx': await docx(), 'bad.docx': 'no zip' });
        const out = path.join(scratch, 'out-roundtrip');
        const meta = await runRoundtrip({ corpora: [dir], out, timeoutMs: 30_000 });
        expect(meta.outcomes).toEqual({ ok: 1, skipped: 1, crash: 0, timeout: 0, memory: 0 });
        expect([meta.pass, meta.unlisted, meta.listed]).toEqual([
            true,
            { differences: 0, files: 0 },
            { differences: 0, files: 0 },
        ]);
    });

    // Readers collapse the space above a paragraph with the one above it leaves below, so the figure's paragraph keeps
    // none of a space the paragraph above already gives.
    test("a figure's paragraph comes back without a space above that the paragraph above gives", async () => {
        const body = `<w:p><w:pPr><w:spacing w:after="120"/></w:pPr><w:r><w:t>Above</w:t></w:r></w:p>
<w:p><w:pPr><w:spacing w:before="120"/></w:pPr>${GOLDEN_DOCX_IMAGE_RUN}<w:r><w:t>Note</w:t></w:r></w:p>`;
        const file = new Uint8Array(await buildDocxWithBody(body, { media: { 'word/media/pixel.png': PIXEL_PNG } }));
        const dir = await corpus('collapsed', { 'doc.docx': file });
        const meta = await runRoundtrip({
            corpora: [dir],
            out: path.join(scratch, 'out-collapsed'),
            timeoutMs: 30_000,
        });
        expect([meta.outcomes.ok, meta.unlisted]).toEqual([1, { differences: 0, files: 0 }]);
    });

    test('a writer that changes a run, moves a heading a level and drops a picture fails the gate, each by kind', async () => {
        const dir = await corpus('mutated', { 'doc.docx': await docx() });
        const planted = await writer(
            'planted',
            `import { writeDocx as write } from ${JSON.stringify(WRITER)};
            export function writeDocx(doc, options) {
                const copy = structuredClone(doc.json);
                const [heading, paragraph] = copy.content;
                heading.attrs.level = 2;
                paragraph.content[0].text = 'Changed, ';
                for (const block of copy.content)
                    block.content = block.content?.filter((node) => node.type !== 'figure');
                return write({ ...doc, json: copy }, options);
            }`,
        );
        const out = path.join(scratch, 'out-mutated');
        const run = Bun.spawnSync([process.execPath, script, 'roundtrip', dir, '--out', out, '--writer', planted]);
        expect(run.exitCode).toBe(1);
        expect(run.stdout.toString()).toContain('\nRound trip FAIL: 1 files, 1 imported and written back, 0 skipped');
        const summary = fs.readFileSync(path.join(out, 'summary.md'), 'utf8');
        for (const row of [
            '| heading level | **unlisted** | 1 | 1 |',
            '| text | **unlisted** | 1 | 1 |',
            '| blocks | **unlisted** | 1 | 1 |',
        ])
            expect(summary).toContain(row);
        expect(summary).toContain('| mutated/doc.docx | text | **unlisted** | 1 | body.1.0: "Plain, " → "Changed, " |');
    });

    test('a writer that throws is a crash, at its stage', async () => {
        const dir = await corpus('throws', { 'doc.docx': await docx() });
        const planted = await writer('throws', 'export function writeDocx() { throw new Error("writer broke"); }');
        const out = path.join(scratch, 'out-throws');
        const meta = await runRoundtrip({ corpora: [dir], out, writer: planted, timeoutMs: 30_000 });
        expect([meta.pass, meta.outcomes.crash]).toEqual([false, 1]);
        const result = JSON.parse(fs.readFileSync(path.join(out, 'files/throws/doc.docx.json'), 'utf8'));
        expect([result.outcome, result.stage, result.error.split('\n')[0]]).toEqual([
            'crash',
            'export',
            'Error: writer broke',
        ]);
    });

    test('a chart compares as one spec, its series ids by place; one that comes back as anything else is unlisted', () => {
        const imported = (...content: JSONContent[]) => ({
            json: { type: 'doc', content: [{ type: 'paragraph', content }] },
            bands: {},
            page: DEFAULT_PAGE_SETUP,
            style: DEFAULT_NORMAL_STYLE,
            media: [],
            warnings: [],
        });
        const parts = sampleChartParts('column');
        const chart = { type: 'chart', attrs: { ...parts, width: 200, height: 100 } };
        // As a reader names them by c:idx.
        const ids = Object.entries(parts).map(([key, part]) => [key, part.replaceAll('"s-', '"x-')]);
        const renamed = { ...chart, attrs: { ...chart.attrs, ...Object.fromEntries(ids) } };
        expect(renamed.attrs.specData).toContain('"x-1"');
        const groups = (back: JSONContent) =>
            classifyDocx({
                a: imported(chart),
                b: imported(back),
                pictures: { a: new Map(), b: new Map() },
                prepared: new Map(),
            }).map(({ kind, listed }) => [kind, listed]);
        expect(groups(renamed)).toEqual([]);
        expect(groups({ type: 'figure', attrs: { mediaName: 'chart.svg' } })).toEqual([['node', false]]);
        expect(groups(text('Chart'))).toEqual([['node', false]]);
    });

    // The writer writes no space at a split, so the pieces draw as one paragraph; a node that draws a space there reads
    // that 0 back.
    test('a paragraph, a heading and a cell paragraph a picture splits are listed, the space at the split included', async () => {
        const image =
            '<w:r><w:drawing><wp:inline><wp:extent cx="381000" cy="381000"/><wp:docPr id="1" name="Picture 1"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="rId4"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
        const split = (pPr: string) =>
            `<w:p><w:pPr>${pPr}</w:pPr><w:r><w:t>Before</w:t></w:r>${image}<w:r><w:t>after</w:t></w:r></w:p>`;
        const a = docxToPmJson(
            Buffer.from(
                await buildDocxWithBody(
                    split('') +
                        split('<w:pStyle w:val="Heading1"/>') +
                        `<w:tbl><w:tr><w:tc>${split('')}</w:tc></w:tr></w:tbl>`,
                    {
                        styles: '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:after="200"/></w:pPr></w:style>',
                        media: { 'word/media/pixel.png': PIXEL_PNG },
                    },
                ),
            ),
        );
        const media = a.media.map(({ name, data }) => ({
            name,
            contentType: 'image/png',
            data: data.slice().buffer,
            width: 1,
            height: 1,
        }));
        const b = docxToPmJson(Buffer.from(writeDocx(a, { title: 'Split', media, lost: () => {} })));
        const picture = { contentType: 'image/png', width: 1, height: 1 };
        const pictures = (images: { name: string }[]) => new Map(images.map(({ name }) => [name, picture]));
        const groups = classifyDocx({
            a,
            b,
            pictures: { a: pictures(a.media), b: pictures(b.media) },
            prepared: pictures(a.media),
        });
        expect(groups.filter(({ listed }) => !listed).map(({ kind }) => kind)).toEqual([]);
        expect(groups.find(({ kind }) => kind === 'figures and display equations split their textblock')?.count).toBe(
            3,
        );
    });

    // The body anchors a figure in front of or behind the text at its paragraph's start, where the reader reads it back
    // at its offsets. A table cell draws it in line, so there it splits its paragraph as a block figure does.
    test('a figure in front of the text keeps its paragraph whole in the body and splits it in a cell', async () => {
        const anchor =
            '<w:r><w:drawing><wp:anchor behindDoc="0"><wp:positionH relativeFrom="column"><wp:posOffset>952500</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>190500</wp:posOffset></wp:positionV><wp:extent cx="381000" cy="381000"/><wp:wrapNone/><wp:docPr id="1" name="Picture 1"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="rId4"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';
        const over = `<w:p><w:r><w:t>Before</w:t></w:r>${anchor}<w:r><w:t>after</w:t></w:r></w:p>`;
        const a = docxToPmJson(
            Buffer.from(
                await buildDocxWithBody(`${over}<w:tbl><w:tr><w:tc>${over}</w:tc></w:tr></w:tbl>`, {
                    media: { 'word/media/pixel.png': PIXEL_PNG },
                }),
            ),
        );
        expect(a.json.content?.[0].content?.map((node) => [node.type, node.attrs?.['layout']])).toEqual([
            ['figure', 'front'],
            ['text', undefined],
        ]);
        const media = a.media.map(({ name, data }) => ({
            name,
            contentType: 'image/png',
            data: data.slice().buffer,
            width: 1,
            height: 1,
        }));
        const b = docxToPmJson(Buffer.from(writeDocx(a, { title: 'Anchors', media, lost: () => {} })));
        const picture = { contentType: 'image/png', width: 1, height: 1 };
        const pictures = (images: { name: string }[]) => new Map(images.map(({ name }) => [name, picture]));
        const groups = classifyDocx({
            a,
            b,
            pictures: { a: pictures(a.media), b: pictures(b.media) },
            prepared: pictures(a.media),
        });
        expect(groups.filter(({ listed }) => !listed).map(({ kind }) => kind)).toEqual([]);
        expect(groups.find(({ kind }) => kind === 'figures and display equations split their textblock')?.count).toBe(
            1,
        );
    });
});
