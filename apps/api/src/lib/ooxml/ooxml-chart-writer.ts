// Writes a ChartSpec as a DrawingML chart part, the c:chartSpace that xlsx, docx and pptx files share, for the Office
// exports. It is the mirror of readChart and readChartPartLook, which read the part back as the same spec and look.
// Office draws what Eigen draws: an automatic color is written as the palette's color at its place, and the look as
// the part's shape and text properties, at the sizes Eigen gives the chart's box. A docx's or pptx's inline numbers go
// as refs into a workbook embedded beside the part, laid out as desktop Office lays one out, for its Edit Data.

import { quoteSheetName, rangeToA1 } from '@workspace/formula/text';
import { gradientStops } from '@workspace/lib/background';
import {
    BAR_GROUP_WIDTH,
    CHART_TITLE_SCALE,
    chartColor,
    chartFontSize,
    chartGridlines,
    chartLegendPosition,
    chartMarkers,
    chartPlacement,
    chartPointColor,
    chartSeriesAxis,
    chartSeriesGroups,
    chartSeriesStyle,
    chartSeriesType,
    chartStacking,
    GRIDLINE_OPACITY,
    isHorizontalChart,
    isPercentAxis,
} from '@workspace/lib/charts';
import type { InputContent, Op, Placed, Rect } from '@workspace/lib/sheets/ops';
import type {
    CellRangeRef,
    ChartData,
    ChartLook,
    ChartSpec,
    ChartType,
    ChartValueAxisId,
    InlineChartSeries,
    LegendPosition,
    RangeChartData,
    RangeChartSeries,
} from '@workspace/lib/types/chart';
import { CHART_VALUE_AXIS_IDS } from '@workspace/lib/types/chart';
import { isBordered, isTransparentFill, parseFill, TRANSPARENT_COLOR } from '@workspace/lib/vector';
import { escapeXml, stripNonXmlChars } from '@workspace/lib/xml';
import type { Book } from '@workspace/sheet/engine';
import { BLANK_SHEET_ID, engineBook, loadBook } from '@workspace/sheet/engine';
import { clampTextSize, DEGREE, solidFillXml } from './drawingml';
import { A_NS, C_NS, EMU_PER_POINT, R_NS } from './ooxml';
import {
    hasColumnsOnBothAxes,
    LEGEND_BY_POSITION,
    PLACEMENT_BY_CROSS_BETWEEN,
    STACKING_BY_GROUPING,
} from './ooxml-chart';

// The chart's own box in px, which Eigen lays it out in, and how many EMU one of those px is in the file. Text sizes
// and line widths scale by it, so a chart drawn smaller or larger than its box keeps Eigen's proportions.
type ChartFrame = { width: number; height: number; emuPerPx: number };

export type ChartWriteOptions = {
    // The name the workbook writes a range's sheet under. A ref to a sheet it doesn't name is written as #REF!. Inline
    // data names no sheet.
    ranges?: (sheetId: string) => string | undefined;
    // What range data's cells show (resolveRangeChartData), with a series for each that has values. It becomes the
    // refs' caches, which Excel shows until it recalculates. Without it the refs are written without caches.
    cache?: ChartData;
    look: ChartLook;
    frame: ChartFrame;
    // For a docx or a pptx: the r:id of the part's relationship to the workbook that holds its inline data. The refs
    // name that workbook's cells, each with its cache. Without it inline data is written as literals.
    workbook?: string;
};

type Ranges = NonNullable<ChartWriteOptions['ranges']>;

// The fixed c:axId of each value axis, and of the category axes: x, which the chart's first value axis crosses, and the
// hidden one a second value axis crosses, as Office pairs them.
const VALUE_AXIS: Record<ChartValueAxisId, number> = { y: 2, y2: 4 };
const CATEGORY_AXIS = 1;
const HIDDEN_CATEGORY_AXIS = 3;

// ST_GapAmount's largest gap, in percent of a bar's width.
const MAX_GAP_WIDTH = 500;

// A 100% stack's value axis runs from 0 to 1, so Excel labels it in this whatever the values' format.
const PERCENT_AXIS_FORMAT = '0%';

// The reader's tables turned around. Where two spellings read the same, the reader's first is the one written:
// clustered rather than standard, r rather than tr.
const GROUPING_BY_STACKING = turned(STACKING_BY_GROUPING);
const POSITION_BY_LEGEND = turned(LEGEND_BY_POSITION);
const CROSS_BETWEEN_BY_PLACEMENT = turned(PLACEMENT_BY_CROSS_BETWEEN);

// A frame's graphic, showing the chart part its relationship names. c:chart declares its own prefixes, as Office
// writes it, so no host part has to.
export function chartGraphicXml(rId: string): string {
    return `<a:graphic><a:graphicData uri="${C_NS}"><c:chart xmlns:c="${C_NS}" xmlns:r="${R_NS}" r:id="${rId}"/></a:graphicData></a:graphic>`;
}

// Whether the part draws the look plainer than Eigen does: a sketch, hatch, dash or gradient goes plain. A host whose
// frame turns or fades the chart passes that as `layer`, since no chart part carries either.
export function chartLookSimplified(look: ChartLook, layer?: { angle: number; opacity: number }): boolean {
    const background = parseFill(look.fill);
    return (
        look.roughness > 0 ||
        look.axisStyle !== 'solid' ||
        (look.strokeStyle !== 'solid' && isBordered(look)) ||
        (look.seriesFillStyle !== 'solid' && look.seriesFillStyle !== 'none') ||
        background.type === 'gradient' ||
        (background.style !== 'solid' && !isTransparentFill(background)) ||
        (layer !== undefined && (layer.angle !== 0 || layer.opacity !== 100))
    );
}

// Whether Office draws the chart's values differently, or the reader reads them back so: columns on both value axes,
// which Office draws over each other, or every series on the second one, which comes back on the first.
export function chartAxesSimplified(spec: ChartSpec): boolean {
    return hasColumnsOnBothAxes(spec) || writtenAxes(spec)[0] === 'y2';
}

export function writeChart(
    spec: ChartSpec,
    { ranges = () => undefined, cache, look, frame, workbook }: ChartWriteOptions,
): string {
    const sizes = textSizes(frame);
    const emu = (px: number) => Math.round(px * frame.emuPerPx);
    const text = textProperties(look.color, spec.chart.fontFamily, sizes.text);
    const embedded = workbook !== undefined && spec.data.source === 'inline';
    const marks = { width: emu(look.seriesStrokeWidth), style: look.seriesFillStyle };
    const series = seriesXml(spec, marks, sourcesOf(spec, ranges, cache, embedded), emu);
    const plot =
        spec.chart.type === 'pie'
            ? `<c:pieChart><c:varyColors val="1"/>${series.join('')}<c:firstSliceAng val="0"/></c:pieChart>`
            : `${groupsXml(spec, series)}${axesXml(spec, look, emu(look.axisWidth), sizes.text)}`;
    const position = chartLegendPosition(spec);
    const legend = position === 'none' ? '' : legendXml(position);
    const background = parseFill(look.fill);
    // The writer gives a chart part's background one color, so a gradient is written as its middle color.
    const { color, opacity } =
        background.type === 'solid'
            ? { color: background.color, opacity: 1 }
            : gradientStops(background.from, background.to, 3)[1];
    return [
        `<c:chartSpace xmlns:c="${C_NS}" xmlns:a="${A_NS}" xmlns:r="${R_NS}">`,
        `<c:date1904 val="0"/><c:lang val="en-US"/><c:roundedCorners val="${look.corners === 'straight' ? 0 : 1}"/><c:chart>`,
        spec.title.text
            ? `${titleXml(spec.title.text, { bold: true, size: sizes.title })}<c:autoTitleDeleted val="0"/>`
            : '<c:autoTitleDeleted val="1"/>',
        `<c:plotArea><c:layout/>${plot}<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr></c:plotArea>${legend}`,
        // Eigen plots a hidden row's cells like any other, so Office should too.
        `<c:plotVisOnly val="0"/><c:dispBlanksAs val="${spec.chart.blanks}"/></c:chart>`,
        `<c:spPr>${solidFillXml(color, opacity)}${lineXml(emu(look.strokeWidth), look.strokeColor)}</c:spPr>`,
        text,
        // The workbook is the part's own, not a linked file, so Office has nothing to refresh the caches from.
        embedded ? `<c:externalData r:id="${workbook}"><c:autoUpdate val="0"/></c:externalData>` : '',
        '</c:chartSpace>',
    ].join('');
}

// Office's text sizes: Eigen's label and title sizes for the box, at the file's scale.
function textSizes({ width, height, emuPerPx }: ChartFrame): { text: number; title: number } {
    const points = (chartFontSize(width, height) * emuPerPx) / EMU_PER_POINT;
    return { text: clampTextSize(points * 100), title: clampTextSize(points * CHART_TITLE_SCALE * 100) };
}

// Every label's color and size, and the spec's font.
function textProperties(color: string, font: string, size: number): string {
    return `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size}">${solidFillXml(color)}<a:latin typeface="${escapeXml(font)}"/></a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>`;
}

// ── Data ────────────────────────────────────────────────────────────────────────────────────────────────────────

type Source = { name: string; data: string; points: number };

function sourcesOf(spec: ChartSpec, ranges: Ranges, cache: ChartData | undefined, embedded: boolean): Source[] {
    const { data } = spec;
    const formatOf = (id: string) => valuesFormat(spec, id) ?? 'General';
    if (data.source === 'range') return rangeSources(data, ranges, cache, formatOf);
    return data.series.map((series, i) =>
        embedded
            ? embeddedSource(data.categories, series, i, formatOf(series.id))
            : inlineSource(data.categories, series, formatOf(series.id)),
    );
}

function inlineSource(categories: string[], { name, values }: InlineChartSeries, format: string): Source {
    return {
        name: `<c:tx><c:v>${escapeXml(name)}</c:v></c:tx>`,
        data: `<c:cat>${strLit(categories)}</c:cat><c:val>${numLit(values, format)}</c:val>`,
        points: Math.max(categories.length, values.length),
    };
}

// A chart's own workbook as Office lays it out, which embeddedChartBook fills from the same data: series names along
// row 1 from B, categories down column A from row 2, each series' values down its own column.
const EMBEDDED_SHEET = 'Sheet1';

function seriesColumn(index: number): number {
    return index + 1;
}

// A range holds a cell at least, so no categories or no values are written as an empty literal.
function embeddedSource(
    categories: string[],
    { name, values }: InlineChartSeries,
    index: number,
    format: string,
): Source {
    const column = seriesColumn(index);
    const cells = (row: [number, number], at: number) =>
        `${EMBEDDED_SHEET}!${rangeToA1({ row, column: [at, at] }, true)}`;
    return {
        name: `<c:tx>${strRef(cells([0, 0], column), [name])}</c:tx>`,
        data: [
            `<c:cat>${categories.length > 0 ? strRef(cells([1, categories.length], 0), categories) : strLit([])}</c:cat>`,
            `<c:val>${values.length > 0 ? numRef(cells([1, values.length], column), values, format) : numLit([], format)}</c:val>`,
        ].join(''),
        points: Math.max(categories.length, values.length),
    };
}

// The workbook a docx's or pptx's chart embeds, as embeddedSource's refs name it, each value in its cache's format and
// each label stripped as its cache is, so the two can't disagree. Range data names its own cells and embeds none.
export function embeddedChartBook(spec: ChartSpec): Book | undefined {
    if (spec.data.source !== 'inline') return undefined;
    const { categories, series } = spec.data;
    const cells: Placed<InputContent>[] = [
        ...series.map(({ name }, i): Placed<InputContent> => [0, seriesColumn(i), { v: stripNonXmlChars(name) }]),
        ...categories.map((category, r): Placed<InputContent> => [r + 1, 0, { v: stripNonXmlChars(category) }]),
    ];
    const formats: Op[] = [];
    for (const [i, { id, values }] of series.entries()) {
        const formatted: Rect[] = [];
        for (const [r, value] of values.entries()) {
            if (value === null) continue;
            cells.push([r + 1, seriesColumn(i), { v: value }]);
            formatted.push([r + 1, seriesColumn(i), r + 1, seriesColumn(i)]);
        }
        const format = valuesFormat(spec, id);
        if (format !== null && format !== 'General' && formatted.length > 0) {
            formats.push({ kind: 'format', sheet: BLANK_SHEET_ID, ranges: formatted, set: { fa: format } });
        }
    }
    const ops: Op[] = [{ kind: 'input', sheet: BLANK_SHEET_ID, cells }, ...formats];
    const book = loadBook(undefined, [{ g: 0, now: 0, seed: 0, ops }]);
    return typeof book === 'string' ? undefined : engineBook(book);
}

// The format a series' values and their labels are written in: its axis' own, except on an axis of shares, whose format
// reads those and whose labels Eigen draws without it. A pie has no value axis to carry y's format, so its values do,
// which is where Excel reads a pie's.
function valuesFormat(spec: ChartSpec, id: string): string | null {
    const axis = spec.chart.type === 'pie' ? 'y' : chartSeriesAxis(spec, id);
    return isPercentAxis(spec, axis) ? null : spec.axes[axis].labels.format;
}

// A series without values has no place in the cache.
function rangeSources(
    data: RangeChartData,
    ranges: Ranges,
    cache: ChartData | undefined,
    formatOf: (id: string) => string,
): Source[] {
    let resolved = 0;
    return data.series.map((series) =>
        rangeSource(data.categories, series, ranges, formatOf(series.id), {
            categories: cache?.categories,
            series: series.values ? cache?.series[resolved++] : undefined,
        }),
    );
}

function rangeSource(
    categories: CellRangeRef | null,
    { name, values }: RangeChartSeries,
    ranges: Ranges,
    format: string,
    cache: { categories: string[] | undefined; series: InlineChartSeries | undefined },
): Source {
    const formula = (ref: CellRangeRef) => refFormula(ref, ranges);
    return {
        name:
            typeof name === 'string'
                ? `<c:tx><c:v>${escapeXml(name)}</c:v></c:tx>`
                : `<c:tx>${strRef(formula(name), cache.series && [cache.series.name])}</c:tx>`,
        data: [
            categories ? `<c:cat>${strRef(formula(categories), cache.categories)}</c:cat>` : '',
            values ? `<c:val>${numRef(formula(values), cache.series?.values, format)}</c:val>` : '',
        ].join(''),
        points: cache.series?.values.length ?? 0,
    };
}

// A ref with its cache, when there is one, and a literal with its points. Values are written in their format.
function strRef(formula: string, points: readonly string[] | undefined): string {
    const cache = points ? `<c:strCache>${pointsXml(points)}</c:strCache>` : '';
    return `<c:strRef><c:f>${escapeXml(formula)}</c:f>${cache}</c:strRef>`;
}

function numRef(formula: string, points: readonly (number | null)[] | undefined, format: string): string {
    const cache = points
        ? `<c:numCache><c:formatCode>${escapeXml(format)}</c:formatCode>${pointsXml(points)}</c:numCache>`
        : '';
    return `<c:numRef><c:f>${escapeXml(formula)}</c:f>${cache}</c:numRef>`;
}

function strLit(points: readonly string[]): string {
    return `<c:strLit>${pointsXml(points)}</c:strLit>`;
}

function numLit(points: readonly (number | null)[], format: string): string {
    return `<c:numLit><c:formatCode>${escapeXml(format)}</c:formatCode>${pointsXml(points)}</c:numLit>`;
}

// A cache's or a literal's points. A gap is no c:pt.
function pointsXml(points: readonly (string | number | null)[]): string {
    const written = points.map((point, i) =>
        point === null ? '' : `<c:pt idx="${i}"><c:v>${escapeXml(String(point))}</c:v></c:pt>`,
    );
    return `<c:ptCount val="${points.length}"/>${written.join('')}`;
}

// A ref such as Sheet!$A$2:$A$9, by the name the workbook writes the sheet under.
function refFormula(ref: CellRangeRef, ranges: Ranges): string {
    const name = ranges(ref.sheetId);
    return name === undefined ? '#REF!' : `${quoteSheetName(name)}!${rangeToA1(ref, true)}`;
}

// ── Groups, axes and titles ─────────────────────────────────────────────────────────────────────────────────────

// How the series draw: `width` is a line's and an outline's width in EMU.
type Marks = { width: number; style: ChartLook['seriesFillStyle'] };

// A group per type and value axis, as Office holds a combo, each naming its value axis and the category axis that one
// crosses. A chart without series is an empty group of its type.
function groupsXml(spec: ChartSpec, series: readonly string[]): string {
    const groups = chartSeriesGroups(spec);
    if (groups.length === 0) return groupXml(spec, spec.chart.type, [], 'y');
    const places = new Map(spec.data.series.map(({ id }, i) => [id, i]));
    return groups
        .map(({ type, axis, ids }) =>
            groupXml(
                spec,
                type,
                ids.map((id) => series[places.get(id) ?? 0]),
                axis,
            ),
        )
        .join('');
}

function groupXml(spec: ChartSpec, type: ChartType, members: readonly string[], axis: ChartValueAxisId): string {
    const series = members.join('');
    const axes = `<c:axId val="${categoryAxisOf(spec, axis)}"/><c:axId val="${VALUE_AXIS[axis]}"/>`;
    if (type === 'line') {
        return `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${series}<c:marker val="1"/>${axes}</c:lineChart>`;
    }
    const stacking = chartStacking(spec, type);
    if (type === 'area') {
        // The reader's first spelling of 'none' is a bar's clustered, which an area can't be.
        const grouping = stacking === 'none' ? 'standard' : GROUPING_BY_STACKING.get(stacking);
        return `<c:areaChart><c:grouping val="${grouping}"/><c:varyColors val="0"/>${series}${axes}</c:areaChart>`;
    }
    const stacked = stacking !== 'none';
    // Office's gap between categories is a share of one bar's width, so the bars side by side and the gap make up the
    // category. This gap leaves the bars the share Eigen draws them at, up to the widest gap ST_GapAmount allows.
    const bars = stacked ? 1 : members.length;
    const gap = Math.min(MAX_GAP_WIDTH, Math.round((100 * bars * (1 - BAR_GROUP_WIDTH)) / BAR_GROUP_WIDTH));
    return [
        `<c:barChart><c:barDir val="${isHorizontalChart(spec) ? 'bar' : 'col'}"/>`,
        `<c:grouping val="${GROUPING_BY_STACKING.get(stacking)}"/><c:varyColors val="0"/>${series}`,
        `<c:gapWidth val="${gap}"/>${stacked ? '<c:overlap val="100"/>' : ''}${axes}</c:barChart>`,
    ].join('');
}

// The c:ser of each series in the spec's order, its place written as its idx and order, so the reader picks the same
// palette slot.
function seriesXml(spec: ChartSpec, marks: Marks, sources: Source[], emu: (px: number) => number): string[] {
    return spec.data.series.map(({ id }, i) => {
        const type = chartSeriesType(spec, id);
        const style = chartSeriesStyle(spec, id);
        const color = style.color ?? chartColor(i);
        const source = sources[i];
        const head = `<c:idx val="${i}"/><c:order val="${i}"/>${source.name}`;
        const labels = style.labels.visible ? labelsXml(spec, id) : '';
        if (type === 'line') {
            const width = style.line.widthPx === null ? marks.width : emu(style.line.widthPx);
            const paint = `<c:spPr>${solidFillXml(color)}${lineXml(marks.width, color)}</c:spPr>`;
            // A hidden line can't hold its color, so its marker does, drawn or not.
            const marker = chartMarkers(style)
                ? `<c:marker><c:symbol val="circle"/><c:size val="5"/>${paint}</c:marker>`
                : `<c:marker><c:symbol val="none"/>${width > 0 ? '' : paint}</c:marker>`;
            const line = `<c:spPr>${lineXml(width, color, { round: true })}</c:spPr>`;
            return `<c:ser>${head}${line}${marker}${labels}${source.data}<c:smooth val="${style.line.smooth ? 1 : 0}"/></c:ser>`;
        }
        if (type === 'area') {
            // Office outlines the whole polygon, floor and ends too, so the line is drawn only for an unfilled one.
            const unfilled = marks.style === 'none';
            const fill = unfilled ? '<a:noFill/>' : solidFillXml(color, spec.plots.area.fillOpacity / 100);
            const shape = `<c:spPr>${fill}${lineXml(marks.width, unfilled ? color : TRANSPARENT_COLOR)}</c:spPr>`;
            return `<c:ser>${head}${shape}${labels}${source.data}</c:ser>`;
        }
        if (type === 'pie') {
            const points = i === 0 ? slicesXml(spec, id, source.points, marks) : '';
            return `<c:ser>${head}${markShapeXml(color, marks)}${points}${PIE_LABELS}${source.data}</c:ser>`;
        }
        return `<c:ser>${head}${markShapeXml(color, marks)}<c:invertIfNegative val="0"/>${labels}${source.data}</c:ser>`;
    });
}

// A labeled series' values, where and as Eigen draws them: past a bar's end, in a stacked segment's middle, above a
// point. The position and format are stated because Office's defaults differ by kind and cell; Excel centers an area's.
function labelsXml(spec: ChartSpec, id: string): string {
    const type = chartSeriesType(spec, id);
    const format = valuesFormat(spec, id);
    const position = type === 'line' ? 't' : chartStacking(spec, type) === 'none' ? 'outEnd' : 'ctr';
    return [
        '<c:dLbls>',
        format === null ? '' : `<c:numFmt formatCode="${escapeXml(format)}" sourceLinked="0"/>`,
        type === 'area' ? '' : `<c:dLblPos val="${position}"/>`,
        '<c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/>',
        '<c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls>',
    ].join('');
}

// Eigen labels a slice with its name and share, beside it.
const PIE_LABELS =
    '<c:dLbls><c:dLblPos val="outEnd"/><c:showLegendKey val="0"/><c:showVal val="0"/><c:showCatName val="1"/><c:showSerName val="0"/><c:showPercent val="1"/><c:showBubbleSize val="0"/><c:showLeaderLines val="0"/></c:dLbls>';

// A pie's slices are its first series' points, each written as a c:dPt.
function slicesXml(spec: ChartSpec, id: string, points: number, marks: Marks): string {
    return Array.from({ length: points }, (_, i) => {
        const color = chartPointColor(spec, id, i) ?? chartColor(i);
        return `<c:dPt><c:idx val="${i}"/><c:bubble3D val="0"/>${markShapeXml(color, marks)}</c:dPt>`;
    }).join('');
}

// A bar or a slice as Eigen paints it: filled unless its style is none, and outlined in its color unless solid. A hatch
// is written solid. The outline keeps the series width even when it is none, so the width reads back.
function markShapeXml(color: string, { width, style }: Marks): string {
    const fill = style === 'none' ? '<a:noFill/>' : solidFillXml(color);
    return `<c:spPr>${fill}${lineXml(width, style === 'solid' ? TRANSPARENT_COLOR : color)}</c:spPr>`;
}

// The value axes the series are on, y before y2, or y alone for a chart without series.
function writtenAxes(spec: ChartSpec): ChartValueAxisId[] {
    const groups = chartSeriesGroups(spec);
    const used = CHART_VALUE_AXIS_IDS.filter((id) => groups.some(({ axis }) => axis === id));
    return used.length > 0 ? used : ['y'];
}

function categoryAxisOf(spec: ChartSpec, axis: ChartValueAxisId): number {
    return writtenAxes(spec)[0] === axis ? CATEGORY_AXIS : HIDDEN_CATEGORY_AXIS;
}

// Each value axis after the category axis it crosses, in the schema's order within both. Two category axes run the same
// way, or Office would draw the groups' categories against each other.
function axesXml(spec: ChartSpec, look: ChartLook, width: number, size: number): string {
    return writtenAxes(spec)
        .map((id) => `${categoryAxisXml(spec, id, look, width, size)}${valueAxisXml(spec, id, look, width, size)}`)
        .join('');
}

function categoryAxisXml(
    spec: ChartSpec,
    crossed: ChartValueAxisId,
    look: ChartLook,
    width: number,
    size: number,
): string {
    const { title, visible } = spec.axes.x;
    const sideways = isHorizontalChart(spec);
    const id = categoryAxisOf(spec, crossed);
    const shown = id === CATEGORY_AXIS;
    return [
        `<c:catAx><c:axId val="${id}"/>${scalingXml(runsMaxMin(spec) ? 'maxMin' : 'minMax')}${deletedXml(shown && visible)}`,
        `<c:axPos val="${sideways ? 'l' : 'b'}"/>${shown ? axisTitleXml(title.text, sideways, size) : ''}`,
        `<c:numFmt formatCode="General" sourceLinked="1"/>${NO_TICKS}<c:tickLblPos val="low"/>`,
        `<c:spPr>${lineXml(width, look.axisColor)}</c:spPr><c:crossAx val="${VALUE_AXIS[crossed]}"/><c:crosses val="autoZero"/>`,
        '<c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>',
    ].join('');
}

function valueAxisXml(spec: ChartSpec, id: ChartValueAxisId, look: ChartLook, width: number, size: number): string {
    const { title, visible, scale, labels } = spec.axes[id];
    const sideways = isHorizontalChart(spec);
    const { min, max } = scale;
    const bounds = [max === null ? '' : `<c:max val="${max}"/>`, min === null ? '' : `<c:min val="${min}"/>`].join('');
    const gridline = lineXml(width, look.axisColor, { opacity: GRIDLINE_OPACITY / 100 });
    // An axis of shares shows those, whatever the values' format.
    const percent = isPercentAxis(spec, id);
    const format = percent ? PERCENT_AXIS_FORMAT : (labels.format ?? 'General');
    const linked = !percent && labels.format === null;
    // y stands where the categories start and y2 at their end, which swap when the category axis runs maxMin, so each
    // stays on the side Eigen draws it.
    const atEnd = (id === 'y2') !== runsMaxMin(spec);
    return [
        `<c:valAx><c:axId val="${VALUE_AXIS[id]}"/>${scalingXml('minMax', bounds)}${deletedXml(visible)}`,
        `<c:axPos val="${sideways ? 'b' : id === 'y2' ? 'r' : 'l'}"/>`,
        chartGridlines(spec, id) ? `<c:majorGridlines><c:spPr>${gridline}</c:spPr></c:majorGridlines>` : '',
        axisTitleXml(title.text, !sideways, size),
        `<c:numFmt formatCode="${escapeXml(format)}" sourceLinked="${linked ? 1 : 0}"/>${NO_TICKS}`,
        `<c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr><c:crossAx val="${categoryAxisOf(spec, id)}"/>`,
        `<c:crosses val="${atEnd ? 'max' : 'autoZero'}"/>`,
        `<c:crossBetween val="${CROSS_BETWEEN_BY_PLACEMENT.get(chartPlacement(spec))}"/></c:valAx>`,
    ].join('');
}

// Whether the category axis runs from its far end. A bar chart's own direction does, down its side.
function runsMaxMin(spec: ChartSpec): boolean {
    return spec.axes.x.scale.reversed ?? isHorizontalChart(spec);
}

const NO_TICKS = '<c:majorTickMark val="none"/><c:minorTickMark val="none"/>';

function scalingXml(orientation: 'minMax' | 'maxMin', bounds = ''): string {
    return `<c:scaling><c:orientation val="${orientation}"/>${bounds}</c:scaling>`;
}

function deletedXml(visible: boolean): string {
    return `<c:delete val="${visible ? 0 : 1}"/>`;
}

// Office draws a line of width 0 as a hairline where Eigen draws none, so such a line is unfilled. It keeps its width,
// so the width reads back. A line series is round at its ends and joins, as Eigen draws it.
function lineXml(width: number, color: string, { opacity = 1, round = false } = {}): string {
    const fill = width > 0 ? solidFillXml(color, opacity) : '<a:noFill/>';
    return round ? `<a:ln w="${width}" cap="rnd">${fill}<a:round/></a:ln>` : `<a:ln w="${width}">${fill}</a:ln>`;
}

// An axis title is drawn at the labels' size, as Eigen draws it.
function axisTitleXml(title: string, upright: boolean, size: number): string {
    return title ? titleXml(title, { bold: false, size, turned: upright }) : '';
}

// A vertical axis's title turns a quarter, so it reads upward.
function titleXml(
    title: string,
    { bold, size, turned = false }: { bold: boolean; size: number; turned?: boolean },
): string {
    const run = `sz="${size}" b="${bold ? 1 : 0}"`;
    return [
        `<c:title><c:tx><c:rich><a:bodyPr${turned ? ` rot="${-90 * DEGREE}" vert="horz"` : ''}/><a:lstStyle/>`,
        `<a:p><a:pPr><a:defRPr ${run}/></a:pPr><a:r><a:rPr lang="en-US" ${run}/><a:t>${escapeXml(title)}</a:t></a:r></a:p>`,
        '</c:rich></c:tx><c:overlay val="0"/></c:title>',
    ].join('');
}

function legendXml(position: Exclude<LegendPosition, 'none'>): string {
    return `<c:legend><c:legendPos val="${POSITION_BY_LEGEND.get(position)}"/><c:overlay val="0"/></c:legend>`;
}

function turned<K, V>(read: ReadonlyMap<K, V>): Map<V, K> {
    return new Map([...read].reverse().map(([key, value]) => [value, key]));
}
