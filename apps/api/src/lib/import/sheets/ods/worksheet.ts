// A sheet of an ods file past its cells: its tab, its filter's span, its columns' widths, flags and looks, and its rows
// in order, out of the groups and header blocks they may stand in. The file gives no default size, so the one most lines
// have is the sheet's, and lines the file never names count with LibreOffice's own.

import type { SheetFinder } from '@workspace/formula/text';
import { parseOpenRange } from '@workspace/formula/text';
import { isHexColor } from '@workspace/lib/constants/colors';
import { ptToPx } from '@workspace/lib/docs/eigendoc';
import { REFERENCE_COLUMN_COUNT, REFERENCE_ROW_COUNT } from '@workspace/lib/sheets';
import type { LineAttrs, Rect, SheetFields, Span } from '@workspace/lib/sheets/ops';
import type { XmlElement } from '../../../core/xml';
import { odfAttr, odfChild, odfChildren, odfElements, odfName, readCount } from '../../../odf/odf';
import type { OdfStyles } from '../../../odf/styles';
import type { GridFrame, Look, RowLine } from '../grid';
import type { OdsContent } from './package';
import { ROW_GROUPS } from './package';
import type { OdsLooks } from './styles';

// 2.258 cm and 0.4516 cm.
const DEFAULT_COLUMN_WIDTH = 85;
const DEFAULT_ROW_HEIGHT = 17;

const COLUMN_GROUPS = new Set(['table:table-columns', 'table:table-header-columns', 'table:table-column-group']);

// A line LibreOffice leaves out by hand or by a filter.
export function isHidden(line: XmlElement): boolean {
    return (odfAttr(line, 'table:visibility') ?? 'visible') !== 'visible';
}

// Whether the sheet is hidden, and its tab's color.
export function readTab(table: XmlElement, styles: OdfStyles): Pick<SheetFields, 'hide' | 'color'> {
    const chain = styles.chain('table', odfAttr(table, 'table:style-name'));
    const color = chain.property('style:table-properties', 'table:tab-color');
    return {
        ...(chain.property('style:table-properties', 'table:display') === 'false' && { hide: 1 }),
        ...(color && isHexColor(color, [6]) && { color: color.toUpperCase() }),
    };
}

// The span of each sheet's filter by the sheet's id: a database range that shows its buttons. One without a name of its
// own is the sheet's, before a table's that has one. The conditions are not read, as an xlsx's are not.
export function readFilters(spreadsheet: XmlElement, findSheet: SheetFinder): ReadonlyMap<string, Rect> {
    const filters = new Map<string, Rect>();
    const ranges = odfChild(spreadsheet, 'table:database-ranges');
    const shown = (ranges ? odfChildren(ranges, 'table:database-range') : []).filter(
        (range) => odfAttr(range, 'table:display-filter-buttons') === 'true',
    );
    const isOwn = (range: XmlElement) => /^(?:__Anonymous_Sheet_DB__|$)/.test(odfAttr(range, 'table:name') ?? '');
    for (const range of [...shown.filter(isOwn), ...shown.filter((each) => !isOwn(each))]) {
        const found = parseOpenRange(odfAttr(range, 'table:target-range-address') ?? '', findSheet);
        if (found?.sheet !== undefined && !filters.has(found.sheet)) filters.set(found.sheet, found.rect);
    }
    return filters;
}

type Columns = Pick<GridFrame, 'columns' | 'looks'> & { defaultColWidth: number };

export function readColumns(table: XmlElement, looks: OdsLooks): Columns {
    const lines: [Span, LineAttrs][] = [];
    const worn: [Span, Look][] = [];
    let next = 0;
    for (const column of columnsOf(table)) {
        if (next >= REFERENCE_COLUMN_COUNT) break;
        const count = readCount(odfAttr(column, 'table:number-columns-repeated'), REFERENCE_COLUMN_COUNT);
        const span: Span = [next, Math.min(next + count, REFERENCE_COLUMN_COUNT) - 1];
        next = span[1] + 1;
        const { size } = looks.column(odfAttr(column, 'table:style-name'));
        lines.push([span, { ...(size !== undefined && { size }), ...(isHidden(column) && { hidden: 1 }) }]);
        const style = odfAttr(column, 'table:default-cell-style-name');
        if (style === undefined) continue;
        const look = looks.cell(style);
        const previous = worn.at(-1);
        if (previous?.[1] === look && previous[0][1] === span[0] - 1) previous[0] = [previous[0][0], span[1]];
        else worn.push([span, look]);
    }
    const defaultColWidth = commonSize(
        lines.map(([span, { size }]) => [span, size]),
        REFERENCE_COLUMN_COUNT,
        DEFAULT_COLUMN_WIDTH,
    );
    const columns = lines.flatMap(([span, { size, hidden }]): [Span, LineAttrs][] => {
        const attrs: LineAttrs = { ...(size !== defaultColWidth && size && { size }), ...(hidden && { hidden }) };
        return Object.keys(attrs).length > 0 ? [[span, attrs]] : [];
    });
    return { columns, looks: worn, defaultColWidth };
}

// The sheet's row height, and the rows without the mark of a height set by hand where it is that one: some programs mark
// every row they write.
export function readRowDefaults(rows: readonly [Span, RowLine][]): {
    defaultRowHeight: number;
    rows: [Span, RowLine][];
} {
    const pixels = ({ height }: RowLine) => (height === undefined ? undefined : Math.round(ptToPx(height)));
    const defaultRowHeight = commonSize(
        rows.map(([span, line]) => [span, pixels(line)]),
        REFERENCE_ROW_COUNT,
        DEFAULT_ROW_HEIGHT,
    );
    return {
        defaultRowHeight,
        rows: rows.map(([span, line]) => [
            span,
            pixels(line) === defaultRowHeight ? { ...line, custom: undefined } : line,
        ]),
    };
}

// The size most lines have, of the `count` there are. A size of none is no default.
function commonSize(lines: [Span, number | undefined][], count: number, unnamed: number): number {
    const counts = new Map<number, number>();
    let left = count;
    for (const [[first, last], size] of lines) {
        if (!size) continue;
        counts.set(size, (counts.get(size) ?? 0) + last - first + 1);
        left -= last - first + 1;
    }
    counts.set(unnamed, (counts.get(unnamed) ?? 0) + left);
    return [...counts].reduce((most, each) => (each[1] > most[1] ? each : most))[0];
}

function* columnsOf(table: XmlElement): Generator<XmlElement> {
    for (const line of ungrouped(table, COLUMN_GROUPS)) if (odfName(line) === 'table:table-column') yield line;
}

export function* rowsOf(table: XmlElement, content: OdsContent): Generator<XmlElement> {
    for (const line of ungrouped(table, ROW_GROUPS)) yield* content.rowsAt(line);
}

// A table's children in order, those of its groups in the group's place. One loop, since a generator inside a generator
// costs each line the depth it stands at.
function* ungrouped(table: XmlElement, groups: ReadonlySet<string>): Generator<XmlElement> {
    const open = [odfElements(table).values()];
    for (let group = open.at(-1); group; group = open.at(-1)) {
        const { value, done } = group.next();
        if (done) open.pop();
        else if (groups.has(odfName(value) ?? '')) open.push(odfElements(value).values());
        else yield value;
    }
}
