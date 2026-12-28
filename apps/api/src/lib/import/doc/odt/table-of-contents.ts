// The odt reader's table of contents. The template of each level says how its entries look: whether they show a page
// number, what leads to it, and the style they draw in. The entries the file saved are not the doc's, which lists its
// headings as they are; they only say whether that list is the same. The flow walk calls it between the body's blocks.

import type { TocAttrs, TocLevelStyle } from '@workspace/lib/docs/eigendoc';
import { MAX_HEADING_LEVEL, readTocLayout, readTocLevelStyle, TOC_LEVEL_KEYS } from '@workspace/lib/docs/eigendoc';
import type { XmlElement } from '../../../core/xml';
import { odfAttr, odfChild, odfChildren, odfElements, odfName, readCount } from '../../../odf/odf';
import { readText } from '../../../odf/text';
import type { Block } from './assemble';
import { placePageBreak } from './assemble';
import type { Reader, Scope } from './package';
import { readBlocks } from './paragraphs';
import { fontOf, fontSizeOf, readEdges, textOf } from './styles';

const isTitle = (element: XmlElement) => odfName(element) === 'text:index-title';

// Its title stands before it.
export function readTableOfContents(reader: Reader, contents: XmlElement, into: Block[], scope: Scope): void {
    const body = odfChild(contents, 'text:index-body');
    const parts = body ? odfElements(body) : [];
    readBlocks(reader, parts.filter(isTitle), into, scope);
    const entries = parts.filter((part) => !isTitle(part)).flatMap(paragraphsIn);
    const [first] = entries;
    const chain = reader.styles.chain('paragraph', first && odfAttr(first, 'text:style-name'));
    if (into.length > 0 && readEdges(chain).breaks.before) placePageBreak(0, into);

    const source = odfChild(contents, 'text:table-of-content-source');
    const attrs = attrsOf(reader, source);
    // The page number stands after the last tab.
    const textOfEntry = (entry: XmlElement) => {
        const pieces = readText(entry, reader.styles).map((piece) => (piece.kind === 'text' ? piece.text : ' '));
        const text = pieces.join('');
        return attrs.pageNumbers ? text.replace(/\t[^\t]*$/, '') : text;
    };
    reader.tocs.push({ levels: attrs.levels, saved: entries.map(textOfEntry) });
    into.push({ kind: 'block', node: { type: 'tableOfContents', attrs }, quote: 0 });
}

function paragraphsIn(element: XmlElement): XmlElement[] {
    const name = odfName(element);
    return name === 'text:p' || name === 'text:h' ? [element] : odfElements(element).flatMap(paragraphsIn);
}

type Attrs = Partial<TocAttrs> & Pick<TocAttrs, 'levels' | 'pageNumbers'>;

// A source that says no level lists them all.
function attrsOf(reader: Reader, source: XmlElement | undefined): Attrs {
    const defaults = readTocLayout({});
    const templates = source ? odfChildren(source, 'text:table-of-content-entry-template') : [];
    const [template] = templates;
    const stated = source && odfAttr(source, 'text:outline-level');
    const tab = template && odfElements(template).findLast((part) => odfAttr(part, 'style:type') === 'right');
    const attrs: Attrs = {
        levels: stated === undefined ? MAX_HEADING_LEVEL : readCount(stated, MAX_HEADING_LEVEL),
        pageNumbers: template ? odfChild(template, 'text:index-entry-page-number') !== undefined : defaults.pageNumbers,
        // Its dots stand for any other character.
        leader: tab && !odfAttr(tab, 'style:leader-char')?.trim() ? 'none' : defaults.leader,
    };
    for (const each of templates) {
        const key = TOC_LEVEL_KEYS[readCount(odfAttr(each, 'text:outline-level'), Number.MAX_SAFE_INTEGER) - 1];
        if (key) attrs[key] ??= levelLook(reader, odfAttr(each, 'text:style-name'));
    }
    return attrs;
}

// What the style of a level sets apart from the Normal.
function levelLook({ styles, normal }: Reader, name: string | undefined): TocLevelStyle | null {
    const chain = styles.chain('paragraph', name);
    if (chain.styles.length === 0) return null;
    const look = textOf(chain);
    const base = textOf(normal.chain);
    const font = fontOf(styles, look.font);
    const size = fontSizeOf(look);
    return readTocLevelStyle({
        font: font === normal.style.font ? undefined : font,
        size: size === normal.style.size ? undefined : size,
        bold: (look.bold && !base.bold) || undefined,
        italic: (look.italic && !base.italic) || undefined,
    });
}
