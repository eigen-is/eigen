// Writes a ChartSpec as an OpenDocument chart, the content.xml of an object of its own that an odt, an ods and an odp
// show in a frame. It is the mirror of the chart reader, readChart and readChartPartLook, which reads it back as the
// same spec and look. A chart with numbers of its own keeps them in the object's table. One in a sheet names the sheet's
// cells and has none, as LibreOffice shows a table it finds there even once the cells changed.

import { quoteSheetName, rangeToA1 } from '@workspace/formula/text';
import {
    CHART_TITLE_SCALE,
    chartColor,
    chartFontSize,
    chartGridlines,
    chartLegendPosition,
    chartMarkers,
    chartPlacement,
    chartPointColor,
    chartRunsMaxMin,
    chartSeriesAxis,
    chartSeriesGroups,
    chartSeriesStyle,
    chartSeriesType,
    chartStacking,
    GRIDLINE_OPACITY,
    isHorizontalChart,
    isPercentAxis,
} from '@workspace/lib/charts';
import type {
    CellRangeRef,
    ChartData,
    ChartLook,
    ChartSpec,
    ChartStacking,
    ChartValueAxisId,
    InlineChartData,
    RangeChartData,
} from '@workspace/lib/types/chart';
import { isBordered, isTransparentFill, parseFill, TRANSPARENT_COLOR } from '@workspace/lib/vector';
import { escapeXml } from '@workspace/lib/xml';
import { gapWidth, PERCENT_AXIS_FORMAT, plainBackground, seriesFormat, writtenAxes } from '../charts/written-chart';
import { dataStyle } from './data-styles';
import { fillAttributes, strokeAttributes } from './drawing';
import { colorAndOpacity, pt } from './odf';
import { BLANKS_BY_NAME, LEGEND_BY_POSITION, LOCAL_TABLE, TYPE_BY_CLASS } from './odf-chart';
import { odfRoot } from './package';
import type { StylePool } from './style-pool';
import { stylePool } from './style-pool';
import { fontFacesXml, textPropertiesXml, textXml } from './text';

// The chart's own box in px, which Eigen lays it out in, and how many points one of those px is in the file. Text sizes
// and line widths scale by it, so a chart drawn smaller or larger than its box keeps Eigen's proportions.
type ChartFrame = { width: number; height: number; ptPerPx: number };

export type ChartWriteOptions = {
    look: ChartLook;
    frame: ChartFrame;
    // For range data: the name the file writes a range's sheet under, undefined for a sheet it doesn't have, and what the
    // cells show, whose first series a pie's slices are.
    ranges?: (sheetId: string) => string | undefined;
    shown?: ChartData;
};

const CLASS_BY_TYPE = inverted(TYPE_BY_CLASS);
const POSITION_BY_LEGEND = inverted(LEGEND_BY_POSITION);
const NAME_BY_BLANKS = inverted(BLANKS_BY_NAME);
const AXIS_NAMES: Record<ChartValueAxisId, string> = { y: 'primary-y', y2: 'secondary-y' };

const MARKER_SIZE = '5pt';

// Whether the object draws the chart plainer than Eigen does. A sketch, hatch, dash, gradient or rounded corner goes
// plain, and so does a chart its host turns or fades by its `layer`. The plot stacks one way and its lines all curve or
// none do, and an axis goes without a number format that OpenDocument can't say.
export function isChartSimplified(
    spec: ChartSpec,
    look: ChartLook,
    layer?: { angle: number; opacity: number },
): boolean {
    const background = parseFill(look.fill);
    const painted = !isTransparentFill(background);
    const lines = spec.data.series.filter(({ id }) => chartSeriesType(spec, id) === 'line');
    const curved = lines.filter(({ id }) => chartSeriesStyle(spec, id).line.smooth);
    return (
        look.roughness > 0 ||
        look.axisStyle !== 'solid' ||
        (look.strokeStyle !== 'solid' && isBordered(look)) ||
        (look.corners !== 'straight' && (painted || isBordered(look))) ||
        (look.seriesFillStyle !== 'solid' && look.seriesFillStyle !== 'none') ||
        background.type === 'gradient' ||
        (background.style !== 'solid' && painted) ||
        (layer !== undefined && (layer.angle !== 0 || layer.opacity !== 100)) ||
        stackingsOf(spec).size > 1 ||
        (curved.length > 0 && curved.length < lines.length) ||
        writtenAxes(spec).some((id) => {
            const { format } = spec.axes[id].labels;
            return format !== null && format !== 'General' && !dataStyle(format);
        })
    );
}

// How the plot's columns and areas stack. A line never does.
function stackingsOf(spec: ChartSpec): Set<ChartStacking> {
    const stacks = chartSeriesGroups(spec).filter(({ type }) => type === 'column' || type === 'area');
    return new Set(stacks.map(({ type }) => chartStacking(spec, type)));
}

export function writeChart(spec: ChartSpec, options: ChartWriteOptions): string {
    const { look, frame } = options;
    const { data } = spec;
    const chart: Written = {
        spec,
        look,
        textPt: chartFontSize(frame.width, frame.height) * frame.ptPerPx,
        points: (px) => px * frame.ptPerPx,
        styles: stylePool(),
    };
    const { categories, series } =
        data.source === 'inline' ? tableAddresses(data) : sheetAddresses(data, options.ranges ?? (() => undefined));
    const slices = (data.source === 'inline' ? data : options.shown)?.series[0]?.values.length ?? 0;
    const { color, opacity } = plainBackground(look.fill);
    const background = styleOf(chart, {
        graphic: `${fillAttributes(color, opacity)}${lineAttributes(chart, look.strokeWidth, look.strokeColor)}`,
        text: textXmlOf(chart),
    });
    const position = chartLegendPosition(spec);
    const legend =
        position === 'none'
            ? ''
            : `<chart:legend chart:legend-position="${POSITION_BY_LEGEND.get(position)}" chart:style-name="${styleOf(chart, { graphic: UNPAINTED, text: textXmlOf(chart) })}"/>`;
    const pie = spec.chart.type === 'pie';
    // A sheet's chart takes its numbers from the file around it, any other from itself.
    const xml = [
        `<chart:chart svg:width="${pt(chart.points(frame.width))}" svg:height="${pt(chart.points(frame.height))}"`,
        ` xlink:href="${data.source === 'range' ? '..' : '.'}" xlink:type="simple"`,
        ` chart:class="chart:${CLASS_BY_TYPE.get(spec.chart.type)}" chart:style-name="${background}">`,
        titleXml(chart, spec.title.text, { bold: true }),
        `${legend}<chart:plot-area chart:style-name="${plotStyle(chart)}">`,
        pie ? pieAxesXml(chart, categories) : axesXml(chart, categories),
        ...series.map((addresses, i) => seriesXml(chart, i, addresses, slices)),
        `<chart:wall chart:style-name="${styleOf(chart, { graphic: UNPAINTED })}"/></chart:plot-area>`,
        data.source === 'inline' ? tableXml(data) : '',
        '</chart:chart>',
    ].join('');
    return odfRoot(
        'document-content',
        ['office', 'style', 'text', 'table', 'draw', 'fo', 'svg', 'number', 'chart', 'loext', 'xlink'],
        [
            fontFacesXml([spec.chart.fontFamily]),
            `<office:automatic-styles>${chart.styles.xml()}</office:automatic-styles>`,
            `<office:body><office:chart>${xml}</office:chart></office:body>`,
        ].join(''),
    );
}

// ── Styles ──────────────────────────────────────────────────────────────────────────────────────────────────────

// The chart being written, with the size its labels are in and what a px of its box is, both in points.
type Written = {
    spec: ChartSpec;
    look: ChartLook;
    textPt: number;
    points: (px: number) => number;
    styles: StylePool;
};

// LibreOffice draws a line and a white fill where a part's style says nothing.
const UNPAINTED = ' draw:stroke="none" draw:fill="none"';

// `chart` and `graphic` are attributes, `text` an element and `format` a number format's code.
type ChartStyle = { chart?: string; graphic?: string; text?: string; format?: string | null };

function styleOf({ styles }: Written, { chart, graphic, text = '', format = null }: ChartStyle): string {
    const code = format === null || format === 'General' ? undefined : dataStyle(format);
    const numbers = code ? ` style:data-style-name="${styles.use('N', code)}"` : '';
    // LibreOffice takes a number format from the cells unless told not to.
    const own = code ? ' chart:link-data-style-to-source="false"' : '';
    const properties = [
        chart || own ? `<style:chart-properties${chart ?? ''}${own}/>` : '',
        graphic ? `<style:graphic-properties${graphic}/>` : '',
        text,
    ].join('');
    return styles.use(
        'ch',
        (name) => `<style:style style:name="${name}" style:family="chart"${numbers}>${properties}</style:style>`,
    );
}

function textXmlOf({ spec, look, textPt }: Written, bold = false): string {
    return textPropertiesXml({
        font: spec.chart.fontFamily,
        sizePt: bold ? textPt * CHART_TITLE_SCALE : textPt,
        color: colorAndOpacity(look.color)?.color,
        ...(bold && { bold }),
    });
}

// A line that isn't drawn keeps its width, so the width reads back.
function lineAttributes({ points }: Written, width: number, color: string, opacity = 1): string {
    const widthPt = points(width);
    const stroke = strokeAttributes({ color, widthPt, style: 'solid' }, opacity);
    return stroke.includes('width') ? stroke : `${stroke} svg:stroke-width="${pt(widthPt)}"`;
}

function plotStyle(chart: Written): string {
    const { spec } = chart;
    const [stacking = 'none'] = [...stackingsOf(spec)].filter((each) => each !== 'none');
    const curved = spec.data.series.some(
        ({ id }) => chartSeriesType(spec, id) === 'line' && chartSeriesStyle(spec, id).line.smooth,
    );
    return styleOf(chart, {
        chart: [
            // Eigen plots a hidden row's cells like any other.
            ' chart:include-hidden-cells="true" chart:auto-position="true" chart:auto-size="true"',
            ` chart:treat-empty-cells="${NAME_BY_BLANKS.get(spec.chart.blanks)}"`,
            spec.chart.type === 'pie' ? ' chart:angle-offset="90"' : ' chart:group-bars-per-axis="false"',
            isHorizontalChart(spec) ? ' chart:vertical="true"' : '',
            stacking === 'none' ? '' : ' chart:stacked="true"',
            stacking === 'percent' ? ' chart:percentage="true"' : '',
            curved ? ' chart:interpolation="cubic-spline"' : '',
        ].join(''),
    });
}

// ── Axes and titles ─────────────────────────────────────────────────────────────────────────────────────────────

// Slices run against the clock unless the value axis is turned.
function pieAxesXml(chart: Written, categories: string): string {
    const { format } = chart.spec.axes.y.labels;
    return [
        `<chart:axis chart:dimension="x" chart:name="primary-x">${categories}</chart:axis>`,
        `<chart:axis chart:dimension="y" chart:name="primary-y" chart:style-name="${styleOf(chart, { chart: ' chart:reverse-direction="true"', format })}"/>`,
    ].join('');
}

function axesXml(chart: Written, categories: string): string {
    const { spec, look } = chart;
    const { title, visible } = spec.axes.x;
    const style = styleOf(chart, {
        chart: [
            axisAttributes(visible),
            ` chart:reverse-direction="${chartRunsMaxMin(spec)}" chart:axis-label-position="outside-start"`,
            // LibreOffice's own, which no version of the standard has.
            ` loext:major-origin="${chartPlacement(spec) === 'onTicks' ? 0 : 0.5}"`,
        ].join(''),
        graphic: lineAttributes(chart, look.axisWidth, look.axisColor),
        text: textXmlOf(chart),
    });
    return [
        `<chart:axis chart:dimension="x" chart:name="primary-x" chart:style-name="${style}">`,
        `${titleXml(chart, title.text, { turned: isHorizontalChart(spec) })}${categories}</chart:axis>`,
        ...writtenAxes(spec).map((id) => valueAxisXml(chart, id)),
    ].join('');
}

function valueAxisXml(chart: Written, id: ChartValueAxisId): string {
    const { spec, look } = chart;
    const { title, visible, scale, labels } = spec.axes[id];
    const stacked = [...stackingsOf(spec)].some((stacking) => stacking !== 'none');
    const bars = chartSeriesGroups(spec).flatMap(({ type, ids }) => (type === 'column' ? ids : [])).length;
    // y stands where the categories start and y2 at their end, which swap when the category axis runs from its far end.
    const atEnd = (id === 'y2') !== chartRunsMaxMin(spec);
    const style = styleOf(chart, {
        chart: [
            axisAttributes(visible),
            scale.min === null ? '' : ` chart:minimum="${scale.min}"`,
            scale.max === null ? '' : ` chart:maximum="${scale.max}"`,
            ` chart:axis-position="${atEnd ? 'end' : 'start'}"`,
            ` chart:gap-width="${gapWidth(stacked ? 1 : Math.max(1, bars))}" chart:overlap="${stacked ? 100 : 0}"`,
        ].join(''),
        graphic: ' draw:stroke="none"',
        text: textXmlOf(chart),
        // An axis of shares shows those, whatever the values' format.
        format: isPercentAxis(spec, id) ? PERCENT_AXIS_FORMAT : labels.format,
    });
    const line = lineAttributes(chart, look.axisWidth, look.axisColor, GRIDLINE_OPACITY / 100);
    return [
        `<chart:axis chart:dimension="y" chart:name="${AXIS_NAMES[id]}" chart:style-name="${style}">`,
        titleXml(chart, title.text, { turned: !isHorizontalChart(spec) }),
        chartGridlines(spec, id)
            ? `<chart:grid chart:style-name="${styleOf(chart, { graphic: line })}" chart:class="major"/>`
            : '',
        '</chart:axis>',
    ].join('');
}

function axisAttributes(visible: boolean): string {
    return ` chart:visible="${visible}" chart:display-label="${visible}" chart:logarithmic="false" chart:tick-marks-major-inner="false" chart:tick-marks-major-outer="false"`;
}

// An axis title is drawn at the labels' size, as Eigen draws it, and a vertical axis's reads upward.
function titleXml(chart: Written, title: string, { bold = false, turned = false }): string {
    if (!title) return '';
    const style = styleOf(chart, {
        chart: ` style:rotation-angle="${turned ? 90 : 0}"`,
        text: textXmlOf(chart, bold),
    });
    return `<chart:title chart:style-name="${style}"><text:p>${textXml(title, true)}</text:p></chart:title>`;
}

// ── Series ──────────────────────────────────────────────────────────────────────────────────────────────────────

// Eigen labels a slice with its name and share, beside it.
const PIE_LABELS = ' chart:data-label-number="percentage" chart:data-label-text="true" chart:label-position="outside"';

function seriesXml(chart: Written, index: number, addresses: string, slices: number): string {
    const { spec } = chart;
    const { id } = spec.data.series[index];
    const type = chartSeriesType(spec, id);
    const color = chartSeriesStyle(spec, id).color ?? chartColor(index);
    const points =
        type !== 'pie' || index > 0
            ? []
            : Array.from({ length: slices }, (_, i) => {
                  const slice = markAttributes(chart, chartPointColor(spec, id, i) ?? chartColor(i));
                  const style = styleOf(chart, { chart: PIE_LABELS, graphic: slice, text: textXmlOf(chart) });
                  return `<chart:data-point chart:style-name="${style}"/>`;
              });
    return [
        `<chart:series chart:style-name="${seriesStyle(chart, id, color)}" chart:class="chart:${CLASS_BY_TYPE.get(type)}"`,
        ` chart:attached-axis="${AXIS_NAMES[chartSeriesAxis(spec, id)]}"${addresses}>${points.join('')}</chart:series>`,
    ].join('');
}

function seriesStyle(chart: Written, id: string, color: string): string {
    const { spec, look } = chart;
    const type = chartSeriesType(spec, id);
    const style = chartSeriesStyle(spec, id);
    const { line, labels } = style;
    if (type === 'pie') {
        return styleOf(chart, { chart: PIE_LABELS, graphic: markAttributes(chart, color), text: textXmlOf(chart) });
    }
    const isLine = type === 'line';
    // Where Eigen draws a value: past a bar's end, in a stacked segment's middle, above a point.
    const position = isLine ? 'top' : chartStacking(spec, type) === 'none' ? 'outside' : 'center';
    const marked = isLine && chartMarkers(style);
    const unfilled = type === 'area' && look.seriesFillStyle === 'none';
    const graphic = isLine
        ? // A hidden line's color is in the fill of its markers.
          `${lineAttributes(chart, line.widthPx ?? look.seriesStrokeWidth, color)}${fillAttributes(color)}`
        : type === 'area'
          ? `${unfilled ? ' draw:fill="none"' : fillAttributes(color, spec.plots.area.fillOpacity / 100)}${lineAttributes(chart, look.seriesStrokeWidth, unfilled ? color : TRANSPARENT_COLOR)}`
          : markAttributes(chart, color);
    return styleOf(chart, {
        chart: [
            marked
                ? ` chart:symbol-type="named-symbol" chart:symbol-name="circle" chart:symbol-width="${MARKER_SIZE}" chart:symbol-height="${MARKER_SIZE}"`
                : ' chart:symbol-type="none"',
            labels.visible ? ` chart:data-label-number="value" chart:label-position="${position}"` : '',
        ].join(''),
        graphic,
        text: labels.visible ? textXmlOf(chart) : '',
        format: labels.visible ? seriesFormat(spec, id) : null,
    });
}

// A bar or a slice as Eigen paints it: filled unless its style is none, and outlined in its color unless solid. A hatch
// is written solid.
function markAttributes(chart: Written, color: string): string {
    const { seriesFillStyle, seriesStrokeWidth } = chart.look;
    const fill = seriesFillStyle === 'none' ? ' draw:fill="none"' : fillAttributes(color);
    return `${fill}${lineAttributes(chart, seriesStrokeWidth, seriesFillStyle === 'solid' ? TRANSPARENT_COLOR : color)}`;
}

// ── Data ────────────────────────────────────────────────────────────────────────────────────────────────────────

// Where the categories are, as an axis' element, and each series' name and values, as its attributes.
type Addresses = { categories: string; series: string[] };

function addressesOf(categories: string | undefined, series: [name: string, values: string][]): Addresses {
    return {
        categories: categories ? `<chart:categories table:cell-range-address="${escapeXml(categories)}"/>` : '',
        series: series.map(([name, values]) => ` chart:values-cell-range-address="${escapeXml(values)}" ${name}`),
    };
}

const nameAt = (address: string) => `chart:label-cell-address="${escapeXml(address)}"`;

// A chart's own table as LibreOffice lays it out, which tableXml fills: the series' names along the first row from the
// second column, the categories down the first, each series' values down its own column.
function tableAddresses(data: InlineChartData): Addresses {
    const columns = columnsOf(data);
    // One without points ends above its start, as LibreOffice writes it.
    const cells = (row: [number, number], at: number) => rangeAddress(LOCAL_TABLE, { row, column: [at, at] });
    return addressesOf(
        cells([1, pointsOf(data)], 0),
        data.series.map((item) => {
            const at = columns.indexOf(item) + 1;
            return [nameAt(cells([0, 0], at)), cells([1, item.values.length], at)];
        }),
    );
}

// The series by their columns, the longest first, so a row ends at its last point and no short series is padded.
// LibreOffice would read a repeated blank cell as one.
function columnsOf({ series }: InlineChartData): InlineChartData['series'] {
    return series.toSorted((a, b) => b.values.length - a.values.length);
}

// The rows of the table under its names. A point past the categories has a blank one.
function pointsOf({ categories, series }: InlineChartData): number {
    return Math.max(categories.length, ...series.map(({ values }) => values.length));
}

// The cells of a deleted sheet. LibreOffice reads any other spelling, or no address at all, as cells of the first sheet.
const NO_CELLS = '#REF!.#REF!#REF!';

function sheetAddresses(
    { categories, series }: RangeChartData,
    ranges: NonNullable<ChartWriteOptions['ranges']>,
): Addresses {
    const cells = (ref: CellRangeRef) => {
        const name = ranges(ref.sheetId);
        return name === undefined ? NO_CELLS : rangeAddress(quoteSheetName(name), ref);
    };
    return addressesOf(
        categories ? cells(categories) : undefined,
        series.map(({ name, values }) => [
            // The standard has no name but a cell's. LibreOffice reads its own, a text as a formula writes one.
            typeof name === 'string'
                ? `loext:label-string="${escapeXml(`"${name.replaceAll('"', '""')}"`)}"`
                : nameAt(cells(name)),
            values ? cells(values) : NO_CELLS,
        ]),
    );
}

// Such as 'My Sheet'.$A$2:.$A$9.
function rangeAddress(sheet: string, ref: Pick<CellRangeRef, 'row' | 'column'>): string {
    return `${sheet}.${rangeToA1(ref, true).replace(':', ':.')}`;
}

function tableXml(data: InlineChartData): string {
    const { categories } = data;
    const columns = columnsOf(data);
    const text = (value: string) =>
        `<table:table-cell office:value-type="string"><text:p>${textXml(value, true)}</text:p></table:table-cell>`;
    const number = (value: number | null) =>
        value === null
            ? '<table:table-cell/>'
            : `<table:table-cell office:value-type="float" office:value="${value}"><text:p>${value}</text:p></table:table-cell>`;
    const rows = Array.from(
        { length: pointsOf(data) },
        (_, i) =>
            `<table:table-row>${text(categories[i] ?? '')}${columns.flatMap(({ values }) => (i < values.length ? number(values[i]) : [])).join('')}</table:table-row>`,
    );
    const names = `<table:table-row><table:table-cell/>${columns.map(({ name }) => text(name)).join('')}</table:table-row>`;
    return [
        `<table:table table:name="${LOCAL_TABLE}">`,
        '<table:table-header-columns><table:table-column/></table:table-header-columns>',
        `<table:table-columns><table:table-column table:number-columns-repeated="${Math.max(1, columns.length)}"/></table:table-columns>`,
        `<table:table-header-rows>${names}</table:table-header-rows>`,
        `<table:table-rows>${rows.length > 0 ? rows.join('') : '<table:table-row><table:table-cell/></table:table-row>'}</table:table-rows>`,
        '</table:table>',
    ].join('');
}

function inverted<K, V>(read: ReadonlyMap<K, V>): Map<V, K> {
    return new Map([...read].reverse().map(([key, value]) => [value, key]));
}
