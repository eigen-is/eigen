// A document file's text box as the doc holds it, whatever its format: the look its reader found, and its paragraphs as a
// note's are, since a box holds nothing else. A box that holds no text and draws nothing is none. The document readers
// build their boxes with textBoxNode, and their notes' paragraphs with storyParagraphs.

import type { JSONContent } from '@tiptap/core';
import type { FigureFrameAttrs, TextBoxEdit } from '@workspace/lib/docs/eigendoc';
import {
    flattenNestedStories,
    isStoryNode,
    MAX_TEXT_BOX_PADDING,
    newStoryId,
    PROSE_TEXTBLOCKS,
    readTextBoxSide,
} from '@workspace/lib/docs/eigendoc';
import type { LossCounter } from '../../document/transform/protocol';

// The look a box draws in. A width is null where the file gives none.
export type BoxLook = Required<
    Pick<TextBoxEdit, 'height' | 'fill' | 'outline' | 'paddingX' | 'paddingY' | 'verticalAlign' | 'rounded'>
> & { width: number | null };

// The box's paragraphs, read as a note's: a list's, a heading's or a table's become paragraphs and a nested box or note
// its text, the box counted once with whatever its shape `simplified`.
export function textBoxNode(
    blocks: JSONContent[],
    look: BoxLook,
    layout: FigureFrameAttrs,
    simplified: boolean,
    lost: LossCounter['lost'],
): JSONContent | null {
    const paragraphs = blocks.flatMap(storyParagraphs);
    if (
        simplified ||
        blocks.some((block) => block.type !== 'paragraph') ||
        paragraphs.some((paragraph) => paragraph.content?.some((node) => isStoryNode(node.type)))
    )
        lost('text-simplified');
    const shows = paragraphs.some((paragraph) => (paragraph.content ?? []).length > 0);
    if (!shows && !look.fill && !look.outline) return null;
    return flattenNestedStories({
        type: 'textBox',
        attrs: {
            id: newStoryId(),
            ...layout,
            ...look,
            width: readTextBoxSide(look.width) ?? undefined,
            height: readTextBoxSide(look.height),
        } satisfies TextBoxEdit & { id: string },
        content: paragraphs.length > 0 ? paragraphs : [{ type: 'paragraph' }],
    });
}

// A note or a text box holds paragraphs: a heading's or a code block's text is one, and a list's, a quote's or a table's
// paragraphs are its own. A rule or a break holds none.
export function storyParagraphs(block: JSONContent): JSONContent[] {
    if (block.type === 'paragraph') return [block];
    if (PROSE_TEXTBLOCKS.includes(block.type ?? '') || block.type === 'codeBlock')
        return [{ type: 'paragraph', ...(block.content && { content: block.content }) }];
    return (block.content ?? []).flatMap(storyParagraphs);
}

// A pair of insets as one padding: none where both are unset or the mean is Word's own. Each side is halved before
// the two are added, so two lengths near the largest number never add up past it.
export function meanPadding(a: number | null, b: number | null, word: number): number | null {
    if (a === null && b === null) return null;
    const mean = Math.min(MAX_TEXT_BOX_PADDING, Math.max(0, (a ?? b ?? 0) / 2 + (b ?? a ?? 0) / 2));
    return Math.abs(mean - word) < 0.01 ? null : mean;
}
