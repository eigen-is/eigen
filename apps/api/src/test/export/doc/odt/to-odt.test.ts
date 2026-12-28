import { describe, expect, test } from 'bun:test';
import type { JSONContent } from '@tiptap/core';
import { FLAT_CHART_LOOK, newChartSpecParts } from '@workspace/lib/charts';
import type { NormalStyle, PageSetup } from '@workspace/lib/docs/eigendoc';
import { DEFAULT_NORMAL_STYLE, DEFAULT_PAGE_SETUP } from '@workspace/lib/docs/eigendoc';
import type { XmlElement } from '../../../../lib/core/xml';
import { parseXml, xmlElements } from '../../../../lib/core/xml';
import { openZip } from '../../../../lib/core/zip';
import type { EigendocBands } from '../../../../lib/document/doc';
import { docSchema } from '../../../../lib/document/doc-schema';
import type { TransformWarning } from '../../../../lib/document/transform/protocol';
import { lossCounter, toTransferableText } from '../../../../lib/document/transform/protocol';
import { writeOdt } from '../../../../lib/export/doc/odt/to-odt';
import type { PackageMedia } from '../../../../lib/export/export-image';
import type { OdfName } from '../../../../lib/odf/odf';
import { odfAttr, odfName } from '../../../../lib/odf/odf';
import { buildAllFeaturesDocJson, buildAllFeaturesDocMedia } from '../../../fixtures/golden-documents';
import { fileSample } from '../../../fixtures/odf-charts';
import { present } from '../../../wait-test-helpers';

type Written = {
    content: XmlElement;
    styles: XmlElement;
    settings: XmlElement;
    files: string[];
    objects: XmlElement[];
    fonts: string[];
    warnings: TransformWarning[];
};

function write(
    content: JSONContent[],
    {
        media = [],
        normal = DEFAULT_NORMAL_STYLE,
        page = {},
        bands = {},
    }: { media?: PackageMedia[]; normal?: NormalStyle; page?: Partial<PageSetup>; bands?: EigendocBands } = {},
): Written {
    const { lost, warnings } = lossCounter();
    const file = writeOdt(
        { json: { type: 'doc', content }, bands, page: { ...DEFAULT_PAGE_SETUP, ...page }, style: normal },
        { title: 'Notes.eigendoc', media, publicOrigin: 'https://eigen.test', lost },
    );
    const zip = openZip(Buffer.from(file));
    const part = (name: string) => present(parseXml(present(zip.read(name), name).toString()), name);
    return {
        content: part('content.xml'),
        styles: part('styles.xml'),
        settings: part('settings.xml'),
        files: zip.names().filter((name) => name.startsWith('Pictures/')),
        objects: zip.names().flatMap((name) => (name.endsWith('/content.xml') ? [part(name)] : [])),
        fonts: zip.names().filter((name) => name.startsWith('Fonts/')),
        warnings: warnings(),
    };
}

// Every element of the name under the root, in document order.
function all(root: XmlElement, name: OdfName): XmlElement[] {
    return xmlElements(root).flatMap((element) => [
        ...(odfName(element) === name ? [element] : []),
        ...all(element, name),
    ]);
}

const everyElement = (root: XmlElement): XmlElement[] => [root, ...xmlElements(root).flatMap(everyElement)];

// What the named style, automatic or common, or else its parent states in one of its properties elements.
function stated(written: Written, name: string | undefined, attribute: OdfName): string | undefined {
    const styles = [...all(written.content, 'style:style'), ...all(written.styles, 'style:style')];
    const style = present(
        styles.find((element) => odfAttr(element, 'style:name') === name),
        `style ${name}`,
    );
    const parent = odfAttr(style, 'style:parent-style-name');
    const own = xmlElements(style)
        .map((properties) => odfAttr(properties, attribute))
        .find((value) => value !== undefined);
    return own ?? (parent === undefined ? undefined : stated(written, parent, attribute));
}

const text = (value: string): JSONContent => ({ type: 'text', text: value });
const doc = (...content: JSONContent[]): JSONContent => ({ type: 'doc', content });
const p = (value: string): JSONContent => ({ type: 'paragraph', content: [text(value)] });
const cell = (value: string, attrs = {}): JSONContent => ({ type: 'tableCell', attrs, content: [p(value)] });
const table = (...rows: JSONContent[][]): JSONContent => ({
    type: 'table',
    content: rows.map((content) => ({ type: 'tableRow', content })),
});
const figure = (attrs: JSONContent['attrs']): JSONContent => ({
    type: 'paragraph',
    content: [{ type: 'figure', attrs }],
});
const picture = (name: string, width = 400, height = 200): PackageMedia => ({
    name,
    contentType: 'image/png',
    data: toTransferableText(name),
    width,
    height,
});

describe('styles', () => {
    test("the text takes the doc's Normal, its font and size and spacing", () => {
        const normal = { ...DEFAULT_NORMAL_STYLE, font: 'Source Serif 4', size: 12, color: '#112233', spaceAfter: 10 };
        const written = write([p('a')], { normal });
        const [paragraph] = all(written.content, 'text:p');
        expect(paragraph && odfAttr(paragraph, 'text:style-name')).toBe('Standard');
        const own = (name: OdfName) => stated(written, 'Standard', name);
        expect(own('style:font-name')).toBe('Source Serif 4');
        expect(own('fo:font-size')).toBe('12pt');
        expect(own('fo:color')).toBe('#112233');
        expect(own('fo:margin-bottom')).toBe('10pt');
        const [face] = all(written.styles, 'style:font-face');
        expect(face && odfAttr(face, 'svg:font-family')).toBe("'Source Serif 4'");
    });

    test.each<[string, OdfName, string]>([
        ['Title', 'fo:font-size', '26pt'],
        ['Title', 'fo:margin-bottom', '3pt'],
        ['Subtitle', 'fo:font-size', '15pt'],
        ['Heading_20_1', 'fo:font-size', '21pt'],
        ['Heading_20_1', 'fo:margin-top', '31.5pt'],
        ['Heading_20_6', 'fo:color', '#666666'],
        ['Quotations', 'fo:border-left', '2.25pt solid #D1D5DB'],
        ['Quotations', 'fo:font-style', 'italic'],
        ['Task_20_Done', 'style:text-line-through-style', 'solid'],
        ['Caption', 'fo:font-size', '9pt'],
        ['Code_20_Block', 'fo:background-color', '#1E1E2E'],
        ['Source_20_Text', 'style:font-name', 'JetBrains Mono'],
        ['Source_20_Text', 'fo:color', '#DC2626'],
        ['Internet_20_link', 'style:text-underline-style', 'solid'],
    ])('%s states %s as the editor draws it', (name, attribute, value) => {
        expect(stated(write([p('a')]), name, attribute)).toBe(value);
    });

    test('blocks of one look share one automatic style', () => {
        const bold = (value: string) => ({ ...text(value), marks: [{ type: 'bold' }] });
        const written = write([
            { type: 'paragraph', content: [bold('a'), text('b'), bold('c')] },
            table([cell('a'), cell('b')], [cell('c'), cell('d')]),
        ]);
        const families = all(written.content, 'style:style').map((style) => odfAttr(style, 'style:family'));
        expect(families.toSorted()).toEqual(['table', 'table-cell', 'text']);
    });
});

describe('formats', () => {
    const styled = (attrs: JSONContent['attrs']) => (value: JSONContent) => ({ ...value, attrs });
    const styleOf = (written: Written, name: 'text:p' | 'text:h' | 'text:span') => {
        const [element] = all(written.content, name);
        return odfAttr(present(element, name), 'text:style-name');
    };

    // LibreOffice takes one of the three that a style leaves out for none, and so it does with the two spaces.
    test('an indent states all three sides, and a space both', () => {
        const written = write([styled({ indentRight: 20, spaceBefore: 6 })(p('a'))]);
        const own = (name: OdfName) => stated(written, styleOf(written, 'text:p'), name);
        expect([own('fo:margin-left'), own('fo:margin-right'), own('fo:text-indent')]).toEqual(['0pt', '20pt', '0pt']);
        expect([own('fo:margin-top'), own('fo:margin-bottom')]).toEqual([
            '6pt',
            stated(written, 'Standard', 'fo:margin-bottom') ?? '',
        ]);
    });

    test('an indent in a list counts from the text of its item', () => {
        const item = { type: 'listItem', content: [p('a'), styled({ indentLeft: 10 })(p('b'))] };
        const written = write([{ type: 'bulletList', content: [item] }]);
        const styles = all(written.content, 'text:p').map((element) => odfAttr(element, 'text:style-name'));
        expect(stated(written, styles[0], 'fo:margin-left')).toBeUndefined();
        expect(stated(written, styles[1], 'fo:margin-left')).toBe('26.5pt');
    });

    test('code is in the style LibreOffice has for it, and in a heading in a size of its own', () => {
        const code = { ...text('a'), marks: [{ type: 'code' }] };
        expect(styleOf(write([{ type: 'paragraph', content: [code] }]), 'text:span')).toBe('Source_20_Text');
        const written = write([{ type: 'heading', attrs: { level: 1 }, content: [code] }]);
        const name = styleOf(written, 'text:span');
        const style = all(written.content, 'style:style').find((element) => odfAttr(element, 'style:name') === name);
        expect(style && odfAttr(style, 'style:parent-style-name')).toBe('Source_20_Text');
        const size = (of: string | undefined) => Number.parseFloat(stated(written, of, 'fo:font-size') ?? '');
        expect(size(name)).toBeGreaterThan(size('Source_20_Text'));
    });

    test('each font it names has a face', () => {
        const marks = [{ type: 'textStyle', attrs: { fontFamily: 'Excalifont' } }];
        const { content, styles } = write([{ type: 'paragraph', content: [{ ...text('a'), marks }] }]);
        for (const part of [content, styles])
            expect(all(part, 'style:font-face').map((face) => odfAttr(face, 'style:name'))).toContain('Excalifont');
    });

    test('a value of a mark a peer wrote that Eigen has none of is left out', () => {
        const marks = [
            { type: 'textStyle', attrs: { color: 'red"/>', fontFamily: '<x>', fontSize: 'big', caps: 'odd' } },
        ];
        const written = write([{ type: 'paragraph', content: [{ ...text('a'), marks }] }]);
        expect(all(written.content, 'text:span')).toEqual([]);
    });
});

test('every style the file names is in it but the Frame of a rounded box', () => {
    const doc = docSchema().nodeFromJSON(buildAllFeaturesDocJson()).toJSON();
    const { content, styles } = write(doc.content, { media: buildAllFeaturesDocMedia() });
    const elements = [content, styles].flatMap(everyElement);
    const defined = new Set(elements.map((element) => odfAttr(element, 'style:name')));
    const named = elements.flatMap((element) =>
        Object.entries(element.attributes)
            .filter(([name]) => name.endsWith('style-name'))
            .map(([, value]) => value),
    );
    expect(named).toContain('Graphics');
    // LibreOffice knows its own Frame.
    expect(new Set(named.filter((name) => !defined.has(name)))).toEqual(new Set(['Frame']));
});

describe('the fonts the file carries', () => {
    const marked = (value: string, ...marks: JSONContent[]): JSONContent => ({
        type: 'text',
        text: value,
        marks: marks.flatMap(({ type, attrs }) => (type ? [{ type, attrs }] : [])),
    });
    const quote = (...content: JSONContent[]): JSONContent => ({ type: 'blockquote', content });
    const paragraph = (...content: JSONContent[]): JSONContent => ({ type: 'paragraph', content });

    test.each<[string, JSONContent, string[]]>([
        ['plain text', paragraph(text('a')), []],
        ['bold', paragraph(marked('a', { type: 'bold' })), ['Inter-Bold']],
        ['a quote draws italic', quote(paragraph(text('a'))), ['Inter-Italic']],
        ['bold in a quote', quote(paragraph(marked('a', { type: 'bold' }))), ['Inter-BoldItalic']],
        ['code in a line', paragraph(marked('a', { type: 'code' })), ['JetBrainsMono-Regular']],
        [
            'a font of its own, without a bold file',
            paragraph(marked('a', { type: 'bold' }, { type: 'textStyle', attrs: { fontFamily: 'Excalifont' } })),
            ['Excalifont-Regular'],
        ],
        ['a mark on no text', paragraph(marked('', { type: 'bold' })), []],
        [
            'a level of a table of contents, though it lists nothing',
            { type: 'tableOfContents', attrs: { level2: { font: 'JetBrains Mono', bold: true } } },
            ['JetBrainsMono-Bold'],
        ],
    ])('%s', (_, block, faces) => {
        const written = write([block]);
        const expected = ['Inter-Regular', ...faces].map((face) => `Fonts/${face}.ttf`).toSorted();
        expect(written.fonts.toSorted()).toEqual(expected);
        for (const part of [written.content, written.styles]) {
            const named = all(part, 'svg:font-face-uri').map((uri) => odfAttr(uri, 'xlink:href') ?? '');
            expect(named.toSorted()).toEqual(expected);
        }
    });
});

// Word and Google Docs hang a quote's bar and the space beside it, 13.25 pt, left of the paragraph's margin, and
// LibreOffice does with its InvertBorderSpacing.
describe('the margin of a quote is where its text starts', () => {
    const item = (...content: JSONContent[]) => ({ type: 'listItem', content });
    const quote = (...content: JSONContent[]) => ({ type: 'blockquote', content });
    const marginOf = (written: Written, words: string) => {
        const paragraph = all(written.content, 'text:p').find((element) => textOf(element) === words);
        return stated(written, paragraph && odfAttr(paragraph, 'text:style-name'), 'fo:margin-left');
    };

    test('in the body, and in another quote', () => {
        const written = write([quote(p('a'), quote(p('b'), p('c')))]);
        expect(['a', 'b'].map((words) => marginOf(written, words))).toEqual(['13.25pt', '26.5pt']);
    });

    test('in a list, and around one', () => {
        const inList = write([{ type: 'bulletList', content: [item(p('a'), quote(p('b')))] }]);
        const around = write([quote({ type: 'bulletList', content: [item(p('a'))] })]);
        const [level] = all(around.content, 'style:list-level-label-alignment');
        expect(level && odfAttr(level, 'fo:margin-left')).toBe('29.75pt');
        expect(marginOf(inList, 'b')).toBe('29.75pt');
    });
});

describe('the space below a list or a quote is below its last paragraph', () => {
    const list = (type: string, ...items: string[]) => ({
        type,
        content: items.map((item) => ({ type: 'listItem', content: [p(item)] })),
    });
    const spaces = (content: JSONContent[]) => {
        const written = write(content);
        return all(written.content, 'text:p').map((element) =>
            stated(written, odfAttr(element, 'text:style-name'), 'fo:margin-bottom'),
        );
    };

    test.each<[string, JSONContent[], string[]]>([
        ['a list', [list('bulletList', 'a', 'b'), p('c')], ['2.75pt', '11pt', '11pt']],
        ['a numbered list', [list('orderedList', 'a', 'b'), p('c')], ['2.75pt', '11pt', '11pt']],
        [
            'a numbered list before another',
            [list('orderedList', 'a', 'b'), list('orderedList', 'c')],
            ['2.75pt', '2.75pt', '11pt'],
        ],
        ['a quote', [{ type: 'blockquote', content: [p('a'), p('b')] }, p('c')], ['0pt', '11pt', '11pt']],
    ])('%s', (_name, content, expected) => {
        expect(spaces(content)).toEqual(expected);
    });
});

test('a space after a break is an element, as a program may drop a plain one', () => {
    const content = [text('a'), { type: 'hardBreak' }, text(' b')];
    const written = write([{ type: 'paragraph', content }]);
    const [paragraph] = all(written.content, 'text:p');
    expect(xmlElements(present(paragraph, 'paragraph')).map(odfName)).toEqual(['text:line-break', 'text:s']);
});

// LibreOffice reads a setting the file leaves out as its first versions behaved, so each one missing moves text.
test('LibreOffice is told of the spacings, borders, tabs and fonts that are not its own, and the rest as in a new document', () => {
    const items = all(write([p('a')]).settings, 'config:config-item');
    expect(Object.fromEntries(items.map((item) => [odfAttr(item, 'config:name'), textOf(item)]))).toEqual({
        AddParaTableSpacing: 'false',
        InvertBorderSpacing: 'true',
        AddExternalLeading: 'true',
        AddParaLineSpacingToTableCells: 'true',
        AddParaSpacingToTableCells: 'true',
        AutoFirstLineIndentDisregardLineSpace: 'true',
        ClipAsCharacterAnchoredWriterFlyFrames: 'false',
        CollapseEmptyCellPara: 'true',
        DoNotJustifyLinesWithManualBreak: 'false',
        DoNotResetParaAttrsForNumFont: 'false',
        DropCapPunctuation: 'true',
        EmbedOnlyUsedFonts: 'true',
        EmptyDbFieldHidesPara: 'true',
        FootnoteInColumnToPageEnd: 'true',
        HyphenateURLs: 'false',
        IgnoreFirstLineIndentInNumbering: 'false',
        IgnoreHiddenCharsForLineCalculation: 'true',
        MathBaselineAlignment: 'true',
        PrinterIndependentLayout: 'high-resolution',
        PropLineSpacingShrinksFirstLine: 'true',
        SmallCapsPercentage66: 'false',
        SubtractFlysAnchoredAtFlys: 'false',
        TabOverflow: 'true',
        TabsRelativeToIndent: 'false',
        UnxForceZeroExtLeading: 'false',
        UseFormerLineSpacing: 'false',
        UseFormerObjectPositioning: 'false',
        UseFormerTextWrapping: 'false',
        UseOldNumbering: 'false',
    });
});

test('a task opens with the checkbox a click changes, and no block after it does', () => {
    const item = (checked: boolean) => ({ type: 'taskItem', attrs: { checked }, content: [p('a'), p('b')] });
    const { content } = write([{ type: 'taskList', content: [item(true), item(false)] }]);
    expect(all(content, 'text:p').map(textOf)).toEqual(['☒a', 'b', '☐a', 'b']);
    const boxes = all(content, 'loext:content-control');
    expect(boxes.map((box) => odfAttr(box, 'loext:checkbox'))).toEqual(['true', 'true']);
    expect(boxes.map((box) => odfAttr(box, 'loext:checked'))).toEqual(['true', 'false']);
    expect(boxes.map((box) => odfAttr(box, 'loext:checked-state'))).toEqual(['☒', '☒']);
    expect(boxes.map((box) => odfAttr(box, 'loext:unchecked-state'))).toEqual(['☐', '☐']);
});

describe('notes', () => {
    const note = (...content: JSONContent[]): JSONContent => ({ type: 'footnote', attrs: { id: 'a' }, content });

    test('each holds its number and its paragraphs, in the style of a note', () => {
        const written = write([
            { type: 'heading', attrs: { level: 1 }, content: [text('a'), note(p('one'))] },
            { type: 'paragraph', content: [text('b'), note(p('two'), p('more')), text(' c')] },
        ]);
        const notes = all(written.content, 'text:note');
        expect(notes.map((element) => odfAttr(element, 'text:note-class'))).toEqual(['footnote', 'footnote']);
        expect(notes.map(textOf)).toEqual(['1one', '2twomore']);
        const paragraphs = notes.flatMap((element) => all(element, 'text:p'));
        expect(paragraphs.map((element) => odfAttr(element, 'text:style-name'))).toEqual(Array(3).fill('Footnote'));
        expect(stated(written, 'Footnote', 'fo:font-size')).toBe('10pt');
        expect(stated(written, 'Footnote_20_anchor', 'style:text-position')).toBe('super 58%');
        expect(written.warnings).toEqual([]);
    });

    test('a forged one in a note is text there, and none in a box is a note', () => {
        const nested = note({ type: 'paragraph', content: [text('b'), note(p('c'))] });
        const { content } = write([{ type: 'paragraph', content: [text('a'), nested] }]);
        expect(all(content, 'text:note').map(textOf)).toEqual(['1b c']);
        const box = {
            type: 'textBox',
            attrs: { width: 100 },
            content: [{ type: 'paragraph', content: [note(p('d'))] }],
        };
        const boxed = write([{ type: 'paragraph', content: [box] }]).content;
        expect([all(boxed, 'text:note'), all(boxed, 'office:text').map(textOf)]).toEqual([[], ['d']]);
    });
});

describe('an equation', () => {
    const equation = (display = false) => ({ type: 'equation', attrs: { mathml: '<math><mi>x</mi></math>', display } });
    const lines = ({ content }: Written) =>
        all(content, 'text:p').map((line) => [textOf(line), all(line, 'draw:object').length]);

    test('a displayed one takes a line of its own between the text around it', () => {
        const written = write([{ type: 'paragraph', content: [text('a'), equation(true), text('b'), equation()] }]);
        expect(lines(written)).toEqual([
            ['a', 0],
            ['', 1],
            ['b', 1],
        ]);
        const middle = all(written.content, 'text:p')[1];
        expect(stated(written, middle && odfAttr(middle, 'text:style-name'), 'fo:text-align')).toBe('center');
        expect(written.warnings).toEqual([]);
    });

    test('its object holds the MathML of the page, in one row, and the same equation in StarMath', () => {
        const mathml = `<math xmlns="http://www.w3.org/1998/Math/MathML"><mover accent="true"><mi>x</mi><mo>→</mo></mover><mo>&lt;</mo><mtext>"&amp;$'</mtext></math>`;
        const { objects } = write([
            { type: 'paragraph', content: [{ type: 'equation', attrs: { mathml, display: true } }] },
        ]);
        const row =
            '<mrow><mover accent="true"><mi>x</mi><mo>→</mo></mover><mo>&lt;</mo><mtext>&quot;&amp;$&#39;</mtext></mrow>';
        const annotation = '<annotation encoding="StarMath 5.0">vec x &lt; "”&amp;$\'"</annotation>';
        const xml = `<math xmlns="http://www.w3.org/1998/Math/MathML" display="block"><semantics>${row}${annotation}</semantics></math>`;
        expect(objects).toEqual([present(parseXml(xml), 'the equation')]);
    });

    test('a matrix too large once StarMath fills its rows is its MathML alone, beside the rest of the document', () => {
        const cells = (count: number) => `<mtr>${'<mtd></mtd>'.repeat(count)}</mtr>`;
        const mathml = `<math xmlns="http://www.w3.org/1998/Math/MathML"><mtable>${cells(1300)}${cells(1).repeat(299)}</mtable></math>`;
        const written = write([{ type: 'paragraph', content: [text('a'), { type: 'equation', attrs: { mathml } }] }]);
        expect(lines(written)).toEqual([['a', 1]]);
        expect(written.objects).toEqual([present(parseXml(mathml), 'the equation')]);
        expect(written.warnings).toEqual([]);
    });

    test('each object has a folder of its own, whatever it shows', () => {
        const chart = { type: 'chart', attrs: { ...newChartSpecParts(fileSample('line')), ...FLAT_CHART_LOOK } };
        const { content } = write([{ type: 'paragraph', content: [equation(), chart, equation()] }]);
        const links = all(content, 'draw:object').map((object) => odfAttr(object, 'xlink:href'));
        expect(links).toEqual(['./Object 1', './Object 2', './Object 3']);
    });

    test('past what a file holds one is its text, counted, so that Eigen opens the file again', () => {
        const content = Array.from({ length: 1700 }, () => equation());
        const written = write([{ type: 'paragraph', content }]);
        expect(lines(written)).toEqual([['x'.repeat(33), 1667]]);
        expect(written.warnings).toEqual([{ code: 'blocks-flattened', count: 33 }]);
    });
});

describe('a table of contents', () => {
    const h = (level: number, value: string) => ({ type: 'heading', attrs: { level }, content: [text(value)] });
    const toc = (attrs = {}) => ({ type: 'tableOfContents', attrs });

    test("each entry links to its heading's bookmark and refers to its page", () => {
        const { content, warnings } = write([toc({ levels: 2 }), h(1, 'One'), h(3, 'Three'), h(2, 'Two')]);
        const [body] = all(content, 'text:index-body');
        const entries = all(present(body, 'body'), 'text:p');
        expect(entries.map(textOf)).toEqual(['One', 'Two']);
        const targets = entries
            .flatMap((entry) => all(entry, 'text:a'))
            .map((link) => odfAttr(link, 'xlink:href')?.slice(1));
        const bookmarks = new Map(
            all(content, 'text:h').map((heading) => [
                all(heading, 'text:bookmark-start').map((mark) => odfAttr(mark, 'text:name'))[0],
                textOf(heading),
            ]),
        );
        expect(targets.map((name) => bookmarks.get(name))).toEqual(['One', 'Two']);
        const pages = all(content, 'text:bookmark-ref');
        expect(pages.map((page) => odfAttr(page, 'text:ref-name'))).toEqual(targets);
        expect(warnings).toEqual([]);
    });

    test('the style of a level holds the look of the first one, and its entries a tab at the end of the column', () => {
        const written = write([toc({ level1: { size: 14, bold: true } }), toc(), h(1, 'One')]);
        expect(stated(written, 'Contents_20_1', 'fo:font-size')).toBe('14pt');
        expect(stated(written, 'Contents_20_1', 'fo:font-weight')).toBe('bold');
        expect(stated(written, 'Contents_20_2', 'fo:margin-left')).toBe('16.5pt');
        const [tab, second] = all(written.content, 'style:tab-stop');
        expect([tab && odfAttr(tab, 'style:type'), second]).toEqual(['right', undefined]);
        const templates = all(written.content, 'text:table-of-content-entry-template').slice(0, 3);
        const names = templates.map((template) => odfAttr(template, 'text:style-name'));
        expect(names).toEqual(['Contents_20_1', 'Contents_20_2', 'Contents_20_3']);
    });

    test('a doc without pages shows no page numbers, but a program that makes the entries again does', () => {
        const { content } = write([toc(), h(1, 'One')], { page: { pageless: true } });
        expect(all(content, 'text:bookmark-ref')).toEqual([]);
        expect(all(content, 'text:index-entry-page-number')).toHaveLength(3);
    });

    test('the file carries the face its entries draw in', () => {
        expect(write([toc({ level1: { bold: true } }), h(1, 'One')]).fonts).toContain('Fonts/Inter-Bold.ttf');
    });

    test('a doc without one bookmarks no heading', () => {
        expect(all(write([h(1, 'One')]).content, 'text:bookmark-start')).toEqual([]);
    });

    test('its last entry keeps the space of what holds it', () => {
        const quote = { type: 'blockquote', content: [toc()] };
        const written = write([quote, h(1, 'One'), h(1, 'Two')]);
        const entries = all(present(all(written.content, 'text:index-body')[0], 'body'), 'text:p');
        const spaces = entries.map((entry) => stated(written, odfAttr(entry, 'text:style-name'), 'fo:margin-bottom'));
        expect(spaces).toEqual(['3.3pt', '11pt']);
    });

    test('a list closes around one', () => {
        const items = [{ type: 'listItem', content: [p('a'), toc(), p('b')] }];
        const { content } = write([{ type: 'bulletList', content: items }, h(1, 'One')]);
        expect(all(content, 'text:list').flatMap((list) => all(list, 'text:table-of-content'))).toEqual([]);
        expect(textOf(present(all(content, 'office:text')[0], 'body'))).toBe('aOnebOne');
    });
});

// AbiWord indents an item only by the list its paragraph's style names.
test('the paragraphs of an item name their list in their style, and one after the list does not', () => {
    const quote = { type: 'blockquote', content: [p('c')] };
    const inner = { type: 'orderedList', content: [{ type: 'listItem', content: [p('b'), quote] }] };
    const items = [{ type: 'listItem', content: [p('a'), inner, table([cell('d')])] }];
    const { content } = write([{ type: 'bulletList', content: items }, p('e')]);
    const lists = new Map(
        all(content, 'style:style').map((style) => [
            odfAttr(style, 'style:name'),
            odfAttr(style, 'style:list-style-name'),
        ]),
    );
    const [outer, nested] = all(content, 'text:list').map((list) => odfAttr(list, 'text:style-name'));
    expect(nested).not.toBe(outer);
    expect(
        all(content, 'text:p').map((element) => [textOf(element), lists.get(odfAttr(element, 'text:style-name'))]),
    ).toEqual([
        ['a', outer],
        ['b', nested],
        ['c', nested],
        ['d', undefined],
        ['e', undefined],
    ]);
});

test('a list closes around a table, which stands where the text of its item does', () => {
    const items = [{ type: 'listItem', content: [p('a'), table([cell('b')]), p('c')] }];
    const written = write([{ type: 'bulletList', content: items }]);
    const [body] = all(written.content, 'office:text');
    expect(xmlElements(present(body, 'body')).map(odfName)).toEqual(['text:list', 'table:table', 'text:list']);
    const [level] = all(written.content, 'style:list-level-label-alignment');
    const [placed] = all(written.content, 'table:table');
    const margin = level && odfAttr(level, 'fo:margin-left');
    expect(margin).toBe('16.5pt');
    expect(stated(written, placed && odfAttr(placed, 'table:style-name'), 'fo:margin-left')).toBe(margin);
});

describe('the page', () => {
    const SETUP = {
        width: 297,
        height: 210,
        margin: { top: 30, right: 20, bottom: 25, left: 15 },
        headerDistance: 12.7,
        footerDistance: 10,
    };
    const mm = (value: string | undefined) => (Number.parseFloat(value ?? '') * 25.4) / 72;
    const layoutOf = ({ styles }: Written) => {
        const [layout] = all(styles, 'style:page-layout-properties');
        const edges = (['style:header-style', 'style:footer-style'] as const).map((name) => all(styles, name)[0]);
        return { layout: present(layout, 'layout'), edges: edges.map((edge) => edge && xmlElements(edge)[0]) };
    };

    test('is the paper and the margins of the doc', () => {
        const { layout, edges } = layoutOf(write([p('a')], { page: SETUP }));
        const lengths = (['fo:page-width', 'fo:page-height', 'fo:margin-top', 'fo:margin-right'] as const).map((name) =>
            mm(odfAttr(layout, name)),
        );
        for (const [index, value] of [297, 210, 30, 20].entries()) expect(lengths[index]).toBeCloseTo(value, 2);
        expect(odfAttr(layout, 'style:print-orientation')).toBe('landscape');
        expect(edges.filter(Boolean)).toEqual([]);
    });

    test('with a header starts at it, and the header keeps the rest of the margin free', () => {
        const { layout, edges } = layoutOf(write([p('a')], { page: SETUP, bands: { header: doc(p('b')) } }));
        expect(mm(odfAttr(layout, 'fo:margin-top'))).toBeCloseTo(12.7, 2);
        expect(mm(odfAttr(layout, 'fo:margin-bottom'))).toBeCloseTo(25, 2);
        const [header, footer] = edges;
        expect(mm(header && odfAttr(header, 'fo:min-height'))).toBeCloseTo(17.3, 2);
        expect(mm(header && odfAttr(header, 'fo:margin-bottom'))).toBeCloseTo(16.3, 2);
        expect(footer).toBeUndefined();
    });

    // Another program shows the header of page 1 only beside one of the other pages.
    test.each<[string, EigendocBands, boolean, string[]]>([
        ['one on every page', { header: doc(p('a')) }, false, ['style:header a']],
        [
            'page 1 without the header of the others',
            { header: doc(p('a')) },
            true,
            ['style:header a', 'style:header-first '],
        ],
        ["page 1's own alone", { footerFirst: doc(p('b')) }, true, ['style:footer ', 'style:footer-first b']],
        ["page 1's own where page 1 is like the others", { headerFirst: doc(p('b')) }, false, []],
        [
            'all four, in the order of the schema',
            { footerFirst: doc(p('d')), footer: doc(p('c')), headerFirst: doc(p('b')), header: doc(p('a')) },
            true,
            ['style:header a', 'style:header-first b', 'style:footer c', 'style:footer-first d'],
        ],
    ])('prints %s', (_name, bands, differentFirstPage, expected) => {
        const [master] = all(write([p('x')], { page: { differentFirstPage }, bands }).styles, 'style:master-page');
        const printed = xmlElements(present(master, 'master')).map((band) => `${odfName(band)} ${textOf(band)}`);
        expect(printed).toEqual(expected);
    });

    test('a header has its styles beside it, and no space below its last block', () => {
        const spaced = { ...p('b'), attrs: { spaceAfter: 30 } };
        const { styles, content } = write([p('x')], { bands: { header: doc(spaced, spaced) } });
        const automatic = xmlElements(present(all(styles, 'office:automatic-styles')[0], 'automatic'));
        const below = automatic
            .filter((element) => odfName(element) === 'style:style')
            .map((style) => xmlElements(style).map((properties) => odfAttr(properties, 'fo:margin-bottom')));
        expect(below).toEqual([['30pt'], ['0pt']]);
        expect(all(content, 'style:style')).toEqual([]);
    });

    test('numbers and counts are fields', () => {
        const number = (kind: string) => ({ type: 'pageNumber', attrs: { kind } });
        const { content } = write([{ type: 'paragraph', content: [number('page'), text(' of '), number('pages')] }]);
        const [paragraph] = all(content, 'text:p');
        expect(xmlElements(present(paragraph, 'paragraph')).map(odfName)).toEqual([
            'text:page-number',
            'text:page-count',
        ]);
        expect(textOf(present(paragraph, 'paragraph'))).toBe('1 of 1');
    });

    test.each([
        ['has none and its tables keep their widths, each column within the paper', true, ['450pt', '595.276pt']],
        ['has pages, which its tables fit', false, ['192.75pt', '288.75pt']],
    ])('a doc %s', (_name, pageless, expected) => {
        const wide = table([cell('a', { colwidth: [600] }), cell('b', { colwidth: [900] })]);
        const written = write([wide], { page: { pageless } });
        const item = all(written.settings, 'config:config-item').find(
            (setting) => odfAttr(setting, 'config:name') === 'InBrowseMode',
        );
        expect(item && textOf(item)).toBe(pageless ? 'true' : undefined);
        const columns = all(written.content, 'table:table-column').map((column) =>
            stated(written, odfAttr(column, 'table:style-name'), 'style:column-width'),
        );
        expect(columns).toEqual(expected);
    });
});

describe('tables', () => {
    test.each<[string, number[], string[]]>([
        ['keep the widths they store', [100, 200], ['75pt', '150pt']],
        ['wider than the page shrink to it', [1000, 1000], ['240.75pt', '240.75pt']],
    ])('%s', (_name, widths, expected) => {
        const written = write([table(widths.map((width) => cell('a', { colwidth: [width] })))]);
        const columns = all(written.content, 'table:table-column').map((column) =>
            stated(written, odfAttr(column, 'table:style-name'), 'style:column-width'),
        );
        expect(columns).toEqual(expected);
    });

    test('columns past the thousandth are left out and counted', () => {
        const { content, warnings } = write([table(Array.from({ length: 1001 }, () => cell('a')))]);
        expect(all(content, 'table:table-column')).toHaveLength(1000);
        expect(warnings).toEqual([{ code: 'tables-simplified', count: 1 }]);
    });

    // What the style of the first cell states in each of its properties that `names` lists.
    const lookOf = (first: JSONContent, ...names: OdfName[]) => {
        const written = write([table([first])]);
        const [element] = all(written.content, 'table:table-cell');
        return names.map((name) => stated(written, element && odfAttr(element, 'table:style-name'), name));
    };

    test.each<[string, JSONContent, string | undefined]>([
        ['its own', cell('a', { backgroundColor: '#ffe699' }), '#FFE699'],
        ['none', cell('a'), undefined],
        ["a header's gray", { ...cell('a'), type: 'tableHeader' }, '#F9FAFB'],
        ['its own in a header', { ...cell('a', { backgroundColor: '#112233' }), type: 'tableHeader' }, '#112233'],
        ['none where a peer wrote no color', cell('a', { backgroundColor: 'red"/>' }), undefined],
    ])('a cell has the fill %s', (_name, content, expected) => {
        expect(lookOf(content, 'fo:background-color')).toEqual([expected]);
    });

    test('a cell states each side, one it stores none of as the editor draws it', () => {
        const sides = ['fo:border', 'fo:border-top', 'fo:border-right', 'fo:border-bottom', 'fo:border-left'] as const;
        const gray = '0.75pt solid #D1D5DB';
        const none = [undefined, undefined, undefined, undefined];
        expect(lookOf(cell('a'), ...sides)).toEqual([gray, ...none]);
        const attrs = { borderTop: 'none', borderBottom: '2px double #0000ff', borderLeft: '1px"/> solid' };
        expect(lookOf(cell('a', attrs), ...sides)).toEqual([undefined, 'none', gray, '1.5pt double #0000ff', gray]);
    });

    test('a paragraph takes the alignment of its cell and no other, but for one of its own', () => {
        const left = { ...p('b'), attrs: { textAlign: 'left' } };
        const inner = { type: 'tableCell', content: [p('c')] };
        const outer = {
            type: 'tableCell',
            attrs: { align: 'right' },
            content: [p('a'), left, table([inner]), { type: 'paragraph' }],
        };
        const empty = { type: 'tableCell', attrs: { align: 'center' } };
        const written = write([table([outer, empty])]);
        const aligns = all(written.content, 'text:p').map((element) =>
            stated(written, odfAttr(element, 'text:style-name'), 'fo:text-align'),
        );
        expect(aligns).toEqual(['end', 'start', undefined, 'end', 'center']);
    });

    test('a column without a width says none, beside one with one', () => {
        const written = write([table([cell('a', { colwidth: [80] }), cell('b')])]);
        const [first, second] = all(written.content, 'table:table-column').map((column) =>
            odfAttr(column, 'table:style-name'),
        );
        expect(stated(written, first, 'style:column-width')).toBe('60pt');
        expect(second).toBeUndefined();
    });

    // Each row's elements, one that repeats with its count.
    const rowsOf = ({ content }: Written) =>
        all(content, 'table:table-row').map((row) =>
            xmlElements(row).map(
                (element) =>
                    `${odfName(element) === 'table:table-cell' ? 'cell' : 'covered'}${odfAttr(element, 'table:number-columns-repeated') ?? ''}`,
            ),
        );

    test('a merged cell covers each other place it takes, one element each', () => {
        const written = write([table([cell('a', { colspan: 2, rowspan: 2 }), cell('b')], [cell('c')])]);
        expect(rowsOf(written)).toEqual([
            ['cell', 'covered', 'cell'],
            ['covered', 'covered', 'cell'],
        ]);
    });

    test('the places of a row no cell takes are one element, however many', () => {
        const written = write([table([cell('a', { colspan: 1000 })], [], [cell('b')])]);
        expect(rowsOf(written).slice(1)).toEqual([['cell1000'], ['cell', 'cell999']]);
    });

    test('merges a peer stored over each other lose no text', () => {
        const rows = [[cell('a'), cell('b', { rowspan: 3 })], [cell('c', { colspan: 2 })], [cell('d'), cell('e')]];
        expect(all(write([table(...rows)]).content, 'text:p').map(textOf)).toEqual(['a', 'b', 'c', 'd', 'e']);
    });
});

describe('pictures', () => {
    const size = ({ content }: Written) => {
        const [frame] = all(content, 'draw:frame');
        return frame && [odfAttr(frame, 'svg:width'), odfAttr(frame, 'svg:height')];
    };

    test.each<[string, JSONContent['attrs'], string[]]>([
        ['its stored size', { width: 100, height: 80 }, ['75pt', '60pt']],
        ['its own size when it stores none', {}, ['300pt', '150pt']],
        ["the page's width when it is wider", { width: 1000, height: 500 }, ['481.5pt', '240.75pt']],
        [
            'its own proportions when its crop has no size to count from, as the whole picture is drawn',
            { width: 100, height: 100, crop: '0.25 0 0.25 0' },
            ['75pt', '37.5pt'],
        ],
    ])('one takes %s', (_name, attrs, expected) => {
        const written = write([figure({ mediaName: 'a.png', ...attrs })], { media: [picture('a.png')] });
        expect(size(written)).toEqual(expected);
        expect(written.files).toHaveLength(1);
    });

    test('a vector picture carries its bitmap for a program that draws none', () => {
        const svg = {
            ...picture('a.svg'),
            contentType: 'image/svg+xml',
            data: toTransferableText('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="2"/>'),
            png: toTransferableText('png'),
        };
        const { content, files } = write([figure({ mediaName: 'a.svg' })], { media: [svg] });
        const parts = all(content, 'draw:image').map((image) => odfAttr(image, 'xlink:href'));
        expect(parts.map((part) => part?.split('.').at(-1))).toEqual(['svg', 'png']);
        expect(parts.toSorted()).toEqual(files.toSorted());
    });

    test.each(['left', 'center', 'right'])('one at the %s stands on a line no taller than it is', (alignment) => {
        const written = write([figure({ mediaName: 'a.png', alignment })], { media: [picture('a.png')] });
        const [paragraph] = all(written.content, 'text:p');
        expect(stated(written, paragraph && odfAttr(paragraph, 'text:style-name'), 'fo:line-height')).toBe('100%');
    });

    test('a crop of a picture whose bytes tell no size is counted', () => {
        const cropped = figure({ mediaName: 'a.png', width: 100, height: 100, crop: '0.25 0 0.25 0' });
        const { warnings } = write([cropped], { media: [picture('a.png')] });
        expect(warnings).toEqual([{ code: 'crops-dropped', count: 1 }]);
    });

    test('one with a caption stands above it in a frame, and one over the text shows none', () => {
        const written = write(
            [
                figure({ mediaName: 'a.png', caption: 'b\nc', layout: 'wrap-right', width: 100, height: 80 }),
                figure({ mediaName: 'a.png', caption: 'd', layout: 'front' }),
            ],
            { media: [picture('a.png')] },
        );
        const [box, ...others] = all(written.content, 'draw:text-box');
        expect(others).toEqual([]);
        expect(all(present(box, 'box'), 'text:p').map(textOf)).toEqual(['', 'bc']);
        const [frame] = all(written.content, 'draw:frame');
        expect(odfAttr(frame, 'svg:width')).toBe('75pt');
        expect(stated(written, odfAttr(frame, 'draw:style-name'), 'style:wrap')).toBe('left');
        const [body] = all(written.content, 'office:text');
        expect(textOf(present(body, 'body'))).not.toContain('d');
    });

    // LibreOffice draws one in a line of text taller than the line, over it.
    test('one in the flow splits the paragraph it stands in, whose space and heading stay one', () => {
        const content = [text('a'), { type: 'figure', attrs: { mediaName: 'a.png' } }, text('b')];
        const written = write([{ type: 'heading', attrs: { level: 2, spaceBefore: 20, spaceAfter: 9 }, content }], {
            media: [picture('a.png')],
        });
        const parts = [...all(written.content, 'text:h'), ...all(written.content, 'text:p')];
        expect(parts.map((part) => [odfName(part), textOf(part)])).toEqual([
            ['text:h', 'a'],
            ['text:p', ''],
            ['text:p', 'b'],
        ]);
        const spaces = parts.map((part) => {
            const style = odfAttr(part, 'text:style-name');
            return [stated(written, style, 'fo:margin-top'), stated(written, style, 'fo:margin-bottom')];
        });
        expect(spaces).toEqual([
            ['20pt', '0pt'],
            ['0pt', '0pt'],
            ['0pt', '9pt'],
        ]);
    });

    test('an item holds what floats in it, so the next one starts below', () => {
        const item = (layout: string) => ({
            type: 'listItem',
            content: [figure({ mediaName: 'a.png', layout })],
        });
        const list = { type: 'bulletList', content: [item('wrap-left'), item('front')] };
        const written = write([list], { media: [picture('a.png')] });
        const breaks = all(written.content, 'text:list-item').map((each) => all(each, 'text:line-break').length);
        expect(breaks).toEqual([1, 0]);
        // LibreOffice moves the bullet past a picture the text runs beside on one side only.
        const [frame] = all(written.content, 'draw:frame');
        expect(stated(written, frame && odfAttr(frame, 'draw:style-name'), 'style:wrap')).toBe('parallel');
    });

    test('one whose file is gone is left out and counted', () => {
        const written = write([figure({ mediaName: 'gone.png' })]);
        expect(all(written.content, 'draw:frame')).toEqual([]);
        expect(written.files).toEqual([]);
        expect(written.warnings).toEqual([{ code: 'images-dropped', count: 1 }]);
    });
});

describe('charts', () => {
    const chart = (attrs: JSONContent['attrs'] = {}): JSONContent => ({
        type: 'paragraph',
        content: [
            { type: 'chart', attrs: { ...newChartSpecParts(fileSample('column')), ...FLAT_CHART_LOOK, ...attrs } },
        ],
    });

    test('one stands in its line in a frame that draws nothing itself, no wider than the page', () => {
        const written = write([chart({ width: 1284, height: 642, caption: 'Below' })]);
        const frame = present(all(written.content, 'draw:frame').at(-1), 'frame');
        expect([odfAttr(frame, 'svg:width'), odfAttr(frame, 'svg:height')]).toEqual(['481.5pt', '240.75pt']);
        const style = odfAttr(frame, 'draw:style-name');
        expect([stated(written, style, 'draw:stroke'), stated(written, style, 'draw:fill')]).toEqual(['none', 'none']);
        expect(all(written.content, 'text:p').map(textOf)).toContain('Below');
        expect(written.warnings).toEqual([]);
    });

    test("one of a workbook's cells, or that does not parse, is left out and counted", () => {
        const data = { source: 'range', categories: null, series: [] };
        const written = write([chart({ specData: JSON.stringify(data) }), chart({ specData: '{' })]);
        expect(all(written.content, 'draw:frame')).toEqual([]);
        expect(written.warnings).toEqual([{ code: 'charts-dropped', count: 2 }]);
    });
});

describe('text boxes', () => {
    const box = (attrs: JSONContent['attrs'], ...content: JSONContent[]): JSONContent => ({
        type: 'paragraph',
        content: [{ type: 'textBox', attrs: { id: 'a', width: 200, ...attrs }, content }],
    });

    test('a rounded box is a shape, which grows with its text only where that is taller', () => {
        const grows = (height: number | null) => {
            const written = write([box({ rounded: true, height }, p('a'), p('b'), p('c'))]);
            const shape = present(all(written.content, 'draw:custom-shape')[0], 'shape');
            const tall = Number.parseFloat(odfAttr(shape, 'svg:height') ?? '');
            return [stated(written, odfAttr(shape, 'draw:style-name'), 'draw:auto-grow-height'), tall > 50];
        };
        expect([grows(null), grows(40), grows(300)]).toEqual([
            ['true', true],
            ['true', true],
            ['false', true],
        ]);
    });

    // LibreOffice draws the text of a shape in its styles only under a parent of its own name, Frame.
    test('no style defines the Frame a rounded box names, as Google Docs opens no file where one does', () => {
        const written = write([box({}, p('a')), box({ rounded: true }, p('b'))]);
        const styles = [...all(written.content, 'style:style'), ...all(written.styles, 'style:style')];
        const shape = present(all(written.content, 'draw:custom-shape')[0], 'shape');
        const style = styles.find((each) => odfAttr(each, 'style:name') === odfAttr(shape, 'draw:style-name'));
        expect(odfAttr(present(style, 'style'), 'style:parent-style-name')).toBe('Frame');
        expect(styles.map((each) => odfAttr(each, 'style:name'))).not.toContain('Frame');
        // A square one has a parent the file defines, without the border LibreOffice's Frame has.
        const [frame] = all(written.content, 'draw:frame');
        expect(stated(written, frame && odfAttr(frame, 'draw:style-name'), 'fo:border')).toBe('none');
    });

    test('the double outline of a rounded box is a single one, and counted', () => {
        const outline = '3px double #ff0000';
        expect(write([box({ outline }, p('a'))]).warnings).toEqual([]);
        expect(write([box({ outline, rounded: true }, p('a'))]).warnings).toEqual([
            { code: 'text-simplified', count: 1 },
        ]);
    });

    test('a forged box in a box is its text', () => {
        const { content } = write([box({}, box({}, p('a')))]);
        expect(all(content, 'draw:text-box').map(textOf)).toEqual(['a']);
    });
});

// Word colors and underlines a link by the text in it alone.
test('the text of a link wears the style of the link, one around the looks within it', () => {
    const link = { type: 'link', attrs: { href: 'https://eigen.is' } };
    const content = [
        { ...text('a '), marks: [link] },
        { ...text('b'), marks: [link, { type: 'bold' }] },
    ];
    const written = write([{ type: 'paragraph', content }]);
    const [anchor] = all(written.content, 'text:a');
    const [span, ...others] = xmlElements(present(anchor, 'link'));
    expect(others).toEqual([]);
    expect(textOf(present(span, 'text'))).toBe('a b');
    expect(stated(written, span && odfAttr(span, 'text:style-name'), 'style:text-underline-style')).toBe('solid');
    const [bold] = span ? xmlElements(span) : [];
    expect(stated(written, bold && odfAttr(bold, 'text:style-name'), 'fo:font-weight')).toBe('bold');
});

test('a link no browser may follow is written as its text', () => {
    const linked = (href: string) => ({ ...text('a'), marks: [{ type: 'link', attrs: { href } }] });
    const { content } = write([
        { type: 'paragraph', content: [linked('javascript:alert(1)'), linked('/drive/x'), linked('https://eigen.is')] },
    ]);
    expect(all(content, 'text:a').map((link) => odfAttr(link, 'xlink:href'))).toEqual([
        'https://eigen.test/drive/x',
        'https://eigen.is',
    ]);
    expect(all(content, 'text:p').map(textOf)).toEqual(['aaa']);
});

test('blocks and text where the schema allows none still come out', () => {
    const loose = [text('a'), { type: 'bulletList', content: [p('b')] }, { type: 'paragraph', content: [p('c')] }];
    const row = { type: 'tableRow', content: [cell('d')] };
    const { content, warnings } = write([{ type: 'listItem', content: loose }, row]);
    const [body] = all(content, 'office:text');
    expect(textOf(present(body, 'body'))).toBe('abcd');
    expect(warnings).toEqual([{ code: 'blocks-flattened', count: 3 }]);
});

test('an unknown node or mark throws, as the docx does', () => {
    expect(() => write([{ type: 'mystery' }])).toThrow('no odt mapping for mystery');
    const glowing = { ...text('x'), marks: [{ type: 'glow' }] };
    expect(() => write([{ type: 'paragraph', content: [glowing] }])).toThrow('no odt mapping for glow');
});

function textOf(element: XmlElement): string {
    return element.children
        .map((child) => (typeof child === 'string' ? child : 'children' in child ? textOf(child) : ''))
        .join('');
}
