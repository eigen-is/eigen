// The bands a header strip draws over the rows or columns the selection covers, one per run of lines, such as rows 2 to
// 5 for B2:C5. A leaf in each header pane, so a moved selection renders these bands and not the strips around them.

import { useWorkbook } from '../../context';
import type { Axis } from '../../state';
import { lineEdges } from '../../state';
import { spansOf } from '../../state/writers/lines';

type Props = {
    axis: Axis;
    // The strip's depth across the axis: the row header's width or the column header's height.
    thickness: number;
};

export function HeaderSelection({ axis, thickness }: Props) {
    const selections = useWorkbook((c) => c.selections);
    const lines = useWorkbook((c) => (axis === 'row' ? c.visibledatarow : c.visibledatacolumn));

    const bands: { start: number; end: number; first: number; last: number }[] = [];
    for (const [first, last] of spansOf(selections ?? [], axis === 'row')) {
        const start = lineEdges(first, lines)[0];
        const end = lineEdges(last, lines)[1];
        if (typeof start === 'number' && typeof end === 'number') bands.push({ start, end, first, last });
    }

    return bands.map(({ start, end, first, last }) => (
        <div
            key={`${first}-${last}`}
            className={axis === 'row' ? 'sheet-row-header-selected' : 'sheet-col-header-selected'}
            style={
                axis === 'row'
                    ? { top: start, height: end - start - 1, width: thickness, display: 'block' }
                    : { left: start, width: end - start - 1, height: thickness, display: 'block' }
            }
        />
    ));
}
