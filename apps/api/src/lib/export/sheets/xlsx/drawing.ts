// The xlsx writer's drawings: a sheet's floating charts and pictures as one drawing part, each a two-cell anchor over
// the cells its box covers. A chart becomes its own chart part and a picture its media. The workbook writer adds them
// to the package beside the sheet.

import { readChartLook, readChartSpec } from '@workspace/lib/charts';
import type { FloatingRecordItem } from '@workspace/lib/sheets';
import {
    floatingOf,
    REFERENCE_COLUMN_COUNT,
    REFERENCE_ROW_COUNT,
    sheetDefaultColWidth,
    sheetDefaultRowHeight,
    sheetFloatingBox,
} from '@workspace/lib/sheets';
import type { Book, Sheet } from '@workspace/sheet/engine';
import { resolveRangeChartData } from '@workspace/sheet/engine';
import type { Lost } from '../../../document/transform/protocol';
import { anchoredBox, blipXml, drawingAngle } from '../../../ooxml/drawingml';
import { A_NS, EMU_PER_PX, pxToEmu, R_NS, XDR_NS } from '../../../ooxml/ooxml';
import { chartGraphicXml } from '../../../ooxml/ooxml-chart-writer';
import type { PackagePart } from '../../../ooxml/opc';
import { partRelationships, relationshipsXml, relsPathOf } from '../../../ooxml/opc';
import { DRAWING_CONTENT_TYPE } from '../../../ooxml/spreadsheetml';
import type { OfficeImages } from '../../export-image';
import { addOfficeChart, officeCharts } from '../../office-chart';

// A sheet's floating charts and pictures as its drawing part: the path its <drawing> relationship targets, and the parts
// the drawing adds to the package (itself, its relationships and its charts).
type SheetDrawing = { path: string; parts: PackagePart[] };

// Each chart and picture is a two-cell anchor over the cells its box covers, in paint order, so the import lands it on
// the same pixels. A chart's ranges name the workbook's sheets by the names they are written under, and `number` names
// the sheet's drawing and chart parts. Excel turns no chart, so a turned one is written upright. A picture keeps its
// turn. A picture whose media the transform has no raster for is left out and counted. Undefined when the sheet floats
// nothing.
export function drawingOf(
    sheet: Sheet,
    number: number,
    book: Book,
    pictures: OfficeImages,
    lost: Lost,
): SheetDrawing | undefined {
    const ranges = (sheetId: string) => book.sheet(sheetId)?.fields.name;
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
            anchors.push(anchorXml(sheet, placed, pictureXml(placed, id, blip)));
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
                ranges,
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

type Placed = { x: number; y: number; width: number; height: number; angle: number };

// Where Excel places a floating object: its box, and for a picture turned sideways the box turned a quarter, as Excel
// and LibreOffice read it (anchoredBox), held to the grid.
function placedBox(object: FloatingRecordItem['object']): Placed {
    const box = sheetFloatingBox(object);
    const { x, y, width, height } = anchoredBox(box, box.angle);
    return { x: Math.max(0, x), y: Math.max(0, y), width, height, angle: box.angle };
}

// Moves with its cells and keeps its size, as Eigen's floating objects do.
function anchorXml(sheet: Sheet, { x, y, width, height }: Placed, content: string): string {
    const corner = (tag: string, left: number, top: number) => {
        const column = trackAt(sheet, 'columns', left);
        const row = trackAt(sheet, 'rows', top);
        return `<xdr:${tag}><xdr:col>${column.index}</xdr:col><xdr:colOff>${pxToEmu(column.offsetPx)}</xdr:colOff><xdr:row>${row.index}</xdr:row><xdr:rowOff>${pxToEmu(row.offsetPx)}</xdr:rowOff></xdr:${tag}>`;
    };
    return `<xdr:twoCellAnchor editAs="oneCell">${corner('from', x, y)}${corner('to', x + width, y + height)}${content}<xdr:clientData/></xdr:twoCellAnchor>`;
}

// The row or column a pixel falls in, and how far into it, walking the runs of lines that hold a key between the
// default ones. A hidden line takes no pixel. Past the grid's end, the last line.
function trackAt(sheet: Sheet, axis: 'rows' | 'columns', px: number): { index: number; offsetPx: number } {
    const [fallback, count] =
        axis === 'columns'
            ? [sheetDefaultColWidth(sheet.fields), REFERENCE_COLUMN_COUNT]
            : [sheetDefaultRowHeight(sheet.fields), REFERENCE_ROW_COUNT];
    let start = 0;
    let next = 0;
    const within = (first: number, lines: number, length: number) => {
        const index = Math.min(Math.floor((px - start) / length), lines - 1);
        return { index: first + index, offsetPx: px - start - index * length };
    };
    for (const [[first, last], { size, hidden }] of sheet.lines(axis)) {
        if (px < start + (first - next) * fallback) return within(next, first - next, fallback);
        start += (first - next) * fallback;
        const length = hidden ? 0 : (size ?? fallback);
        if (px < start + (last - first + 1) * length) return within(first, last - first + 1, length);
        start += (last - first + 1) * length;
        next = last + 1;
    }
    return within(next, count - next, fallback);
}

function chartFrameXml(id: number, rId: string): string {
    return [
        `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${id}" name="Chart ${id - 1}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>`,
        '<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>',
        `${chartGraphicXml(rId)}</xdr:graphicFrame>`,
    ].join('');
}

// Stretched over its box, as the editor draws it, and turned clockwise as Eigen turns it, in 60,000ths of a degree. The
// transform states the anchor's box, which LibreOffice sizes the picture by.
function pictureXml({ x, y, width, height, angle }: Placed, id: number, blip: string): string {
    const rot = drawingAngle(angle);
    return [
        `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${id}" name="Picture ${id - 1}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>`,
        `<xdr:blipFill>${blip}<a:stretch><a:fillRect/></a:stretch></xdr:blipFill>`,
        `<xdr:spPr><a:xfrm${rot ? ` rot="${rot}"` : ''}><a:off x="${pxToEmu(x)}" y="${pxToEmu(y)}"/><a:ext cx="${pxToEmu(width)}" cy="${pxToEmu(height)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic>`,
    ].join('');
}
