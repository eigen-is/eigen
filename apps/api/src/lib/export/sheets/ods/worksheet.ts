// A sheet of an ods around its rows: its name, whether it shows, and its columns, each run of them with its width, its
// hidden flag and the look its cells wear unless they name their own.

import { REFERENCE_COLUMN_COUNT, sheetDefaultColWidth, sheetDefaultRowHeight } from '@workspace/lib/sheets';
import { WHOLE_GRID } from '@workspace/lib/sheets/rect';
import { escapeXml } from '@workspace/lib/xml';
import type { Sheet } from '@workspace/sheet/engine';
import { trackLength } from '../cell-style';
import type { LookLayout } from '../looks';
import { lookLayout } from '../looks';
import type { GridContext } from './cells';
import { lineAttributes, repeated, rowsXml, spanWalk } from './cells';
import { PLAIN } from './styles';

export type WorksheetContext = GridContext & { name: string; isShown: boolean };

export function* worksheetXml(sheet: Sheet, context: WorksheetContext): Generator<string> {
    const layout = lookLayout(sheet);
    const style = context.styles.table(context.isShown);
    yield `<table:table table:name="${escapeXml(context.name)}" table:style-name="${style}">${columnsXml(sheet, layout, context)}`;
    yield* rowsXml(sheet, layout, context);
    yield '</table:table>';
}

// Every style the sheet will name, asked for before the first sheet is written.
export function collectStyles(sheet: Sheet, { styles, isShown, multiline, anchors }: WorksheetContext): void {
    styles.table(isShown);
    for (const { look } of sheet.lookSpans(WHOLE_GRID)) styles.cell(look);
    const widths = sheet.lines('columns').map(([, { size }]) => trackLength(size));
    const defaultWidth = sheetDefaultColWidth(sheet.fields);
    for (const width of [undefined, ...widths]) styles.column(width ?? defaultWidth);
    const defaultHeight = sheetDefaultRowHeight(sheet.fields);
    const rows = sheet.lines('rows').map(([, line]) => line);
    for (const line of [{}, ...rows]) lineAttributes(line, defaultHeight, false, styles);
    if (multiline.size > 0) styles.row(defaultHeight, true);
    for (const [key, look] of anchors) styles.cell(look, multiline.has(key));
    for (const key of multiline) {
        if (anchors.has(key)) continue;
        styles.cell(sheet.look(Math.floor(key / REFERENCE_COLUMN_COUNT), key % REFERENCE_COLUMN_COUNT), true);
    }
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
