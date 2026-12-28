// The charts of an ods sheet: the frames that hold one, over the grid or in a cell, each read into a chart record of its
// sheet. A chart's ranges may name any sheet, so the frames are placed once every sheet has its id.

import { exceedsChartSpecBytes, newChartSpecParts } from '@workspace/lib/charts';
import { ptToPx, pxToPt } from '@workspace/lib/docs/eigendoc';
import type { ChartRecord, SheetContent } from '@workspace/lib/sheets/ops';
import { generateKeyBetween } from '@workspace/lib/vector';
import type { ChartPartRead } from '../../../charts/file-chart';
import type { Budget } from '../../../core/budget';
import type { XmlElement } from '../../../core/xml';
import type { Lost } from '../../../document/transform/protocol';
import { odfAttr, odfChild, readLength } from '../../../odf/odf';
import type { OdfChart, OdfCharts } from '../../../odf/odf-chart';
import { readChart, readChartLook } from '../../../odf/odf-chart';
import { floatingBox, linesLength } from '../floating';
import type { GridFrame } from '../grid';

// A frame that holds an object, and the cell its place counts from: its own, or the first for one over the grid.
export type ObjectFrame = { frame: XmlElement; row: number; column: number };

export type SheetObjects = { sheet: SheetContent; fields: GridFrame['fields']; frames: readonly ObjectFrame[] };

type DrawingContext = {
    charts: OdfCharts;
    // A sheet's id by the name the file writes.
    sheetId(name: string): string | undefined;
    // A chart's cost and the lines before it, charged only when the budget left covers them, else it is left out.
    spend(count: number): boolean;
    // Throws past the output budget, which a chart's parts' text counts toward: enough charts refuse the workbook.
    charge(cells: number, text: number): void;
    spaces: Budget;
    lost: Lost;
};

const PT_PER_PX = pxToPt(1);

// A chart the reader can't place or draw is left out and counted, as is an object that is no chart. An object is read
// once however many frames show it.
export function placeCharts(sheets: readonly SheetObjects[], context: DrawingContext): void {
    const reads = new Map<OdfChart, ChartPartRead | undefined>();
    let placed = 0;
    for (const { sheet, fields, frames } of sheets) {
        let index: string | null = null;
        for (const { frame, row, column } of frames.toSorted((a, b) => depthOf(a.frame) - depthOf(b.frame))) {
            const object = odfChild(frame, 'draw:object');
            const href = object && odfAttr(object, 'xlink:href');
            if (!context.charts.isChart(href)) {
                context.lost('objects-dropped');
                continue;
            }
            const chart = context.charts.open(href);
            const width = lengthOf(frame, 'svg:width');
            const height = lengthOf(frame, 'svg:height');
            const cost = (chart?.cost ?? 0) + sheet.rows.length + sheet.columns.length;
            const read = chart && width > 0 && height > 0 && context.spend(cost) ? chartOf(chart) : undefined;
            if (!chart || !read) {
                context.lost('charts-dropped');
                continue;
            }
            context.charge(
                0,
                Object.values(read.parts).reduce((sum, text) => sum + text.length, 0),
            );
            if (read.simplified) context.lost('charts-simplified');
            index = generateKeyBetween(index, null);
            const box = floatingBox({
                x: linesLength(sheet.columns, fields.defaultColWidth, column) + lengthOf(frame, 'svg:x'),
                y: linesLength(sheet.rows, fields.defaultRowHeight, row) + lengthOf(frame, 'svg:y'),
                width,
                height,
            });
            const record: ChartRecord = { index, ...box, ...readChartLook(chart, PT_PER_PX), ...read.parts };
            (sheet.records.chart ??= {})[`${sheet.id}/chart-${placed++}`] = record;
        }
    }

    // By the cells it names, else by the table it keeps; none when the reader can't draw it or it is too large to store.
    function chartOf(chart: OdfChart): ChartPartRead | undefined {
        if (reads.has(chart)) return reads.get(chart);
        const read = readChart(chart, {
            data: { ranges: context.sheetId },
            ptPerPx: PT_PER_PX,
            spaces: context.spaces,
        });
        const known = 'spec' in read && { parts: newChartSpecParts(read.spec), simplified: read.simplified };
        const part = known && !exceedsChartSpecBytes(known.parts) ? known : undefined;
        reads.set(chart, part);
        return part;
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
