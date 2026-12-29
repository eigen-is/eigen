// The odt writer's text: a textblock's inline nodes as OpenDocument text, each look a span in an automatic style and
// each link one text:a around the text that shares it. A note's paragraphs stand where its reference does.

import type { JSONContent } from '@tiptap/core';
import { flattenNestedStories, readPageNumberKind } from '@workspace/lib/docs/eigendoc';
import { escapeXml } from '@workspace/lib/xml';
import { readStoredEquation } from '../../../document/equation';
import { CODE_LOOK, cssPt, SMALL_LOOK } from '../../../document/looks';
import { proseValue } from '../../../document/prose-css';
import { styleNameOf } from '../../../odf/odf';
import type { TextProperties } from '../../../odf/text';
import { PAGE_NUMBER_FIELDS, textPropertiesXml, textXml } from '../../../odf/text';
import { addFace } from '../font-files';
import { linkedRuns } from '../links';
import { highlightFill, storedTextStyle } from '../marks';
import { equationXml, figureXml } from './drawings';
import type { Context } from './package';
import { flowXml } from './paragraphs';
import type { Face } from './styles';
import { CODE_STYLE, LINK_STYLE, VISITED_LINK_STYLE } from './styles';
import { textBoxXml } from './text-boxes';

// What the textblock around the text decides: whether it draws italic by itself, where the italic mark draws upright,
// a heading's or a title's size, which sizes the code in it, and the face it draws in. `node` is that textblock.
type TextblockLook = { node: JSONContent; italic: boolean; sizePt: number | undefined; face: Face };

export function runsXml(nodes: JSONContent[], context: Context, textblock: TextblockLook): string {
    // A space at the start, or after a break or a picture, is one a reader drops unless it is an element.
    let collapsing = true;
    const inlineXml = (node: JSONContent): string => {
        const isEquation = node.type === 'equation';
        const equation = isEquation && equationXml(node, context);
        if (equation) {
            collapsing = false;
            return equation;
        }
        if (node.type === 'text' || isEquation) {
            if (isEquation) context.pkg.lost('blocks-flattened');
            const text = (isEquation ? readStoredEquation(node.attrs ?? {}).text : node.text) ?? '';
            const xml = textXml(text, collapsing);
            if (text) collapsing = /\s$/.test(text);
            const marks = node.marks ?? [];
            const look = lookOf(marks, textblock);
            if (!marks.some(({ type }) => type === 'code')) return spanXml(xml, look, context.pkg, textblock.face);
            const face = { ...textblock.face, font: CODE_LOOK.font };
            return spanXml(xml, look, context.pkg, face, styleNameOf(CODE_STYLE));
        }
        if (node.type === 'pageNumber') {
            collapsing = false;
            addFace(context.pkg.faces, textblock.face.font, textblock.face);
            // A program counts the pages itself: 1 is what one without fields shows.
            const field = PAGE_NUMBER_FIELDS[readPageNumberKind(node.attrs?.['kind'])];
            return `<${field}>1</${field}>`;
        }
        if (node.type === 'footnote') {
            collapsing = false;
            return noteXml(node, context.pkg);
        }
        collapsing = true;
        if (node.type === 'hardBreak') return '<text:line-break/>';
        if (node.type === 'figure' || node.type === 'chart') return figureXml(node, textblock.node, context);
        if (node.type === 'textBox') return textBoxXml(node, textblock.node, context);
        throw new Error(`no odt mapping for ${node.type}`);
    };

    let xml = '';
    for (const { link, nodes: linked } of linkedRuns(nodes, context.pkg.publicOrigin)) {
        const run = linked.map(inlineXml).join('');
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
    return xml;
}

// A program numbers the notes itself. A note in a note is text there.
function noteXml(node: JSONContent, pkg: Context['pkg']): string {
    const number = ++pkg.notes;
    const context: Context = {
        pkg,
        column: pkg.column,
        indent: 0,
        quotes: 0,
        orderedListsAround: 0,
        closing: 0,
        note: true,
    };
    const paragraphs = flowXml(flattenNestedStories(node).content ?? [], context);
    return `<text:note text:note-class="footnote"><text:note-citation>${number}</text:note-citation><text:note-body>${paragraphs}</text:note-body></text:note>`;
}

const MARKS = new Map<string, (attrs: Record<string, unknown>, textblock: TextblockLook) => TextProperties>([
    ['bold', () => ({ bold: true })],
    ['italic', (_attrs, { italic }) => ({ italic: !italic })],
    ['underline', () => ({ underline: true })],
    ['strike', () => ({ strike: true })],
    ['subscript', () => ({ position: 'subscript' })],
    ['superscript', () => ({ position: 'superscript' })],
    ['small', () => SMALL_LOOK],
    // The style has the size of code in the body.
    [
        'code',
        (_attrs, { sizePt }) =>
            sizePt === undefined ? {} : { sizePt: cssPt(proseValue('.eigen-prose code', 'font-size'), sizePt) },
    ],
    [
        'textStyle',
        (attrs) => {
            const { color, font, sizePt, caps } = storedTextStyle(attrs);
            return {
                ...(color && { color: `#${color}` }),
                ...(font && { font }),
                ...(sizePt && { sizePt }),
                ...(caps && { caps }),
            };
        },
    ],
    [
        'highlight',
        (attrs) => {
            const fill = highlightFill(attrs);
            return fill ? { background: `#${fill}` } : {};
        },
    ],
    // The link is around the text, and a comment writes nothing.
    ['link', () => ({})],
    ['comment', () => ({})],
]);

function lookOf(marks: NonNullable<JSONContent['marks']>, textblock: TextblockLook): TextProperties {
    const look: TextProperties = {};
    for (const { type, attrs = {} } of marks) {
        const write = MARKS.get(type);
        if (!write) throw new Error(`no odt mapping for ${type}`);
        Object.assign(look, write(attrs, textblock));
    }
    return look;
}

// The text in its look, on that of a named style if any, or bare where it has none of its own. `face` is what it draws
// in without that look.
export function spanXml(xml: string, look: TextProperties, pkg: Context['pkg'], face: Face, parent?: string): string {
    const { font = face.font, bold = face.bold, italic = face.italic } = look;
    if (xml) addFace(pkg.faces, font, { bold, italic });
    const properties = textPropertiesXml(look);
    if (!xml || (!properties && !parent)) return xml;
    const based = parent ? ` style:parent-style-name="${parent}"` : '';
    const style = properties
        ? pkg.automatic.use(
              'T',
              (name) => `<style:style style:name="${name}" style:family="text"${based}>${properties}</style:style>`,
          )
        : parent;
    return `<text:span text:style-name="${style}">${xml}</text:span>`;
}
