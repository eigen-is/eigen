// The odt writer's table of contents: a template per level, from which a program makes the entries again, and the
// entries themselves, each a link to its heading's bookmark in the style of its level. A page number is a reference to
// that bookmark, which a program counts when it opens the file, so none is written.

import type { JSONContent } from '@tiptap/core';
import { readTocLayout, readTocLevelStyle, readTocLevels, tocPreset } from '@workspace/lib/docs/eigendoc';
import { styleNameOf } from '../../../odf/odf';
import { textXml } from '../../../odf/text';
import { addFace } from '../font-files';
import type { Context } from './package';
import type { Block } from './paragraphs';
import type { Kind } from './styles';
import { faceOf, LINK_STYLE, paragraphStyle, TOC_LINK_STYLE, tocStyleName } from './styles';

const bookmarkOf = (number: number) => `Toc${number}`;

// A heading's text in the bookmark its entries link to.
export function withBookmark(xml: string, number: number): string {
    const name = `text:name="${bookmarkOf(number)}"`;
    return `<text:bookmark-start ${name}/>${xml}<text:bookmark-end ${name}/>`;
}

// `outside`, as an OpenDocument list holds none. A page-less doc shows no page numbers, but its templates keep whether
// there are any, for when its pages come back.
export function tableOfContentsBlocks(node: JSONContent, context: Context): Block[] {
    const { pkg, closing, ends, column } = context;
    const attrs = node.attrs ?? {};
    const levels = readTocLevels(attrs['levels']);
    const { pageNumbers, leader } = readTocLayout(attrs);
    const isLink = tocPreset(attrs, pkg.pageless) === 'links';
    const link = styleNameOf(isLink ? LINK_STYLE : TOC_LINK_STYLE);
    // A tab to nothing says that there is no leader where no page number does.
    const tab = `<text:index-entry-tab-stop style:type="right" style:leader-char="${leader === 'none' ? ' ' : '.'}"/>`;
    const page = `${pageNumbers || leader === 'none' ? tab : ''}${pageNumbers ? '<text:index-entry-page-number/>' : ''}`;
    let templates = '';
    for (let level = 1; level <= levels; level++) {
        // An entry a program adds draws in the level's own font.
        if (readTocLevelStyle(pkg.outline.first?.attrs?.[`level${level}`])?.font) useFace(level, context);
        templates += `<text:table-of-content-entry-template text:outline-level="${level}" text:style-name="${tocStyleName(level, context)}"><text:index-entry-link-start text:style-name="${link}"/><text:index-entry-text/>${page}<text:index-entry-link-end/></text:table-of-content-entry-template>`;
    }

    const listed = pkg.outline.entries.flatMap(({ level, text }, index) =>
        level > levels ? [] : [{ level, text, name: bookmarkOf(index + 1) }],
    );
    const entries = listed.map(({ level, text, name }, index) => {
        useFace(level, context);
        const last = index === listed.length - 1;
        const place = { ...context, closing: last ? closing : 0, ends: last && ends };
        const rightTab = { position: column, leader };
        const style = paragraphStyle(place, entryOf(level), pageNumbers ? { rightTab } : {});
        const number =
            pageNumbers && !pkg.pageless
                ? `<text:tab/><text:bookmark-ref text:reference-format="page" text:ref-name="${name}"/>`
                : '';
        const label = isLink
            ? `<text:span text:style-name="${link}">${textXml(text, true)}</text:span>`
            : textXml(text, true);
        return `<text:p text:style-name="${style}"><text:a xlink:type="simple" xlink:href="#${name}" text:style-name="${link}" text:visited-style-name="${link}">${label}${number}</text:a></text:p>`;
    });
    // One that lists nothing is still a line.
    const lines = entries.join('') || `<text:p text:style-name="${paragraphStyle(context, entryOf(1))}"/>`;
    const source = `<text:table-of-content-source text:outline-level="${levels}" text:use-index-marks="false">${templates}</text:table-of-content-source>`;
    const xml = `<text:table-of-content text:name="Table of Contents">${source}<text:index-body>${lines}</text:index-body></text:table-of-content>`;
    return [{ xml, outside: true }];
}

const entryOf = (level: number): Kind => ({ type: 'tocEntry', level });

const useFace = (level: number, context: Context) => {
    const face = faceOf(context, entryOf(level));
    addFace(context.pkg.faces, face.font, face);
};
