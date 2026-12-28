// The ods writer's drawings: a sheet's floating charts and pictures, each as a frame in the cell its corner lies in, which
// it moves with. The workbook writer adds the charts' objects and the pictures' files to the package.

import { readChartLook, readChartSpec } from '@workspace/lib/charts';
import { pxToPt } from '@workspace/lib/docs/eigendoc';
import { floatingOf, REFERENCE_COLUMN_COUNT, REFERENCE_ROW_COUNT, sheetFloatingBox } from '@workspace/lib/sheets';
import type { ChartRecord, ImageRecord } from '@workspace/lib/sheets/ops';
import type { Box } from '@workspace/lib/vector';
import { parseCrop } from '@workspace/lib/vector';
import type { Book, Sheet } from '@workspace/sheet/engine';
import { resolveRangeChartData } from '@workspace/sheet/engine';
import { naturalSize } from '../../../core/image-size';
import type { Lost } from '../../../document/transform/protocol';
import { boxAttributes, imagesXml, pictureLook } from '../../../odf/drawing';
import type { OdfPackageFile } from '../../../odf/package';
import { addChartObject } from '../../chart-object';
import type { PackageImages } from '../../export-image';
import { sheetAxis, trackAt } from '../cell-style';

// What every sheet's drawings share: the book its chart ranges read, the names its sheets are written under, the style
// their frames wear, the objects and the pictures of the package and the count of what the export loses.
type DrawingContext = {
    book: Book;
    sheetName: (id: string) => string | undefined;
    frameStyle: (properties?: string) => string;
    charts: OdfPackageFile[];
    pictures: PackageImages;
    lost: Lost;
};

// What a frame holds, the style it wears and the angle it turns by.
type Drawn = { content: string; style: string; angle: number };

// The frames by the cell each stands in, under row * REFERENCE_COLUMN_COUNT + column, bottom first. No frame names the
// cell it ends in, as LibreOffice would size it by that one.
export function framesOf(sheet: Sheet, context: DrawingContext): Map<number, string> {
    const frames = new Map<number, string>();
    const columns = sheetAxis(sheet, 'columns');
    const rows = sheetAxis(sheet, 'rows');
    for (const [z, item] of floatingOf(sheet.records('image'), sheet.records('chart')).entries()) {
        const box = sheetFloatingBox(item.object);
        const drawn = item.kind === 'image' ? pictureOf(item.object, box, context) : chartOf(item.object, box, context);
        if (!drawn) continue;
        const column = trackAt(columns, box.x, REFERENCE_COLUMN_COUNT - 1);
        const row = trackAt(rows, box.y, REFERENCE_ROW_COUNT - 1);
        const place = boxAttributes({
            x: pxToPt(box.x - column.start),
            y: pxToPt(box.y - row.start),
            width: pxToPt(box.width),
            height: pxToPt(box.height),
            angle: drawn.angle,
        });
        const cell = row.index * REFERENCE_COLUMN_COUNT + column.index;
        const frame = `<draw:frame draw:z-index="${z}" draw:style-name="${drawn.style}"${place}>${drawn.content}</draw:frame>`;
        frames.set(cell, `${frames.get(cell) ?? ''}${frame}`);
    }
    return frames;
}

function pictureOf(record: Readonly<ImageRecord>, { angle }: Box, context: DrawingContext): Drawn | undefined {
    const image = context.pictures.image(record.mediaName);
    if (!image) {
        context.lost('images-dropped');
        return undefined;
    }
    const flips = { flipH: record.flipH === 1, flipV: record.flipV === 1 };
    const crop = parseCrop(record.crop);
    // An SVG may state no size to measure its crop on.
    const natural = crop ? naturalSize(new Uint8Array(image.media.data)) : undefined;
    if (crop && !natural) context.lost('crops-dropped');
    const look = pictureLook({ angle, ...flips }, crop, natural);
    return {
        content: imagesXml([image.svgPart, image.part]),
        style: context.frameStyle(look.properties),
        angle: look.angle,
    };
}

// A frame turns no chart, so a turned one is written upright.
function chartOf(record: Readonly<ChartRecord>, box: Box, context: DrawingContext): Drawn | undefined {
    const { spec } = readChartSpec(record);
    const data = spec?.data.source === 'range' ? resolveRangeChartData(spec.data, context.book) : undefined;
    const content = addChartObject(
        context.charts,
        spec,
        {
            ranges: context.sheetName,
            shown: typeof data === 'object' ? data : undefined,
            look: readChartLook(record),
            frame: { width: box.width, height: box.height, ptPerPx: pxToPt(1) },
        },
        context.lost,
        { angle: box.angle, opacity: 100 },
    );
    return content ? { content, style: context.frameStyle(), angle: 0 } : undefined;
}
