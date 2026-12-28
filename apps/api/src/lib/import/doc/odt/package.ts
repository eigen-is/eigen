// The odt reader's frame: the state one read carries, which page of the file the doc takes, and the headers and footers
// that print on it. A file has any number of page styles, each a master page that a paragraph names to start a new page
// in, where a doc has one page. It takes the last one, as it takes a docx's last section, and one that another follows as
// that one's first page.

import type { BandRoot, PageSetup } from '@workspace/lib/docs/eigendoc';
import { FIRST_PAGE_BAND, ptToMm, readPageSetup } from '@workspace/lib/docs/eigendoc';
import type { Budget } from '../../../core/budget';
import type { XmlElement } from '../../../core/xml';
import type { Lost } from '../../../document/transform/protocol';
import type { OdfName } from '../../../odf/odf';
import { odfAttr, odfChild, odfChildren, odfElements, odfName, odfText, readLength } from '../../../odf/odf';
import type { OdfPackage } from '../../../odf/package';
import type { OdfStyles } from '../../../odf/styles';
import type { odfPictures } from '../../odf-media';
import type { ListCounts, StyleCounts } from './numbering';
import type { Normal } from './styles';
import { firstStated } from './styles';

export type Reader = {
    pkg: OdfPackage;
    styles: OdfStyles;
    picture: ReturnType<typeof odfPictures>;
    counts: ListCounts;
    // The numbers the headings have reached.
    outline: StyleCounts;
    normal: Normal;
    page: PageSetup;
    // The text column's width.
    columnPx: number;
    // What each table of contents lists by its depth, and what the file saved in it.
    tocs: { levels: number; saved: string[] }[];
    // Charged for what a repeated column, cell or row adds to the doc, before it is made.
    repeats: Budget;
    publicOrigin: string | undefined;
    lost: Lost;
};

// Whether a flow is the document's, a note's or a header's or footer's, the tables and the flows of any kind around it,
// the width in px and the fill of the cell or box that holds it, whether that is a text box or a frame, and the space
// in px before the paragraph a drawing hangs from.
export type Scope = {
    story: 'body' | 'note' | 'band';
    tables: number;
    flows: number;
    room: number | undefined;
    fill?: string;
    box?: true;
    spaceBefore?: number;
};

type MasterPage = { element: XmlElement; page: PageSetup };

type Edge = 'header' | 'footer';

export function readPage(
    text: XmlElement,
    styles: OdfStyles,
    stylesPart: XmlElement | undefined,
    lost: Lost,
): { page: PageSetup; bands: Partial<Record<BandRoot, XmlElement>> } {
    const masters = masterPages(stylesPart);
    const used = usedPages(text, styles, masters);
    const last = used.at(-1);
    if (!last) return { page: readPageSetup({}), bands: {} };
    const follower = nextOf(last, masters);
    // Two that follow each other are the odd and the even pages. One that another follows is the first page.
    const even = follower && nextOf(follower, masters) === last ? follower : undefined;
    const first = follower && !even ? last : undefined;
    const main = first && follower ? follower : last;
    for (const { page } of used) if (!isSameSheet(page, main.page)) lost('section-pages-dropped');

    const bands: Partial<Record<BandRoot, XmlElement>> = {};
    const edges = ['header', 'footer'] as const;
    for (const edge of edges) {
        const band = bandOf(main, edge);
        if (band) bands[edge] = band;
        if (even ? bandOf(even, edge) : bandOf(main, `${edge}-left`)) lost('even-bands-dropped');
    }
    const own = first ?? main;
    const differentFirstPage = first !== undefined || edges.some((edge) => bandOf(own, `${edge}-first`));
    if (differentFirstPage)
        for (const edge of edges) {
            const band = bandOf(own, `${edge}-first`) ?? bandOf(own, edge);
            if (band) bands[FIRST_PAGE_BAND[edge]] = band;
        }
    // A first page that differs in no header or footer is one like the others.
    const shown = Object.keys(bands).length > 0;
    return { page: { ...main.page, differentFirstPage: differentFirstPage && shown }, bands };
}

function masterPages(stylesPart: XmlElement | undefined): Map<string, MasterPage> {
    const inside = (name: OdfName, child: OdfName) => {
        const group = stylesPart && odfChild(stylesPart, name);
        return group ? odfChildren(group, child) : [];
    };
    const layouts = new Map(
        inside('office:automatic-styles', 'style:page-layout').map((layout) => [
            odfAttr(layout, 'style:name'),
            pageOf(layout),
        ]),
    );
    return new Map(
        inside('office:master-styles', 'style:master-page').map((element) => [
            odfAttr(element, 'style:name') ?? '',
            { element, page: layouts.get(odfAttr(element, 'style:page-layout-name')) ?? readPageSetup({}) },
        ]),
    );
}

// The master page each block names for the page it starts, in order, the first one Standard where it names none.
function usedPages(text: XmlElement, styles: OdfStyles, masters: ReadonlyMap<string, MasterPage>): MasterPage[] {
    const used: MasterPage[] = [];
    let opened = false;
    const walk = (parent: XmlElement) => {
        for (const element of odfElements(parent)) {
            const name = odfName(element) ?? '';
            const table = name === 'table:table';
            if (table || name === 'text:p' || name === 'text:h') {
                const chain = table
                    ? styles.chain('table', odfAttr(element, 'table:style-name'))
                    : styles.chain('paragraph', odfAttr(element, 'text:style-name'));
                const master =
                    masters.get(firstStated(chain, 'style:master-page-name') ?? '') ??
                    (opened ? undefined : masters.get('Standard'));
                if (master) used.push(master);
                opened = true;
            } else if (name.startsWith('text:') && name !== 'text:tracked-changes') walk(element);
        }
    };
    walk(text);
    return used;
}

const nextOf = ({ element }: MasterPage, masters: ReadonlyMap<string, MasterPage>) => {
    const next = masters.get(odfAttr(element, 'style:next-style-name') ?? '');
    return next?.element === element ? undefined : next;
};

// A band of the page, unless the file hides it.
function bandOf({ element }: MasterPage, kind: Edge | `${Edge}-left` | `${Edge}-first`): XmlElement | undefined {
    // LibreOffice wrote the first page's under a name of its own before the standard had one.
    const band = odfChild(element, `style:${kind}`) ?? odfChild(element, `loext:${kind}`);
    return band && odfAttr(band, 'style:display') !== 'false' ? band : undefined;
}

// Whether two pages have one paper and one text area.
function isSameSheet(a: PageSetup, b: PageSetup): boolean {
    const lengths = ({ width, height, margin }: PageSetup) => [width, height, ...Object.values(margin)];
    const others = lengths(b);
    return lengths(a).every((length, index) => Math.abs(length - (others[index] ?? 0)) < SAME_MM);
}

// A program rounds a length it saves again.
const SAME_MM = 0.1;

// A line of text at LibreOffice's own size.
const LINE_PT = 14;

// The layout's margins are the paper around the header and the footer. The text starts past the height it keeps for
// them, which Word states for a page without one too.
function pageOf(layout: XmlElement): PageSetup {
    const properties = odfChild(layout, 'style:page-layout-properties');
    const length = (element: XmlElement | undefined, ...names: OdfName[]): number | undefined => {
        const stated = element && names.map((name) => odfAttr(element, name)).find((value) => value !== undefined);
        // A border states its width first.
        return readLength(stated?.split(' ', 1)[0]);
    };
    // A page's border and the padding inside it are margin to the text.
    const inset = (side: 'top' | 'right' | 'bottom' | 'left') => {
        const margin = length(properties, `fo:margin-${side}`, 'fo:margin');
        if (margin === undefined) return undefined;
        const border = length(properties, `fo:border-${side}`, 'fo:border') ?? 0;
        return margin + border + (length(properties, `fo:padding-${side}`, 'fo:padding') ?? 0);
    };
    const heightOf = (edge: Edge) => {
        const style = odfChild(layout, `style:${edge}-style`);
        const band = style && odfChild(style, 'style:header-footer-properties');
        const height = length(band, 'fo:min-height', 'svg:height');
        if (!band || height === undefined) return undefined;
        const space = length(band, edge === 'header' ? 'fo:margin-bottom' : 'fo:margin-top', 'fo:margin') ?? 0;
        // LibreOffice's own is no height and a fixed space, which stands below whatever the header holds.
        const fixed = space > 0 && odfAttr(band, 'style:dynamic-spacing') !== 'true';
        return fixed ? Math.max(height, LINE_PT + space) : height;
    };
    const mm = (points: number | undefined) => (points === undefined ? undefined : ptToMm(points));
    const [top, bottom] = [inset('top'), inset('bottom')];
    const [header, footer] = [heightOf('header'), heightOf('footer')];
    return readPageSetup({
        width: mm(length(properties, 'fo:page-width')),
        height: mm(length(properties, 'fo:page-height')),
        marginTop: mm(top === undefined ? undefined : top + (header ?? 0)),
        marginRight: mm(inset('right')),
        marginBottom: mm(bottom === undefined ? undefined : bottom + (footer ?? 0)),
        marginLeft: mm(inset('left')),
        // Without a height the file says how far the text is from the edge, but not how far a header is.
        headerDistance: header === undefined ? undefined : mm(top),
        footerDistance: footer === undefined ? undefined : mm(bottom),
    });
}

// LibreOffice shows a file without pages where it was saved in its web view, as a page-less doc is.
export function isPageless(settingsPart: XmlElement | undefined): boolean {
    const settings = settingsPart && odfChild(settingsPart, 'office:settings');
    const view =
        settings &&
        odfChildren(settings, 'config:config-item-set').find(
            (set) => odfAttr(set, 'config:name') === 'ooo:view-settings',
        );
    const items = view ? odfChildren(view, 'config:config-item') : [];
    const web = items.find((item) => odfAttr(item, 'config:name') === 'InBrowseMode');
    return web !== undefined && odfText(web).trim() === 'true';
}
