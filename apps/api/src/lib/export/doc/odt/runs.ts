// The odt writer's text: a textblock's inline nodes as OpenDocument text, each look a span in an automatic style and
// each link one text:a around the text that shares it. What stands in a line in Eigen but holds blocks, such as a text
// box, gives them back to stand after the paragraph.

import type { JSONContent } from '@tiptap/core';
import { escapeXml } from '@workspace/lib/xml';
import { readStoredEquation } from '../../../document/equation';
import { styleNameOf } from '../../../odf/odf';
import type { TextProperties } from '../../../odf/text';
import { textPropertiesXml, textXml } from '../../../odf/text';
import { exportedLink } from '../links';
import { chartXml, figureXml } from './drawings';
import type { Block, Context } from './paragraphs';
import { blocksOf } from './paragraphs';
import { LINK_STYLE, VISITED_LINK_STYLE } from './styles';

// `upright` says that the textblock draws italic by itself, where the italic mark draws upright.
export function inlinesXml(nodes: JSONContent[], context: Context, upright: boolean): { xml: string; after: Block[] } {
    const after: Block[] = [];
    // A space at the start, or after a break or a picture, is one a reader drops unless it is an element.
    let collapsing = true;
    const inlineXml = (node: JSONContent): string => {
        const equation = node.type === 'equation' ? readStoredEquation(node.attrs ?? {}).text : undefined;
        if (node.type === 'text' || equation !== undefined) {
            if (equation !== undefined) context.pkg.lost('blocks-flattened');
            const text = equation ?? node.text ?? '';
            const xml = textXml(text, collapsing);
            if (text) collapsing = /\s$/.test(text);
            const marks = new Set((node.marks ?? []).map(({ type }) => type));
            const properties: TextProperties = {
                ...(marks.has('bold') && { bold: true }),
                ...(marks.has('italic') && { italic: !upright }),
            };
            const look = textPropertiesXml(properties);
            if (!look || !xml) return xml;
            const style = context.pkg.automatic.use(
                'T',
                (name) => `<style:style style:name="${name}" style:family="text">${look}</style:style>`,
            );
            return `<text:span text:style-name="${style}">${xml}</text:span>`;
        }
        collapsing = true;
        if (node.type === 'hardBreak') return '<text:line-break/>';
        if (node.type === 'figure') return figureXml(node, context, after);
        if (node.type === 'chart') return chartXml(node, context, after);
        context.pkg.lost('blocks-flattened');
        for (const block of blocksOf(node.content ?? [], context)) after.push(block);
        return '';
    };

    const links = nodes.map((node) => exportedLink(node, context.pkg.publicOrigin));
    let xml = '';
    for (let i = 0; i < nodes.length; ) {
        const link = links[i];
        let run = '';
        do run += inlineXml(nodes[i] ?? {});
        while (++i < nodes.length && links[i]?.href === link?.href && links[i]?.title === link?.title);
        if (!link) {
            xml += run;
            continue;
        }
        const title = link.title ? ` office:title="${escapeXml(link.title)}"` : '';
        const style = `text:style-name="${styleNameOf(LINK_STYLE)}"`;
        const visited = `text:visited-style-name="${styleNameOf(VISITED_LINK_STYLE)}"`;
        // Word takes no look from the link itself.
        const text = `<text:span ${style}>${run}</text:span>`;
        xml += `<text:a xlink:type="simple" xlink:href="${escapeXml(link.href)}"${title} ${style} ${visited}>${text}</text:a>`;
    }
    return { xml, after };
}
