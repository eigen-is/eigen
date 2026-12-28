import { expect, test } from 'bun:test';
import type { JSONContent } from '@tiptap/core';
import { DEFAULT_NORMAL_STYLE } from '@workspace/lib/docs/eigendoc';
import { costRatio } from '@workspace/lib/test/cost-ratio';
import { placeAnchors } from '../../../lib/import/doc/figures';

test('pictures over the text cost in one paragraph what they cost in many', async () => {
    const paragraph = (pictures: number): JSONContent => ({
        type: 'paragraph',
        content: Array.from({ length: pictures }, () => ({ type: 'figure', attrs: { layout: 'front' } })),
    });
    const place = (paragraphs: number, pictures: number) => {
        const blocks = Array.from({ length: paragraphs }, () => paragraph(pictures));
        return { run: () => placeAnchors(blocks, DEFAULT_NORMAL_STYLE, 9) };
    };
    // About 1, and 9 when each picture is looked up among the others.
    expect(await costRatio(place(1, 50_000), place(5000, 10))).toBeLessThan(4);
});
