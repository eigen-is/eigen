// A sheet of an ods around its rows: its tab, its view, its filter, its links and its columns, each run of them with its
// width, its hidden flag and the look its cells wear unless they name their own.

import { quoteSheetName, rangeToA1, toA1 } from '@workspace/formula/text';
import type { CellLink } from '@workspace/lib/sheets';
import {
    REFERENCE_COLUMN_COUNT,
    REFERENCE_ROW_COUNT,
    sheetDefaultColWidth,
    sheetDefaultRowHeight,
} from '@workspace/lib/sheets';
import { WHOLE_GRID } from '@workspace/lib/sheets/rect';
import { resolveWebLink } from '@workspace/lib/validation';
import { escapeXml } from '@workspace/lib/xml';
import type { Sheet } from '@workspace/sheet/engine';
import type { Settings } from '../../../odf/package';
import { filterArea } from '../book';
import { trackLength } from '../cell-style';
import type { LookLayout } from '../looks';
import { lookLayout } from '../looks';
import type { GridContext } from './cells';
import { lineAttributes, repeated, rowsXml, rulesOver, spanWalk } from './cells';
import { PLAIN } from './styles';

// `formats` is the list of the sheet's conditional formats.
export type WorksheetContext = GridContext & { name: string; isShown: boolean; formats: string };

export function* worksheetXml(sheet: Sheet, context: WorksheetContext): Generator<string> {
    const layout = lookLayout(sheet);
    const style = context.styles.table(context.isShown, sheet.fields.color);
    yield `<table:table table:name="${escapeXml(context.name)}" table:style-name="${style}">${columnsXml(sheet, layout, context)}`;
    yield* rowsXml(sheet, layout, context);
    yield `${context.formats}</table:table>`;
}

// How LibreOffice shows a sheet as it opens the file: without its grid, and with the rows and columns that stay in place.
// The part below them states the first row it shows, or it would show the frozen ones again.
export function viewSettings({ fields }: Sheet): Settings {
    const rows = Math.min(fields.frozenRows ?? 0, REFERENCE_ROW_COUNT - 1);
    const columns = Math.min(fields.frozenColumns ?? 0, REFERENCE_COLUMN_COUNT - 1);
    return {
        ...(columns > 0 && { HorizontalSplitMode: FROZEN, HorizontalSplitPosition: columns, PositionRight: columns }),
        ...(rows > 0 && { VerticalSplitMode: FROZEN, VerticalSplitPosition: rows, PositionBottom: rows }),
        // The part the cursor is in: 1 is at the right, 2 at the bottom.
        ...(rows + columns > 0 && { ActiveSplitRange: (columns > 0 ? 1 : 0) + (rows > 0 ? 2 : 0) }),
        ShowGrid: fields.grid !== 0,
    };
}

const FROZEN = 2;

// The filters of the sheets, each under the name LibreOffice gives a filter that has none of its own.
export function filtersXml(sheets: readonly Sheet[], names: readonly string[]): string {
    const ranges = sheets.flatMap((sheet, index) => {
        const area = filterArea(sheet);
        if (!area) return [];
        const [top, left, bottom, right] = area;
        const name = quoteSheetName(names[index]);
        const address = `${name}.${toA1(top, left)}:${name}.${toA1(bottom, right)}`;
        return `<table:database-range table:name="__Anonymous_Sheet_DB__${index}" table:target-range-address="${escapeXml(address)}" table:display-filter-buttons="true"/>`;
    });
    return ranges.length > 0 ? `<table:database-ranges>${ranges.join('')}</table:database-ranges>` : '';
}

// The targets of a sheet's links by the key of their cell. An address no editor opens, a script's among them, and a
// sheet that is gone are left out. One to a sheet goes to its first cell, as an xlsx's does.
export function linkTargets(sheet: Sheet, { sheetName, lost }: Pick<GridContext, 'sheetName' | 'lost'>) {
    const targets = new Map<number, string>();
    for (const { row, column, link } of sheet.links(WHOLE_GRID)) {
        const target = link.type === 'webpage' ? resolveWebLink(link.address) : locationOf(link, sheetName);
        if (target) targets.set(row * REFERENCE_COLUMN_COUNT + column, target);
        else lost('links-dropped');
    }
    return targets;
}

function locationOf(
    link: Exclude<CellLink, { type: 'webpage' }>,
    sheetName: GridContext['sheetName'],
): string | undefined {
    const name = sheetName(link.type === 'sheet' ? link.sheet : link.ref.sheet);
    if (name === undefined) return undefined;
    const [top, left, bottom, right] = link.type === 'sheet' ? [0, 0, 0, 0] : link.ref.rect;
    return `#${quoteSheetName(name)}.${rangeToA1({ row: [top, bottom], column: [left, right] })}`;
}

// Every style the sheet will name, asked for before the first sheet is written.
export function collectStyles(sheet: Sheet, context: WorksheetContext): void {
    const { styles, isShown, multiline, rich, anchors, rules } = context;
    styles.table(isShown, sheet.fields.color);
    for (const { look } of sheet.lookSpans(WHOLE_GRID)) styles.cell(look);
    for (const [[top, bottom], columns] of rules)
        for (const [[left, right], { maps }] of columns)
            if (maps)
                for (const { look } of sheet.lookSpans([top, left, bottom, right])) styles.cell(look, false, maps);
    const widths = sheet.lines('columns').map(([, { size }]) => trackLength(size));
    const defaultWidth = sheetDefaultColWidth(sheet.fields);
    for (const width of [undefined, ...widths]) styles.column(width ?? defaultWidth);
    const defaultHeight = sheetDefaultRowHeight(sheet.fields);
    const rows = sheet.lines('rows').map(([, line]) => line);
    for (const line of [{}, ...rows]) lineAttributes(line, defaultHeight, false, styles);
    if (multiline.size > 0) styles.row(defaultHeight, true);
    const own = [...new Set([...anchors.keys(), ...multiline])].sort((a, b) => a - b);
    for (const [key, held] of rulesOver(rules, own))
        styles.cell(anchors.get(key) ?? sheet.look(...placeOf(key)), multiline.has(key), held?.maps);
    for (const key of rich) {
        const [row, column] = placeOf(key);
        const look = sheet.look(row, column);
        for (const run of sheet.content(row, column)?.s ?? []) styles.run(run, look);
    }
}

// The row and column a key stands for.
function placeOf(key: number): [row: number, column: number] {
    return [Math.floor(key / REFERENCE_COLUMN_COUNT), key % REFERENCE_COLUMN_COUNT];
}

function columnsXml(sheet: Sheet, layout: LookLayout, { styles }: GridContext): string {
    const lineAt = spanWalk(sheet.lines('columns'));
    const lookAt = spanWalk(layout.columns.map(({ first, last, look }) => [[first, last], look]));
    const defaultWidth = sheetDefaultColWidth(sheet.fields);
    let xml = '';
    for (let column = 0; column < REFERENCE_COLUMN_COUNT; ) {
        const line = lineAt(column);
        const look = lookAt(column);
        const last = Math.min(line.last, look.last, REFERENCE_COLUMN_COUNT - 1);
        const attributes = [
            ` table:style-name="${styles.column(trackLength(line.held?.size) ?? defaultWidth)}"`,
            repeated('columns', last - column + 1),
            line.held?.hidden ? ' table:visibility="collapse"' : '',
            ` table:default-cell-style-name="${look.held ? styles.cell(look.held) : PLAIN}"`,
        ];
        xml += `<table:table-column${attributes.join('')}/>`;
        column = last + 1;
    }
    return xml;
}
