// A sheet part around its grid: the tab color, the view with its frozen pane and gridlines, the default sizes, the
// columns, the filter's span, the merges, the rules, the links and the drawing, in the order CT_Worksheet sets, since
// Excel repairs a file that breaks it.

import { parseA1Range } from '@workspace/formula/text';
import { pxToPt } from '@workspace/lib/docs/eigendoc';
import {
    REFERENCE_COLUMN_COUNT,
    REFERENCE_ROW_COUNT,
    SHEET_DEFAULT_DIGIT_WIDTH,
    sheetDefaultColWidth,
    sheetDefaultRowHeight,
} from '@workspace/lib/sheets';
import type { LineAttrs, Rect } from '@workspace/lib/sheets/ops';
import { WHOLE_GRID } from '@workspace/lib/sheets/rect';
import { resolveWebLink } from '@workspace/lib/validation';
import { escapeXml } from '@workspace/lib/xml';
import type { Sheet } from '@workspace/sheet/engine';
import { quoteSheetName, toA1 } from '@workspace/sheet/engine';
import { R_NS, SML_NS } from '../../../ooxml/ooxml';
import type { Relationship } from '../../../ooxml/opc';
import { uriReference } from '../../../ooxml/opc';
import { MAX_SHEET_LINKS, pxToColumnWidth } from '../../../ooxml/spreadsheetml';
import { trackLength } from '../cell-style';
import type { GridContext } from './cells';
import { rectToA1, respelled, sheetGrid } from './cells';
import type { LookColumns } from './looks';
import { rulesXml } from './rules';
import type { StyleRegistry } from './styles';
import { argbOf } from './styles';

export type WorksheetContext = GridContext & {
    // The name the workbook writes this sheet under, which a link to a bare range names.
    name: string;
    selected: boolean;
    // The drawing relationship's target, when the sheet floats anything.
    drawing?: string;
};

// The area a sheet's filter spans.
export function filterArea(sheet: Sheet): Rect | undefined {
    const [filter] = sheet.records('filter').values();
    return filter?.rect;
}

const PAGE_MARGINS = '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>';

// The links are read up front, as their relationships are part of the package before the sheet is written.
export function worksheetPart(
    sheet: Sheet,
    context: WorksheetContext,
): { xml: () => Generator<string>; relationships: Relationship[] } {
    // A relationship's id is its place in the list, the length push returns.
    const relationships: Relationship[] = [];
    const drawingId =
        context.drawing && `rId${relationships.push({ type: `${R_NS}/drawing`, target: context.drawing })}`;
    const links = linksXml(sheet, context, relationships);
    function* xml(): Generator<string> {
        const grid = sheetGrid(sheet, context);
        const { fields } = sheet;
        const tabColor = argbOf(fields.color);
        yield [
            `<worksheet xmlns="${SML_NS}" xmlns:r="${R_NS}">`,
            tabColor ? `<sheetPr><tabColor rgb="${tabColor}"/></sheetPr>` : '',
            `<dimension ref="${grid.dimension}"/>`,
            viewsXml(sheet, context.selected),
            `<sheetFormatPr defaultColWidth="${pxToColumnWidth(sheetDefaultColWidth(fields), SHEET_DEFAULT_DIGIT_WIDTH)}" defaultRowHeight="${pxToPt(sheetDefaultRowHeight(fields))}" customHeight="1"/>`,
            colsXml(sheet, grid.columns, context.styles),
            '<sheetData>',
        ].join('');
        yield* grid.rows();
        const filter = filterArea(sheet);
        yield [
            '</sheetData>',
            filter ? `<autoFilter ref="${rectToA1(filter)}"/>` : '',
            mergesXml(sheet),
            rulesXml(sheet, context),
            links,
            PAGE_MARGINS,
            drawingId ? `<drawing r:id="${drawingId}"/>` : '',
            '</worksheet>',
        ].join('');
    }
    return { xml, relationships };
}

// One view: Excel honors only the first. A frozen pane splits after the last frozen row and column.
function viewsXml({ fields }: Sheet, selected: boolean): string {
    const attributes = `${fields.grid === 0 ? ' showGridLines="0"' : ''}${selected ? ' tabSelected="1"' : ''} workbookViewId="0"`;
    const rows = Math.min(fields.frozenRows ?? 0, REFERENCE_ROW_COUNT - 1);
    const columns = Math.min(fields.frozenColumns ?? 0, REFERENCE_COLUMN_COUNT - 1);
    if (rows === 0 && columns === 0) return `<sheetViews><sheetView${attributes}/></sheetViews>`;
    const pane = rows > 0 && columns > 0 ? 'bottomRight' : rows > 0 ? 'bottomLeft' : 'topRight';
    const splits = `${columns > 0 ? ` xSplit="${columns}"` : ''}${rows > 0 ? ` ySplit="${rows}"` : ''}`;
    return `<sheetViews><sheetView${attributes}><pane${splits} topLeftCell="${toA1(rows, columns)}" activePane="${pane}" state="frozen"/><selection pane="${pane}"/></sheetView></sheetViews>`;
}

// Columns of one width, one hidden flag and one style are one <col>. A styled column without a width of its own is
// written at the sheet's default, as Excel writes one; a hidden one has none.
function colsXml(sheet: Sheet, styled: readonly LookColumns[], styles: StyleRegistry): string {
    const sized = sheet.lines('columns');
    const defaultWidth = pxToColumnWidth(sheetDefaultColWidth(sheet.fields), SHEET_DEFAULT_DIGIT_WIDTH);
    // Where a column's width, flag or style may change: between two edges the columns are written alike.
    const edges = [
        ...new Set([
            ...sized.flatMap(([[first, last]]) => [first, last + 1]),
            ...styled.flatMap(({ first, last }) => [first, last + 1]),
        ]),
    ].sort((a, b) => a - b);
    const runs: { min: number; max: number; attributes: string }[] = [];
    let line = 0;
    let look = 0;
    for (let edge = 0; edge + 1 < edges.length; edge += 1) {
        const [min, max] = [edges[edge], edges[edge + 1] - 1];
        while (line < sized.length && sized[line][0][1] < min) line += 1;
        while (look < styled.length && styled[look].last < min) look += 1;
        const { size, hidden } = line < sized.length && sized[line][0][0] <= min ? sized[line][1] : NO_LINE;
        const s = look < styled.length && styled[look].first <= min ? styles.xf(styled[look].look) : 0;
        const px = trackLength(size);
        const width = px
            ? ` width="${pxToColumnWidth(px, SHEET_DEFAULT_DIGIT_WIDTH)}" customWidth="1"`
            : s
              ? ` width="${defaultWidth}"`
              : '';
        const attributes = `${width}${s ? ` style="${s}"` : ''}${hidden ? ' hidden="1"' : ''}`;
        if (!attributes) continue;
        const previous = runs.at(-1);
        if (previous?.max === min - 1 && previous.attributes === attributes) previous.max = max;
        else runs.push({ min, max, attributes });
    }
    const cols = runs.map(({ min, max, attributes }) => `<col min="${min + 1}" max="${max + 1}"${attributes}/>`);
    return cols.length > 0 ? `<cols>${cols.join('')}</cols>` : '';
}

const NO_LINE: Readonly<LineAttrs> = {};

// A merge of one cell merges nothing.
function mergesXml(sheet: Sheet): string {
    const refs = [...sheet.records('merge').values()].flatMap(({ rect }) =>
        rect[0] === rect[2] && rect[1] === rect[3] ? [] : [`<mergeCell ref="${rectToA1(rect)}"/>`],
    );
    return refs.length > 0 ? `<mergeCells count="${refs.length}">${refs.join('')}</mergeCells>` : '';
}

// A link is independent of its cell's value: a web address is an external relationship, a place in the workbook a
// location, labeled by the cell's text as Excel and Google label one. A sheet the workbook renamed is named as written;
// a `sheet` link to a name no sheet holds is a defined name's, as the import reads a location without a cell.
function linksXml(sheet: Sheet, context: WorksheetContext, relationships: Relationship[]): string {
    const items: string[] = [];
    for (const { row: r, column: c, link } of sheet.links(WHOLE_GRID)) {
        const { type, address } = link;
        const ref = toA1(r, c);
        const found = type === 'sheet' ? context.findSheet(address) : undefined;
        const sheetName = found && context.sheetName(found.id);
        const location =
            type === 'sheet'
                ? sheetName !== undefined
                    ? `${quoteSheetName(sheetName)}!A1`
                    : address
                : type === 'cellrange'
                  ? cellrangeLocation(address, context)
                  : undefined;
        const target = type === 'webpage' ? resolveWebLink(address) : null;
        // An address no editor opens, a script's among them, or a range that is none.
        if ((location === undefined && target === null) || items.length >= MAX_SHEET_LINKS) {
            context.lost('links-dropped');
            continue;
        }
        if (target !== null) {
            relationships.push({ type: `${R_NS}/hyperlink`, target: uriReference(target), external: true });
            items.push(`<hyperlink ref="${ref}" r:id="rId${relationships.length}"/>`);
        } else {
            const shown = sheet.text(r, c);
            items.push(
                `<hyperlink ref="${ref}" location="${escapeXml(location ?? '')}" display="${escapeXml(shown || address)}"/>`,
            );
        }
    }
    return items.length > 0 ? `<hyperlinks>${items.join('')}</hyperlinks>` : '';
}

// Stored as written in the editor or the file: a sheet's prefix, quoted or bare, and a cell or a range; a bare ref is the
// sheet's own.
function cellrangeLocation(address: string, context: WorksheetContext): string | undefined {
    const quoted = address.match(/^('(?:[^']|'')*')!(.+)$/);
    const bang = address.lastIndexOf('!');
    const ref = quoted ? quoted[2] : address.slice(bang + 1);
    const range = parseA1Range(ref);
    if (!range || range.sheet !== undefined) return undefined;
    if (!quoted && bang < 0) return `${quoteSheetName(context.name)}!${ref}`;
    return respelled(address, context);
}
