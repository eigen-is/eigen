// The look a doc's table cell stores, off what a document file draws: its fill, its sides and the alignment of its text.
// What Eigen draws by itself, a header's gray and the border of a plain cell, is stored as nothing, so a table the
// writers made reads back as it was. The document readers build their tables' cells with these.

import type { JSONContent } from '@tiptap/core';
import { readHexColor } from '@workspace/lib/constants/colors';
import type { Border, CellBorderAttribute } from '@workspace/lib/docs/eigendoc';
import { borderValue, PROSE_TEXTBLOCKS, ptToPx } from '@workspace/lib/docs/eigendoc';
import { CELL_BORDER, HEADER_CELL_LOOK } from '../../document/looks';
import { isFill, markColor } from './colors';

export type CellAttrs = {
    colspan: number;
    rowspan: number;
    colwidth: number[] | null;
    align?: string;
    backgroundColor?: string;
} & Partial<Record<CellBorderAttribute, string>>;

// The fill is six upper-case hex digits.
export function storedFill(type: string, fill: string | undefined): Pick<CellAttrs, 'backgroundColor'> {
    if (!isFill(fill) || (type === 'tableHeader' && fill === HEADER_CELL_LOOK.fill)) return {};
    const backgroundColor = readHexColor(`#${fill}`);
    return backgroundColor ? { backgroundColor } : {};
}

const EIGEN_SIDE = borderValue({
    width: ptToPx(CELL_BORDER.sz / 8),
    style: 'solid',
    color: markColor(CELL_BORDER.color),
});

export function storedSide(border: Border): string | undefined {
    const value = borderValue(border);
    return value === EIGEN_SIDE ? undefined : value;
}

// A cell whose paragraphs share one alignment is an aligned cell, and they store none.
export function hoistAlignment(content: JSONContent[]): Pick<CellAttrs, 'align'> {
    const aligns = content.map((node) =>
        PROSE_TEXTBLOCKS.includes(node.type ?? '') ? node.attrs?.['textAlign'] : 'mixed',
    );
    const [first] = aligns;
    if (typeof first !== 'string' || first === 'mixed' || !aligns.every((align) => align === first)) return {};
    for (const node of content) if (node.attrs) node.attrs['textAlign'] = null;
    return { align: first };
}
