// The ods writer's drawings: a sheet's floating charts, each as a frame in the cell its corner lies in, which it moves
// with. Excel for the web draws a chart there and none that a sheet holds beside its cells. The workbook writer adds the
// charts' objects to the package. Pictures are not written yet.

import { readChartLook, readChartSpec } from '@workspace/lib/charts';
import { pxToPt } from '@workspace/lib/docs/eigendoc';
import { floatingOf, REFERENCE_COLUMN_COUNT, REFERENCE_ROW_COUNT, sheetFloatingBox } from '@workspace/lib/sheets';
import type { Book, Sheet } from '@workspace/sheet/engine';
import { resolveRangeChartData } from '@workspace/sheet/engine';
import type { Lost } from '../../../document/transform/protocol';
import { boxAttributes } from '../../../odf/drawing';
import type { OdfPackageFile } from '../../../odf/package';
import { addChartObject } from '../../chart-object';
import { sheetAxis, trackAt } from '../cell-style';

// What every sheet's drawings share: the book its chart ranges read, the names its sheets are written under, the style
// their frames wear, the objects of the package and the count of what the export loses.
type DrawingContext = {
    book: Book;
    sheetName: (id: string) => string | undefined;
    frameStyle: () => string;
    charts: OdfPackageFile[];
    lost: Lost;
};

// The frames by the cell each stands in, under row * REFERENCE_COLUMN_COUNT + column, bottom first. A frame turns no
// chart, so a turned one is written upright.
export function framesOf(sheet: Sheet, context: DrawingContext): Map<number, string> {
    const { book, sheetName, frameStyle, charts, lost } = context;
    const frames = new Map<number, string>();
    const columns = sheetAxis(sheet, 'columns');
    const rows = sheetAxis(sheet, 'rows');
    for (const [z, item] of floatingOf(sheet.records('image'), sheet.records('chart')).entries()) {
        if (item.kind === 'image') continue;
        const box = sheetFloatingBox(item.object);
        const { spec } = readChartSpec(item.object);
        const data = spec?.data.source === 'range' ? resolveRangeChartData(spec.data, book) : undefined;
        const object = addChartObject(
            charts,
            spec,
            {
                ranges: sheetName,
                shown: typeof data === 'object' ? data : undefined,
                look: readChartLook(item.object),
                frame: { width: box.width, height: box.height, ptPerPx: pxToPt(1) },
            },
            lost,
            { angle: box.angle, opacity: 100 },
        );
        if (!object) continue;
        const column = trackAt(columns, box.x, REFERENCE_COLUMN_COUNT - 1);
        const row = trackAt(rows, box.y, REFERENCE_ROW_COUNT - 1);
        const place = boxAttributes({
            x: pxToPt(box.x - column.start),
            y: pxToPt(box.y - row.start),
            width: pxToPt(box.width),
            height: pxToPt(box.height),
            angle: 0,
        });
        const cell = row.index * REFERENCE_COLUMN_COUNT + column.index;
        const frame = `<draw:frame draw:z-index="${z}" draw:style-name="${frameStyle()}"${place}>${object}</draw:frame>`;
        frames.set(cell, `${frames.get(cell) ?? ''}${frame}`);
    }
    return frames;
}
