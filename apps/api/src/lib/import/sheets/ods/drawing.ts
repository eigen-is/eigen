// The charts of an ods sheet: the frames that hold one, over the grid or in a cell, each read into a chart record of its
// sheet. A chart's ranges may name any sheet, so the frames are placed once every sheet has its id.

import { ptToPx, pxToPt } from '@workspace/lib/docs/eigendoc';
import type { ChartRecord, SheetContent } from '@workspace/lib/sheets/ops';
import { generateKeyBetween } from '@workspace/lib/vector';
import type { XmlElement } from '../../../core/xml';
import type { Lost } from '../../../document/transform/protocol';
import { odfAttr, odfChild, odfWork, readLength } from '../../../odf/odf';
import type { ChartSource } from '../../../odf/odf-chart';
import { readOdfChart } from '../../../odf/odf-chart';
import type { OdfPackage } from '../../../odf/package';
import { floatingBox, linesLength } from '../floating';
import type { GridFrame } from '../grid';

// A frame that holds an object, and the cell its place counts from: its own, or the first for one over the grid.
export type ObjectFrame = { frame: XmlElement; row: number; column: number };

export type SheetObjects = { sheet: SheetContent; fields: GridFrame['fields']; frames: readonly ObjectFrame[] };

type DrawingContext = {
    object: OdfPackage['object'];
    data: ChartSource;
    // Throws past the output budget, which a chart's parts' text counts toward: enough charts refuse the workbook.
    charge(cells: number, text: number): void;
    lost: Lost;
};

const PT_PER_PX = pxToPt(1);

// A chart the reader can't place or draw is left out and counted, as is an object that is no chart.
export function placeCharts(sheets: readonly SheetObjects[], context: DrawingContext): void {
    let placed = 0;
    for (const { sheet, fields, frames } of sheets) {
        let index: string | null = null;
        for (const { frame, row, column } of frames.toSorted((a, b) => depthOf(a.frame) - depthOf(b.frame))) {
            const link = odfChild(frame, 'draw:object');
            const object = link && context.object(odfAttr(link, 'xlink:href'));
            if (object?.kind !== 'chart') {
                context.lost('objects-dropped');
                continue;
            }
            const width = lengthOf(frame, 'svg:width');
            const height = lengthOf(frame, 'svg:height');
            // The lines before each chart are gone through to place it.
            odfWork.charge(sheet.rows.length + sheet.columns.length);
            const chart = width > 0 && height > 0 ? readOdfChart(object, context.data, PT_PER_PX) : undefined;
            if (!chart || 'unsupported' in chart) {
                context.lost('charts-dropped');
                continue;
            }
            context.charge(
                0,
                Object.values(chart.parts).reduce((sum, text) => sum + text.length, 0),
            );
            if (chart.simplified) context.lost('charts-simplified');
            index = generateKeyBetween(index, null);
            const box = floatingBox({
                x: linesLength(sheet.columns, fields.defaultColWidth, column) + lengthOf(frame, 'svg:x'),
                y: linesLength(sheet.rows, fields.defaultRowHeight, row) + lengthOf(frame, 'svg:y'),
                width,
                height,
            });
            const record: ChartRecord = { index, ...box, ...chart.look, ...chart.parts };
            (sheet.records.chart ??= {})[`${sheet.id}/chart-${placed++}`] = record;
        }
    }
}

// The higher is drawn over the lower. One without a place in the stack is at its foot.
function depthOf(frame: XmlElement): number {
    return Number(odfAttr(frame, 'draw:z-index')) || 0;
}

// In px, 0 when the file states none.
function lengthOf(frame: XmlElement, name: 'svg:x' | 'svg:y' | 'svg:width' | 'svg:height'): number {
    return ptToPx(readLength(odfAttr(frame, name)) ?? 0);
}
