// The odt reader's text: a paragraph's pieces as the doc's inline nodes, with the bold, italic and link marks. The
// pictures stand in the line, and the blocks a text box or a note holds come after the paragraph. The paragraph walk
// calls it for each paragraph and heading.

import { isDeepStrictEqual } from 'node:util';
import type { JSONContent } from '@tiptap/core';
import type { XmlElement } from '../../../core/xml';
import { xmlElements } from '../../../core/xml';
import { odfChild, odfName } from '../../../odf/odf';
import type { OdfLink, TextProperties } from '../../../odf/text';
import { readText } from '../../../odf/text';
import type { Link } from '../links';
import { linkTo } from '../links';
import type { Block } from './assemble';
import { readDrawing } from './drawings';
import type { Reader, Scope } from './paragraphs';
import { readBlocks } from './paragraphs';
import type { TextLook } from './styles';
import { oncePer } from './styles';

export function readInlines(
    reader: Reader,
    paragraph: XmlElement,
    look: TextLook,
    scope: Scope,
): { inlines: JSONContent[]; after: Block[] } {
    const inlines: JSONContent[] = [];
    const after: Block[] = [];
    // A link to a place in the document links nowhere, as Eigen holds no bookmarks.
    const targetOf = oncePer(({ href, title }: OdfLink) =>
        href.startsWith('#') ? undefined : linkTo(href, title, reader.publicOrigin),
    );
    for (const piece of readText(paragraph, reader.styles, reader.spaces)) {
        if (piece.kind === 'break') inlines.push({ type: 'hardBreak' });
        else if (piece.kind === 'object') {
            if (odfName(piece.element) === 'text:note') {
                // Eigen reads no footnotes from an odt yet, so a note's text stands after its paragraph.
                reader.lost('blocks-flattened');
                const body = odfChild(piece.element, 'text:note-body');
                if (body) readBlocks(reader, xmlElements(body), after, scope);
            } else for (const figure of readDrawing(reader, piece.element, after, scope)) inlines.push(figure);
        } else {
            const marks = marksOf(piece.properties, piece.link && targetOf(piece.link), look);
            const last = inlines.at(-1);
            if (last?.type === 'text' && isDeepStrictEqual(last.marks, marks)) last.text += piece.text;
            else inlines.push({ type: 'text', text: piece.text, marks });
        }
    }
    return { inlines, after };
}

function marksOf(
    properties: TextProperties,
    target: Link | undefined,
    look: TextLook,
): NonNullable<JSONContent['marks']> {
    return [
        ...(target ? [{ type: 'link', attrs: target }] : []),
        ...((properties.bold ?? look.bold) ? [{ type: 'bold' }] : []),
        ...((properties.italic ?? look.italic) !== look.drawnItalic ? [{ type: 'italic' }] : []),
    ];
}
