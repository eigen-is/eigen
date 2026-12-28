// The odt reader's text: a paragraph's pieces as the doc's inline nodes, each in the marks for what its spans and its
// paragraph give it. The pictures and the notes stand in the line, and the blocks a text box holds elsewhere come
// after the paragraph. The paragraph walk calls it for each paragraph and heading.

import { isDeepStrictEqual } from 'node:util';
import type { JSONContent } from '@tiptap/core';
import { DOCUMENT_FONT } from '@workspace/lib/constants/fonts';
import { PAGE_NUMBER_KINDS } from '@workspace/lib/docs/eigendoc';
import { CODE_LOOK } from '../../../document/looks';
import type { OdfName } from '../../../odf/odf';
import { odfChild, odfElements, odfName, odfWork } from '../../../odf/odf';
import type { OdfLink, TextPiece } from '../../../odf/text';
import { AUTO_COLOR, PAGE_NUMBER_FIELDS } from '../../../odf/text';
import { CODE_CHARACTER_STYLES } from '../code-styles';
import { isFill, isLightNeutral } from '../colors';
import type { Link } from '../links';
import { linkTo } from '../links';
import type { Marks } from '../marks';
import { LINK_LOOKS, LINK_STYLE_COLORS, lookMarks, textColor } from '../marks';
import type { Block } from './assemble';
import { readDrawing } from './drawings';
import type { Reader, Scope } from './package';
import { readBlocks, readNote, scopeInside } from './paragraphs';
import type { TextLook } from './styles';
import { fontSizeOf, hexOf } from './styles';

// The fields the doc has a node for. Any other is the text it holds.
export const FIELDS: ReadonlyMap<string, null> = new Map(
    Object.values(PAGE_NUMBER_FIELDS).map((field) => [field, null]),
);

export function readInlines(
    reader: Reader,
    pieces: readonly TextPiece[],
    look: TextLook,
    scope: Scope,
): { inlines: JSONContent[]; after: Block[] } {
    const inlines: JSONContent[] = [];
    const after: Block[] = [];
    // A link to a place in the document links nowhere, as Eigen holds no bookmarks.
    const targetOf = ({ href, title }: OdfLink) =>
        href.startsWith('#') ? undefined : linkTo(href, title, reader.publicOrigin);
    for (const piece of pieces) {
        if (piece.kind === 'break') inlines.push({ type: 'hardBreak' });
        else if (piece.kind === 'object') {
            const name = odfName(piece.element);
            const kind = PAGE_NUMBER_KINDS.find((kind) => PAGE_NUMBER_FIELDS[kind] === name);
            if (kind) inlines.push({ type: 'pageNumber', attrs: { kind } });
            else if (name === 'text:note') {
                const body = odfChild(piece.element, 'text:note-body');
                const blocks = body ? odfElements(body) : [];
                // A header holds no note, and a note in a note is more of its text.
                if (scope.story === 'band') reader.lost('band-content-dropped');
                else if (scope.story === 'note') readBlocks(reader, blocks, after, scopeInside(scope));
                else inlines.push(readNote(reader, blocks, scope));
            } else readDrawing(reader, piece.element, inlines, after, scope);
        } else {
            const marks = marksOf(reader, piece, piece.link && targetOf(piece.link), look, scope.fill);
            const last = inlines.at(-1);
            if (last?.type === 'text' && isDeepStrictEqual(last.marks, marks)) last.text += piece.text;
            else inlines.push({ type: 'text', text: piece.text, marks });
        }
    }
    return { inlines, after };
}

const CODE_STYLES = new Set(CODE_CHARACTER_STYLES.map((name) => name.toLowerCase()));

function marksOf(
    reader: Reader,
    { properties, spans }: Extract<TextPiece, { kind: 'text' }>,
    link: Link | undefined,
    look: TextLook,
    fill: string | undefined,
): Marks {
    const props = { ...look.around, ...properties };
    const font = (props.font && reader.styles.bundledFont(props.font)) ?? DOCUMENT_FONT;
    const shade = hexOf(props.background);
    // Code is a monospace word in a code style or on a light gray, the editor's look of any shade.
    const inCodeStyle = () =>
        spans.some((chain) =>
            chain.styles.some(({ name }) => {
                odfWork.charge(name.length);
                return CODE_STYLES.has(name.toLowerCase());
            }),
        );
    if (!link && font === CODE_LOOK.font && (isLightNeutral(shade) || inCodeStyle())) return [{ type: 'code' }];
    const hex = hexOf(props.color);
    const automatic = !link && (properties.color === AUTO_COLOR || !look.colored);
    const color =
        hex || automatic
            ? textColor(hex, {
                  base: reader.normal.color,
                  behind: isFill(shade) ? shade : fill,
                  onDroppedFill: look.onFill && !isFill(shade),
              })
            : undefined;
    const size = fontSizeOf(props);
    // The editor draws a link in a color of its own and underlines it, so a link style's usual look is no mark, nor is
    // that look set by hand.
    const byHand = (...names: OdfName[]) =>
        spans.some((chain) => chain.direct.property('style:text-properties', ...names) !== undefined);
    const colored = byHand('fo:color');
    const linkColored = link && color && (colored ? LINK_LOOKS.has(color) : LINK_STYLE_COLORS.has(color));
    const underlined =
        !link || (byHand('style:text-underline-style', 'style:text-underline-type') && !(colored && linkColored));
    const drawn = color === look.color || linkColored;
    const marks = lookMarks({
        link,
        underline: props.underline && underlined,
        strike: props.strike,
        position: props.position ?? undefined,
        bold: props.bold,
        color: drawn ? undefined : color,
        fontFamily: font === reader.normal.style.font ? undefined : font,
        fontSize: look.sizes.includes(size) ? undefined : size,
        // Programs draw capitals over small ones.
        caps: props.caps ?? null,
        highlight: shade,
    });
    return (props.italic ?? false) === look.italic ? marks : [...marks, { type: 'italic' }];
}
