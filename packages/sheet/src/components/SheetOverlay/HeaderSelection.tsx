// The bands a header strip draws over the rows or columns the selection covers, one per run of lines, such as rows 2 to
// 5 for B2:C5. A leaf in each header pane, so a moved selection renders these bands and not the strips around them.

import { useMemo } from 'react';
import { useWorkbook } from '../../context';
import { colLocationByIndex, rowLocationByIndex, selectTitlesMap, selectTitlesRange } from '../../state';

type Props = {
    axis: 'row' | 'column';
    // The strip's depth across the axis: the row header's width or the column header's height.
    thickness: number;
};

export function HeaderSelection({ axis, thickness }: Props) {
    const selections = useWorkbook((c) => c.selections);
    const lines = useWorkbook((c) => (axis === 'row' ? c.visibledatarow : c.visibledatacolumn));

    const bands = useMemo(() => {
        const locate = axis === 'row' ? rowLocationByIndex : colLocationByIndex;
        let titles: Record<number, number> = {};
        for (const selection of selections ?? []) {
            const [first, last] = selection[axis];
            titles = selectTitlesMap(titles, first, last);
        }
        const found: { start: number; end: number; first: number; last: number }[] = [];
        for (const run of selectTitlesRange(titles)) {
            const first = run[0];
            const last = run[run.length - 1];
            const start = locate(first, lines)[0];
            const end = locate(last, lines)[1];
            if (typeof start === 'number' && typeof end === 'number') found.push({ start, end, first, last });
        }
        return found;
    }, [axis, selections, lines]);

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
