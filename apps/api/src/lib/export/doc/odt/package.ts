// The odt writer's document frame: the state one write carries, the page's layout, which gives its paper and margins,
// and its master page, which prints the headers and footers. The writer's entry walks what those hold and packages the
// frame in styles.xml.

import type { NormalStyle, PageSetup } from '@workspace/lib/docs/eigendoc';
import { mmToPt } from '@workspace/lib/docs/eigendoc';
import type { CodeHighlighter } from '../../../document/lowlight';
import type { Lost } from '../../../document/transform/protocol';
import { pt } from '../../../odf/odf';
import type { OdfPackageFile } from '../../../odf/package';
import type { StylePool } from '../../../odf/style-pool';
import type { PackageImages } from '../../export-image';
import type { Faces } from '../font-files';
import type { BodyOutline } from '../outline';
import type { OwnFormat } from './styles';

type Package = {
    normal: NormalStyle;
    automatic: StylePool;
    // The faces its text draws in, whose files it carries.
    faces: Faces;
    // The named styles only some docs need, a deeper quote's, a quoted block's, a code language's and an entry's of a
    // table of contents.
    ownStyles: Map<string, string>;
    // Whether a page break waits for the block after it.
    pageBreak: boolean;
    // The export's one highlighter, so its code blocks share one budget.
    highlight: CodeHighlighter;
    images: PackageImages;
    // The objects its frames show, its charts and its equations.
    objects: OdfPackageFile[];
    // What its tables of contents list.
    outline: BodyOutline;
    // How many notes it wrote.
    notes: number;
    // The width of the body, in twips, which a note has wherever its reference stands.
    column: number;
    publicOrigin: string | undefined;
    pageless: boolean;
    lost: Lost;
};

// Where a block stands. Lengths are in twips.
export type Context = {
    pkg: Package;
    // The width of the flow, and how far into it the list items and quotes around the block put its text.
    column: number;
    indent: number;
    // The quotes and the numbered lists around it.
    quotes: number;
    orderedListsAround: number;
    // The space the container keeps below its last block, which that block takes where its own is less.
    closing: number;
    // Whether it is the last of a header or footer, whose last block has no space after.
    ends?: boolean;
    // The space after each paragraph in a list item, which owns the spacing of what it holds.
    after?: number;
    // Whether it opens its flow, where a heading has no space above.
    firstInFlow?: boolean;
    // Whether it opens its list item, whose first line has the number or the checkbox.
    opensItem?: boolean;
    // The types of the blocks around it.
    previous?: string;
    next?: string;
    // The list level that holds it, from 1, where that level's text starts, and the list's style.
    list?: { level: number; text: number; style: string };
    // The style a table cell or a frame gives its paragraphs, unless they are in a done task.
    cell?: 'Table Contents' | 'Table Heading' | 'Frame contents';
    // The paper's width in px, which a figure in front of or behind the text may take, and a column of a page-less doc's
    // table. None where neither reaches past the text, such as in a header, a cell or a text box.
    positions?: number;
    // Whether a note holds it, whose paragraphs have a style of their own.
    note?: true;
    // The alignment that cell gives a paragraph that states none.
    align?: OwnFormat['align'];
    done?: boolean;
    // Whether the task that holds it is done, for the block that opens it.
    checkbox?: boolean;
};

// What each header and footer holds, by its element, page 1's own as -first.
export type BandContent = Partial<Record<(typeof BANDS)[number], string>>;

const BANDS = ['header', 'header-first', 'footer', 'footer-first'] as const;

// `automatic` are the styles of the bands' text.
export function pageStylesXml(
    { width, height, margin, headerDistance, footerDistance }: PageSetup,
    bands: BandContent,
    automatic: string,
): string {
    const mm = (value: number) => pt(mmToPt(value));
    // A header stands in the page's margin, which is then the paper above it, and keeps the height down to the text. All
    // of that but a millimeter is a space its content may grow into, which holds a footer at the bottom of the page.
    const edge = (name: 'header' | 'footer', whole: number, distance: number) => {
        const shown = bands[name] !== undefined;
        const height = whole - distance;
        const space = `fo:margin-${name === 'header' ? 'bottom' : 'top'}="${mm(Math.max(0, height - 1))}"`;
        const properties = `<style:header-footer-properties fo:min-height="${mm(height)}" ${space} style:dynamic-spacing="true"/>`;
        return {
            margin: mm(shown ? distance : whole),
            style: shown ? `<style:${name}-style>${properties}</style:${name}-style>` : '',
        };
    };
    const top = edge('header', margin.top, headerDistance);
    const bottom = edge('footer', margin.bottom, footerDistance);
    const sides = `fo:margin-top="${top.margin}" fo:margin-right="${mm(margin.right)}" fo:margin-bottom="${bottom.margin}" fo:margin-left="${mm(margin.left)}"`;
    const orientation = `style:print-orientation="${width > height ? 'landscape' : 'portrait'}"`;
    const properties = `<style:page-layout-properties fo:page-width="${mm(width)}" fo:page-height="${mm(height)}" ${orientation} ${sides}/>`;
    const layout = `<style:page-layout style:name="Page">${properties}${top.style}${bottom.style}</style:page-layout>`;
    const content = BANDS.map((name) =>
        bands[name] === undefined ? '' : `<style:${name}>${bands[name]}</style:${name}>`,
    ).join('');
    return `<office:automatic-styles>${automatic}${layout}</office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page">${content}</style:master-page></office:master-styles>`;
}
