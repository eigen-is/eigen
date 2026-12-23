// The xlsx writer's drawings: a sheet's floating charts and pictures as one drawing part, each a two-cell anchor over
// the cells its box covers. A chart becomes its own chart part and a picture its media. The workbook writer adds them
// to the package beside the sheet.

import { readChartLook, readChartSpec } from '@workspace/lib/charts';
import type { FloatingRecordItem } from '@workspace/lib/sheets';
import { floatingOf, REFERENCE_COLUMN_COUNT, REFERENCE_ROW_COUNT, sheetFloatingBox } from '@workspace/lib/sheets';
import type { ImageRecord } from '@workspace/lib/sheets/ops';
import { parseCrop } from '@workspace/lib/vector';
import type { Book, Sheet } from '@workspace/sheet/engine';
import { resolveRangeChartData } from '@workspace/sheet/engine';
import type { Lost } from '../../../document/transform/protocol';
import { anchoredBox, blipXml, cropXml, drawingAngle } from '../../../ooxml/drawingml';
import { A_NS, EMU_PER_PX, pxToEmu, R_NS, XDR_NS } from '../../../ooxml/ooxml';
import { chartGraphicXml } from '../../../ooxml/ooxml-chart-writer';
import type { PackagePart } from '../../../ooxml/opc';
import { partRelationships, relationshipsXml, relsPathOf } from '../../../ooxml/opc';
import { DRAWING_CONTENT_TYPE } from '../../../ooxml/spreadsheetml';
import type { OfficeImages } from '../../export-image';
import { addOfficeChart, officeCharts } from '../../office-chart';
import { sheetAxis, trackAt } from '../cell-style';

// A sheet's floating charts and pictures as its drawing part: the path its <drawing> relationship targets, and the parts
// the drawing adds to the package (itself, its relationships and its charts).
type SheetDrawing = { path: string; parts: PackagePart[] };

// What every sheet's drawing shares: the book its chart ranges read, the names its sheets are written under, the
// package's pictures and the count of what the export loses.
type DrawingContext = {
    book: Book;
    sheetName: (id: string) => string | undefined;
    pictures: OfficeImages;
    lost: Lost;
};

// Each chart and picture is a two-cell anchor over the cells its box covers, in paint order, so the import lands it on
// the same pixels. `number` names the sheet's drawing and chart parts. Excel turns no chart, so a turned one is written
// upright; a picture keeps its turn. A picture whose media the transform has no raster for is left out and counted.
// Undefined when the sheet floats nothing.
export function drawingOf(
    sheet: Sheet,
    number: number,
    { book, sheetName, pictures, lost }: DrawingContext,
): SheetDrawing | undefined {
    const anchors: string[] = [];
    const { relationships, relate } = partRelationships();
    const charts = officeCharts('xl', `chart${number}_`);
    for (const item of floatingOf(sheet.records('image'), sheet.records('chart'))) {
        // Excel numbers a drawing's shapes from 2.
        const id = anchors.length + 2;
        if (item.kind === 'image') {
            const { mediaName } = item.object;
            const image = pictures.image(mediaName);
            if (!image) {
                lost('images-dropped');
                continue;
            }
            const svg = image.svgPart && relate('image', `../media/${image.svgPart}`);
            const blip = blipXml(relate('image', `../media/${image.part}`), svg);
            const placed = placedBox(item.object);
            anchors.push(anchorXml(sheet, placed, pictureXml(placed, item.object, id, blip)));
            continue;
        }
        const chart = item.object;
        const { spec } = readChartSpec(chart);
        const data = spec?.data.source === 'range' ? resolveRangeChartData(spec.data, book) : undefined;
        const placed = placedBox({ ...chart, angle: 0 });
        const rId = addOfficeChart(
            charts,
            spec,
            {
                ranges: sheetName,
                cache: typeof data === 'object' ? data : undefined,
                look: readChartLook(chart),
                frame: { width: placed.width, height: placed.height, emuPerPx: EMU_PER_PX },
            },
            { target: '../charts/', relate, lost, layer: { angle: sheetFloatingBox(chart).angle, opacity: 100 } },
        );
        if (rId) anchors.push(anchorXml(sheet, placed, chartFrameXml(id, rId)));
    }
    if (anchors.length === 0) return undefined;
    const path = `xl/drawings/drawing${number}.xml`;
    const drawing = `<xdr:wsDr xmlns:xdr="${XDR_NS}" xmlns:a="${A_NS}" xmlns:r="${R_NS}">${anchors.join('')}</xdr:wsDr>`;
    return {
        path,
        parts: [
            [path, drawing, DRAWING_CONTENT_TYPE],
            [relsPathOf(path), relationshipsXml(relationships)],
            ...charts.parts,
        ],
    };
}

type PlacedBox = { x: number; y: number; width: number; height: number; angle: number };

// Where Excel places a floating object: its box, and for a picture turned sideways the box turned a quarter, as Excel
// and LibreOffice read it (anchoredBox), held to the grid.
function placedBox(object: FloatingRecordItem['object']): PlacedBox {
    const box = sheetFloatingBox(object);
    const { x, y, width, height } = anchoredBox(box, box.angle);
    return { x: Math.max(0, x), y: Math.max(0, y), width, height, angle: box.angle };
}

// Moves with its cells and keeps its size, as Eigen's floating objects do.
function anchorXml(sheet: Sheet, { x, y, width, height }: PlacedBox, content: string): string {
    const columns = sheetAxis(sheet, 'columns');
    const rows = sheetAxis(sheet, 'rows');
    const corner = (tag: string, left: number, top: number) => {
        const column = trackAt(columns, left, REFERENCE_COLUMN_COUNT - 1);
        const row = trackAt(rows, top, REFERENCE_ROW_COUNT - 1);
        return `<xdr:${tag}><xdr:col>${column.index}</xdr:col><xdr:colOff>${pxToEmu(left - column.start)}</xdr:colOff><xdr:row>${row.index}</xdr:row><xdr:rowOff>${pxToEmu(top - row.start)}</xdr:rowOff></xdr:${tag}>`;
    };
    return `<xdr:twoCellAnchor editAs="oneCell">${corner('from', x, y)}${corner('to', x + width, y + height)}${content}<xdr:clientData/></xdr:twoCellAnchor>`;
}

function chartFrameXml(id: number, rId: string): string {
    return [
        `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${id}" name="Chart ${id - 1}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>`,
        '<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>',
        `${chartGraphicXml(rId)}</xdr:graphicFrame>`,
    ].join('');
}

// The part its crop shows, stretched over its box as the editor draws it. Office mirrors and then turns it clockwise, as
// Eigen does. The transform states the anchor's box, which LibreOffice sizes the picture by.
function pictureXml(
    { x, y, width, height, angle }: PlacedBox,
    { crop, flipH, flipV }: Readonly<ImageRecord>,
    id: number,
    blip: string,
): string {
    const rot = drawingAngle(angle);
    const turns = `${rot ? ` rot="${rot}"` : ''}${flipH ? ' flipH="1"' : ''}${flipV ? ' flipV="1"' : ''}`;
    return [
        `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${id}" name="Picture ${id - 1}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>`,
        `<xdr:blipFill>${blip}${cropXml(parseCrop(crop))}<a:stretch><a:fillRect/></a:stretch></xdr:blipFill>`,
        `<xdr:spPr><a:xfrm${turns}><a:off x="${pxToEmu(x)}" y="${pxToEmu(y)}"/><a:ext cx="${pxToEmu(width)}" cy="${pxToEmu(height)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic>`,
    ].join('');
}
