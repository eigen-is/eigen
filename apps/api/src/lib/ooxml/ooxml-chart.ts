// Reads a DrawingML chart part, the same c:chartSpace in a docx, an xlsx and a pptx, as a ChartSpec and the look the
// chart writer maps onto the part. Each format's importer calls it for the charts its drawings name. A chart the spec
// can't draw as the file draws it is never read as a different chart: it is no spec, with its title and kind for the
// caller to show instead. The writer shares this module's tables of OOXML names.

import { isDateFormat, numberDisplay } from '@workspace/formula/format';
import { parseA1Range } from '@workspace/formula/text';
import { gradientStops } from '@workspace/lib/background';
import {
    canonicalChartTypes,
    chartColor,
    chartGridlines,
    chartLabel,
    chartLegendPosition,
    chartMarkers,
    chartPlacement,
    DEFAULT_CHART_FONT,
    DEFAULT_CHART_SERIES_STYLE,
    defaultChartSpec,
    FLAT_CHART_LOOK,
    isChartSeriesId,
    MAX_CHART_POINTS,
    MAX_CHART_SERIES,
    parseChartSpec,
} from '@workspace/lib/charts';
import { bundledFont } from '@workspace/lib/constants/fonts';
import type {
    CellRangeRef,
    ChartAxis,
    ChartBlanks,
    ChartLook,
    ChartPlacement,
    ChartPoint,
    ChartSeriesStyle,
    ChartSpec,
    ChartSpecPartKey,
    ChartStacking,
    ChartType,
    ChartValueAxisId,
    LegendPosition,
} from '@workspace/lib/types/chart';
import { CHART_BLANKS, CHART_VALUE_AXIS_IDS } from '@workspace/lib/types/chart';
import { solidFill, TRANSPARENT_COLOR } from '@workspace/lib/vector';
import { unquoteSheetName } from '@workspace/sheet/engine/a1-notation';
import type { XmlElement } from '../core/xml';
import {
    hasXmlName,
    parseXml,
    xmlAttr,
    xmlChild,
    xmlChildren,
    xmlElements,
    xmlText,
    xmlTrimmedText,
} from '../core/xml';
import { optional } from '../core/xml-package';
import type { DrawingTheme } from './drawingml';
import { DEFAULT_LINE_WIDTH_EMU, drawingColor, drawingLines, lineWidthEmu, readColorMap } from './drawingml';
import { A_NS, alternativeFor, C_NS, C16_NS, isOn, isOnElement, ooxmlElements } from './ooxml';
import type { OoxmlPackage, Relationship } from './opc';
import { relTarget } from './opc';
import { DAYS_1904 } from './spreadsheetml';

// Where a chart's data comes from: its caches, as in a docx or pptx, or the workbook's own sheets by id. A ref the
// reader can't follow, such as a defined name, brings in the caches' numbers inline: those show, but follow no cell.
type ChartSource = 'cache' | { ranges: (sheetName: string) => string | undefined };

// `simplified` says Eigen draws the chart simpler than the file. `name` is PowerPoint's name for the chart's type, as
// Insert Chart lists it, such as Clustered Column, Pie of Pie or Combo, empty for a kind PowerPoint has no name for.
export type ChartRead = { spec: ChartSpec; simplified: boolean } | { unsupported: { title: string; name: string } };

// A chart part as each importer stores it: its spec's parts, and whether it draws simpler than the file.
export type ChartPartRead = { parts: Record<ChartSpecPartKey, string>; simplified: boolean };

// The package a chart part sits in, whose application draws whatever the part doesn't state.
export type ChartHost = 'docx' | 'xlsx' | 'pptx';

export const CHART_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';

export const CHART_NOT_IMPORTED = 'Chart not imported';
// What follows the kind's name on the line a chart of a kind Eigen can't draw leaves.
export const KIND_NOT_IMPORTED = 'chart not imported';

// ── Tables the writer shares ────────────────────────────────────────────────────────────────────────────────────

export const STACKING_BY_GROUPING: ReadonlyMap<string, ChartStacking> = new Map<string, ChartStacking>([
    ['clustered', 'none'],
    ['standard', 'none'],
    ['stacked', 'stacked'],
    ['percentStacked', 'percent'],
]);

// A value axis's c:crossBetween: midCat puts the categories' points on the ticks.
export const PLACEMENT_BY_CROSS_BETWEEN: ReadonlyMap<string, ChartPlacement> = new Map<string, ChartPlacement>([
    ['between', 'between'],
    ['midCat', 'onTicks'],
]);

export const LEGEND_BY_POSITION: ReadonlyMap<string, LegendPosition> = new Map<string, LegendPosition>([
    ['t', 'top'],
    ['b', 'bottom'],
    ['l', 'left'],
    ['r', 'right'],
    ['tr', 'right'],
]);

// ── Finding and weighing a chart ────────────────────────────────────────────────────────────────────────────────

// The c:chartSpace an r:id names, read only through a chart relationship, under the format's charts folder and with
// the chart content type, so a part's own relationships never lead to it. A missing or damaged part is undefined.
export function chartPart(
    pkg: Pick<OoxmlPackage, 'part' | 'contentTypeOf'>,
    rels: ReadonlyMap<string, Relationship>,
    id: string | undefined,
    folder: string,
): XmlElement | undefined {
    const path = relTarget(rels, id, 'chart');
    if (!path?.startsWith(folder) || pkg.contentTypeOf(path) !== CHART_CONTENT_TYPE) return undefined;
    return optional(() => pkg.part(path));
}

// What a format charges before it reads a chart: the part's elements, plus the points readChart builds from them,
// which is every series, the categories and the slices at the length of the longest cache.
export function chartCost(root: XmlElement): number {
    let nodes = 0;
    let series = 0;
    let longest = 0;
    const open = [root];
    for (let element = open.pop(); element; element = open.pop()) {
        nodes++;
        if (element.ns === C_NS && element.local === 'ser') series++;
        const points =
            element.ns !== C_NS
                ? 0
                : element.local === 'ptCount'
                  ? Number(xmlAttr(element, '', 'val'))
                  : element.local === 'pt'
                    ? Number(xmlAttr(element, '', 'idx')) + 1
                    : 0;
        if (points > longest) longest = Math.min(points, MAX_CHART_POINTS);
        for (const found of xmlElements(element)) open.push(found);
    }
    return nodes + (Math.min(series, MAX_CHART_SERIES) + 2) * longest;
}

// ── The spec ────────────────────────────────────────────────────────────────────────────────────────────────────

// The prefixes this reader understands in a Requires. A Choice that needs more, such as c14's style, falls back.
const alternative = alternativeFor(new Set(['c', 'a', 'r']));

const UNSUPPORTED = new Error('unsupported chart');
// A chart past the spec's caps on points or series. Eigen draws its kind, so it is told apart from one it can't draw.
const TOO_LARGE = new Error('chart too large');

function unsupported(): never {
    throw UNSUPPORTED;
}

function tooLarge(): never {
    throw TOO_LARGE;
}

// What readChart takes beside the part: the host's colors, where the data comes from, and the EMU per px of the chart's
// box, which its line widths are read at.
type ChartReadOptions = { theme: DrawingTheme; data: ChartSource; emuPerPx: number };

// Reads the chart as a spec, or as unsupported. Range data that can't be followed is read again from the caches.
export function readChart(root: XmlElement, { theme, data, emuPerPx }: ChartReadOptions): ChartRead {
    const chart = hasXmlName(root, C_NS, 'chartSpace') ? child(root, 'chart') : undefined;
    const groups = chartGroups(child(chart, 'plotArea'));
    const title = chartTitle(chart, groups);
    try {
        const spec = parseChartSpec(
            JSON.stringify({
                ...chartSpec(root, chart, groups, { theme: chartColors(root, theme), data, emuPerPx }),
                title: { text: title },
            }),
        );
        // The spec is built within the caps on what each part holds, so a spec that doesn't parse holds too much.
        return spec ? { spec, simplified: hasColumnGroups(groups) } : tooLarge();
    } catch (error) {
        if (error !== UNSUPPORTED && error !== TOO_LARGE) throw error;
        if (data !== 'cache') return readChart(root, { theme, data: 'cache', emuPerPx });
        // A chart refused for its size names no kind, so its line doesn't read as a kind Eigen can't draw.
        return { unsupported: { title, name: error === TOO_LARGE ? '' : chartName(groups) } };
    }
}

// Whether the file draws several groups of columns. Office draws those over each other and Eigen side by side.
function hasColumnGroups(groups: readonly XmlElement[]): boolean {
    const columns = groups.filter(({ local }) => TYPE_BY_GROUP.get(local) === 'column');
    return columns.filter((group) => child(group, 'ser')).length > 1;
}

function chartSpec(
    root: XmlElement,
    chart: XmlElement | undefined,
    groups: readonly XmlElement[],
    { theme: colors, data, emuPerPx }: ChartReadOptions,
): ChartSpec {
    const axes = plotAxes(child(chart, 'plotArea'));
    const plot = plotGroups(groups, axes);
    const series = orderedSeries(plot);
    if (series.length > MAX_CHART_SERIES) tooLarge();
    const ids = seriesIds(series.map(({ ser }) => ser));
    // A chart without series is of its first group's type.
    const drawn = series.length > 0 ? series.map(({ group }) => group.type) : [plot[0].type];
    const types = canonicalChartTypes(drawn);
    const horizontal = plot[0].sideways;
    const formats = {
        y: valuesFormat('y', axes, plot, series, data),
        y2: valuesFormat('y2', axes, plot, series, data),
    };
    // `dateShift` moves a 1904 part's cached date serials into the 1900 system the sheets count in.
    const dateShift = isOnElement(child(root, 'date1904')) === true ? DAYS_1904 : 0;
    const { read, points } =
        data === 'cache' ? cachedData(series, ids, formats, dateShift) : rangeData(series, ids, data.ranges);
    const { opacity, styles } = seriesStyles(series, types.series, colors, emuPerPx);
    const defaults = defaultChartSpec(types.type, read);
    const { x, y, y2 } = defaults.axes;
    const stackingOf = (type: ChartType, own: ChartStacking) =>
        plot.find((group) => group.type === type)?.stacking ?? own;
    const automatic: ChartSpec = {
        ...defaults,
        chart: {
            type: types.type,
            orientation: horizontal ? 'horizontal' : 'vertical',
            blanks: chartBlanks(chart, drawn),
            fontFamily: chartFont(root),
        },
        axes: {
            x: {
                ...x,
                title: { text: axisTitle(axes.x) },
                visible: axisVisible(axes.x),
                // A bar chart's own direction runs down its side.
                scale: { ...x.scale, reversed: auto(runsMaxMin(axes.x), horizontal) },
            },
            y: readValueAxis(axes.y, y, formats.y),
            y2: readValueAxis(axes.y2, y2, formats.y2),
        },
        plots: {
            ...defaults.plots,
            column: { stacking: stackingOf('column', defaults.plots.column.stacking) },
            area: {
                stacking: stackingOf('area', defaults.plots.area.stacking),
                fillOpacity: opacity ?? defaults.plots.area.fillOpacity,
            },
        },
        series: Object.fromEntries(ids.map((id, i) => [id, styles[i]])),
        points: types.type === 'pie' && series.length > 0 ? { [ids[0]]: slices(series[0], points, colors) } : {},
    };
    return withStatedDefaults(automatic, chart, axes);
}

// A default that depends on what the chart draws is stored only where the file differs from it, so a Type switch brings
// the new type's own. Eigen writes an automatic color as the palette's at its place, so it reads back automatic too.
function auto<T>(value: T, own: T): T | null {
    return value === own ? null : value;
}

// The spec with the legend, gridlines and placement the file states, each left automatic where the chart would draw it
// so anyway.
function withStatedDefaults(spec: ChartSpec, chart: XmlElement | undefined, axes: PlotAxes): ChartSpec {
    const gridlines = (id: ChartValueAxisId) => {
        const axis = axes[id];
        // A pie has no value axis, so it keeps its type's gridlines.
        const visible = axis ? auto(child(axis, 'majorGridlines') !== undefined, chartGridlines(spec, id)) : null;
        return { ...spec.axes[id], gridlines: { visible } };
    };
    const { x } = spec.axes;
    const placement = PLACEMENT_BY_CROSS_BETWEEN.get(val(child(axes.y, 'crossBetween')) ?? '');
    return {
        ...spec,
        legend: { position: auto(legendPosition(child(chart, 'legend')), chartLegendPosition(spec)) },
        axes: {
            x: { ...x, scale: { ...x.scale, placement: auto(placement, chartPlacement(spec)) ?? null } },
            y: gridlines('y'),
            y2: gridlines('y2'),
        },
    };
}

// A CT_DispBlanksAs element without a val means zero. A blank in Excel's area drops to zero whatever the file says,
// while one beside another type stays the gap that type draws.
function chartBlanks(chart: XmlElement | undefined, types: readonly ChartType[]): ChartBlanks {
    const element = child(chart, 'dispBlanksAs');
    const stated = element ? (val(element) ?? 'zero') : 'gap';
    const blanks = CHART_BLANKS.find((option) => option === stated) ?? 'gap';
    return blanks === 'gap' && types.every((type) => type === 'area') ? 'zero' : blanks;
}

// ── The plot's axes and groups ──────────────────────────────────────────────────────────────────────────────────

// The category axis the chart shows, its first and second value axis, and the ones the spec has no place for.
type PlotAxes = {
    x: XmlElement | undefined;
    y: XmlElement | undefined;
    y2: XmlElement | undefined;
    otherCategories: XmlElement[];
    otherValues: XmlElement[];
};

// The axes by the side Eigen draws them on: of two value axes y2 is the one at the far end, else the second listed.
// Excel draws a deleted y2's series on y, so that axis is left out.
function plotAxes(plotArea: XmlElement | undefined): PlotAxes {
    const categories = [...children(plotArea, 'catAx'), ...children(plotArea, 'dateAx')];
    const [first, second, ...otherValues] = children(plotArea, 'valAx');
    const crossed = (axis: XmlElement) => {
        const id = val(child(axis, 'crossAx'));
        return id === undefined ? undefined : categories.find((category) => val(child(category, 'axId')) === id);
    };
    // Each axis' side follows the category axis it crosses, whose far end is its start when it runs maxMin.
    const far = (axis: XmlElement) => (val(child(axis, 'crosses')) === 'max') !== runsMaxMin(crossed(axis));
    const [y, y2] = second && far(first) && !far(second) ? [second, first] : [first, second];
    // The categories show on the one axis the file shows, which of two hidden ones is y's.
    const x = categories.find((axis) => !isDeleted(axis)) ?? (y2 && crossed(y)) ?? categories[0];
    const otherCategories = categories.filter((axis) => axis !== x);
    return { x, y, y2: isDeleted(y2) ? undefined : y2, otherCategories, otherValues };
}

function runsMaxMin(axis: XmlElement | undefined): boolean {
    return val(child(child(axis, 'scaling'), 'orientation')) === 'maxMin';
}

function isDeleted(axis: XmlElement | undefined): boolean {
    return isOnElement(child(axis, 'delete')) === true;
}

// A deleted axis, or one whose tick labels are none, shows no labels.
function axisVisible(axis: XmlElement | undefined): boolean {
    return !isDeleted(axis) && val(child(axis, 'tickLblPos')) !== 'none';
}

function readValueAxis(axis: XmlElement | undefined, own: ChartAxis, format: string | undefined): ChartAxis {
    const scaling = child(axis, 'scaling');
    return {
        ...own,
        title: { text: axisTitle(axis) },
        visible: axisVisible(axis),
        labels: { format: format && format !== 'General' ? chartLabel(format) : null },
        scale: {
            ...own.scale,
            min: numberOf(val(child(scaling, 'min'))),
            max: numberOf(val(child(scaling, 'max'))),
        },
    };
}

// One chart group, such as a c:barChart, with what its series share. A group's c:marker shows its lines' markers, and
// its c:dLbls labels a series without one of its own.
type PlotGroup = {
    element: XmlElement;
    type: ChartType;
    axis: ChartValueAxisId;
    stacking: ChartStacking;
    sideways: boolean;
    markers: boolean;
    labeled: boolean;
};

type PlotSeries = { ser: XmlElement; group: PlotGroup };

const TYPE_BY_GROUP = new Map<string, ChartType>([
    ['barChart', 'column'],
    ['bar3DChart', 'column'],
    ['lineChart', 'line'],
    ['line3DChart', 'line'],
    ['pieChart', 'pie'],
    ['pie3DChart', 'pie'],
    ['areaChart', 'area'],
    ['area3DChart', 'area'],
]);

// The groups, or a refusal where the spec can't draw them together as the file does.
function plotGroups(groups: readonly XmlElement[], axes: PlotAxes): PlotGroup[] {
    // An only value axis is every group's, whatever ids they name.
    const ids = axes.y2 && valueAxisIds(axes);
    const plot = groups.map((group) => plotGroup(group, ids));
    if (plot.length === 0 || (plot.length > 1 && plot.some(({ type }) => type === 'pie'))) unsupported();
    refuseAxes(axes, plot);
    // A bar chart on its side is all bars, on one value axis.
    if (plot.some(({ sideways }) => sideways) && (axes.y2 || !plot.every(({ sideways }) => sideways))) unsupported();
    // The spec stacks a type one way.
    const stackings = new Map(plot.map(({ type, stacking }) => [type, stacking]));
    if (plot.some(({ type, stacking }) => stackings.get(type) !== stacking)) unsupported();
    // Two stacks on one axis would add up to one.
    const stacks = plot.flatMap(({ type, axis, stacking }) => (stacking === 'none' ? [] : `${type} ${axis}`));
    if (new Set(stacks).size < stacks.length) unsupported();
    return plot;
}

function plotGroup(element: XmlElement, ids: ReadonlyMap<string, ChartValueAxisId> | undefined): PlotGroup {
    const type = TYPE_BY_GROUP.get(element.local) ?? unsupported();
    const grouping = val(child(element, 'grouping')) ?? (type === 'line' ? 'standard' : 'clustered');
    // A pie has no grouping, so it reads as clustered. The spec draws no stacked line, so a line chart must be
    // standard.
    const stacking = type === 'line' && grouping !== 'standard' ? undefined : STACKING_BY_GROUPING.get(grouping);
    return {
        element,
        type,
        axis: ids ? groupAxis(element, ids) : 'y',
        stacking: stacking ?? unsupported(),
        sideways: type === 'column' && val(child(element, 'barDir')) === 'bar',
        markers: type === 'line' && isOnElement(child(element, 'marker')) !== false,
        // A pie keeps the labels it always draws.
        labeled: type !== 'pie' && showsValues(child(element, 'dLbls')),
    };
}

function valueAxisIds(axes: PlotAxes): ReadonlyMap<string, ChartValueAxisId> {
    return new Map(
        CHART_VALUE_AXIS_IDS.flatMap((id) => {
            const own = val(child(axes[id], 'axId'));
            return own === undefined ? [] : [[own, id] as const];
        }),
    );
}

// The value axis a group names by its c:axId, beside the category axis it names too.
function groupAxis(group: XmlElement, ids: ReadonlyMap<string, ChartValueAxisId>): ChartValueAxisId {
    for (const named of children(group, 'axId')) {
        const id = ids.get(val(named) ?? '');
        if (id) return id;
    }
    return unsupported();
}

// Refuses a log or reversed value axis, a third one, and beside a second one that no group draws on or that stands at a
// value. The spec has one category axis, so any other must be hidden and run the same way.
function refuseAxes({ x, y, y2, otherCategories, otherValues }: PlotAxes, groups: readonly PlotGroup[]): void {
    const values = [y, y2].flatMap((axis) => axis ?? []);
    if (otherValues.length > 0) unsupported();
    if (values.some((axis) => runsMaxMin(axis) || child(child(axis, 'scaling'), 'logBase'))) unsupported();
    if (y2 && CHART_VALUE_AXIS_IDS.some((id) => groups.every(({ axis }) => axis !== id))) unsupported();
    if (y2 && values.some((axis) => child(axis, 'crossesAt'))) unsupported();
    const reversed = runsMaxMin(x);
    if (!otherCategories.every((axis) => isDeleted(axis) && runsMaxMin(axis) === reversed)) unsupported();
}

// ── The series ──────────────────────────────────────────────────────────────────────────────────────────────────

// The series of every group in their c:order, which runs over the whole plot.
function orderedSeries<G extends { element: XmlElement }>(groups: readonly G[]): { ser: XmlElement; group: G }[] {
    return groups
        .flatMap((group) => children(group.element, 'ser').map((ser) => ({ ser, group })))
        .map((item, i) => ({ ...item, order: nonNegativeInt(val(child(item.ser, 'order'))) ?? i }))
        .sort((a, b) => a.order - b.order);
}

// Each series' style, and the fill opacity its areas share.
function seriesStyles(
    series: readonly PlotSeries[],
    types: readonly (ChartType | null)[],
    colors: DrawingTheme,
    emuPerPx: number,
): { opacity: number | undefined; styles: ChartSeriesStyle[] } {
    const own = series.map(({ ser, group }) => seriesColor(ser, group.type, colors));
    const opacity = areaOpacity(series, own);
    const widths = lineWidths(series, emuPerPx);
    const styles = series.map(({ ser, group }, i): ChartSeriesStyle => {
        const marked = group.markers && val(child(child(ser, 'marker'), 'symbol')) !== 'none';
        // A series shows its values as its own c:dLbls says, else as its group's. A point's own c:dLbl is not read.
        const labels = child(ser, 'dLbls');
        return {
            type: types[i],
            yAxis: group.axis,
            color: auto(group.type === 'area' ? relativeTo(opacity, own[i]) : own[i], chartColor(i)),
            line: {
                smooth: group.type === 'line' && isOnElement(child(ser, 'smooth')) === true,
                widthPx: widths.own[i],
            },
            marker: { visible: auto(marked, chartMarkers(DEFAULT_CHART_SERIES_STYLE)) },
            labels: { visible: labels && group.type !== 'pie' ? showsValues(labels) : group.labeled },
        };
    });
    return { opacity: opacity === undefined ? undefined : Math.round(opacity * 100), styles };
}

function showsValues(labels: XmlElement | undefined): boolean {
    return isOnElement(child(labels, 'delete')) !== true && isOnElement(child(labels, 'showVal')) === true;
}

// The look's one series width in px, the first drawn line's, and each line's own where it differs. With every line
// hidden it is 0, or a combo's first column's or area's outline, undefined when that states none.
function lineWidths(
    series: readonly { ser: XmlElement; group: { type: ChartType | undefined } }[],
    emuPerPx: number,
): { look: number | undefined; own: (number | null)[] } {
    const px = (emu: number) => lookPx(emu, emuPerPx);
    const own = series.map(({ ser, group }) => {
        if (group.type !== 'line') return null;
        const line = lineOf(ser);
        return hidesLine(line) ? 0 : px(emuOf(line) ?? AUTOMATIC_SERIES_WIDTH);
    });
    const filled = series.find(({ group }) => group.type !== 'line');
    const outline = filled && emuOf(lineOf(filled.ser));
    const hidden = filled || series.length === 0 ? outline && px(outline) : 0;
    const look = own.find((width) => width !== null && width > 0) ?? hidden;
    return { look, own: own.map((width) => (width === look ? null : width)) };
}

// The color a series draws in: a line's in its line, or in its markers when that is hidden, and any other's in its fill.
function seriesColor(ser: XmlElement, type: ChartType, colors: DrawingTheme): string {
    const shape = child(ser, 'spPr');
    const line = type === 'line' ? shape && xmlChild(shape, A_NS, 'ln') : undefined;
    const drawn = hidesLine(line) ? child(child(ser, 'marker'), 'spPr') : line;
    return (
        fillColor(type === 'line' ? drawn : shape, colors) ??
        accentColor(nonNegativeInt(val(child(ser, 'idx'))) ?? 0, colors)
    );
}

// An unfilled mark shows its color in its outline.
function fillColor(shape: XmlElement | undefined, colors: DrawingTheme): string | undefined {
    const paint = shape && (xmlChild(shape, A_NS, 'noFill') ? xmlChild(shape, A_NS, 'ln') : shape);
    return drawingColor(paint && xmlChild(paint, A_NS, 'solidFill'), colors);
}

function accentColor(index: number, colors: DrawingTheme): string {
    const slot = index < 6 ? colors.map.get(`accent${index + 1}`) : undefined;
    return (slot && colors.scheme.get(slot)) ?? chartColor(index);
}

// The areas' fill opacity, 0 to 1: the alpha of the most opaque filled one's color.
function areaOpacity(series: readonly PlotSeries[], own: readonly string[]): number | undefined {
    const alphas = series.flatMap(({ ser, group }, i) => {
        if (group.type !== 'area') return [];
        const shape = child(ser, 'spPr');
        return shape && xmlChild(shape, A_NS, 'noFill') ? [] : [alphaOf(own[i])];
    });
    return alphas.length > 0 ? Math.max(...alphas) : undefined;
}

// An area's color keeps its alpha relative to the chart's fill opacity, so series a file fades apart, as Google Sheets
// writes them, still draw apart.
function relativeTo(opacity: number | undefined, color: string): string {
    const share = opacity ? Math.round((alphaOf(color) / opacity) * 255) : 255;
    return share < 255 ? `${color.slice(0, 7)}${share.toString(16).padStart(2, '0')}` : color.slice(0, 7);
}

function alphaOf(color: string): number {
    return color.length === 9 ? Number.parseInt(color.slice(7), 16) / 255 : 1;
}

// A pie's slices are its first series' points. Each takes its c:dPt's color, else the palette's or the series' color as
// c:varyColors says. A slice in its automatic color is left out.
function slices({ ser, group }: PlotSeries, total: number, colors: DrawingTheme): ChartSpec['points'][string] {
    if (total > MAX_CHART_POINTS) tooLarge();
    const points = new Map<number, string>();
    for (const point of children(ser, 'dPt')) {
        const index = nonNegativeInt(val(child(point, 'idx')));
        const color = fillColor(child(point, 'spPr'), colors);
        if (index !== undefined && color) points.set(index, color);
    }
    const vary = isOnElement(child(group.element, 'varyColors')) !== false;
    const own = seriesColor(ser, group.type, colors);
    const colored = Array.from({ length: total }, (_, i): [number, ChartPoint][] => {
        const color = auto(points.get(i) ?? (vary ? accentColor(i, colors) : own), chartColor(i));
        return color === null ? [] : [[i, { color }]];
    });
    return Object.fromEntries(colored.flat());
}

// ── The data ────────────────────────────────────────────────────────────────────────────────────────────────────

// The data, and how many points its first series has room for, which are a pie's slices.
type PlotData = { read: ChartSpec['data']; points: number };
type AxisFormats = Record<ChartValueAxisId, string | undefined>;

// The values' own format on an axis, which their labels show: an axis of shares never gives one. A docx's or pptx's
// values are their caches, and an xlsx's cells carry their own.
function valuesFormat(
    id: ChartValueAxisId,
    axes: PlotAxes,
    groups: readonly PlotGroup[],
    series: readonly PlotSeries[],
    data: ChartSource,
): string | undefined {
    const numFmt = child(axes[id], 'numFmt');
    const linked = !numFmt || isOn(xmlAttr(numFmt, '', 'sourceLinked')) === true;
    const percent = groups.some(({ axis, stacking }) => axis === id && stacking === 'percent');
    if (!linked && !percent) return xmlAttr(numFmt, '', 'formatCode');
    if (data !== 'cache') return undefined;
    const first = series.find(({ group }) => group.axis === id);
    return xmlTrimmedText(child(cacheOf(child(first?.ser, 'val')), 'formatCode'));
}

// The first c:cat the data can use that holds a label, since a file can leave one series' names empty and state them on
// another's, else the first it can use. One it can't use is given only when there is no other.
function categorySource(
    series: readonly PlotSeries[],
    usable: (source: XmlElement) => boolean = () => true,
): XmlElement | undefined {
    const stated = series.flatMap(({ ser }) => child(ser, 'cat') ?? []);
    const sources = stated.filter(usable);
    const named = (source: XmlElement) => cachePoints(cacheOf(source)).some((point) => pointText(point).trim() !== '');
    return sources.find(named) ?? sources[0] ?? stated[0];
}

function cachedData(
    series: readonly PlotSeries[],
    ids: readonly string[],
    formats: AxisFormats,
    dateShift: number,
): PlotData {
    const categories = categorySource(series);
    const shift = (format: string | undefined) => (format && isDateFormat(format) ? dateShift : 0);
    const values = series.map(({ ser, group }) => {
        const shifted = shift(formats[group.axis]);
        return cachedPoints(cacheOf(child(ser, 'val'))).map((point) => {
            const number = numberOf(point);
            return number === null ? null : number + shifted;
        });
    });
    const cache = cacheOf(categories);
    const format = cache?.local.startsWith('num') ? xmlTrimmedText(child(cache, 'formatCode')) : '';
    const labels = cachedPoints(cache).map((point) => {
        const number = format && format !== 'General' ? numberOf(point) : null;
        return chartLabel(number === null ? (point ?? '') : numberDisplay(number + shift(format), format));
    });
    const points = values.reduce((most, row) => Math.max(most, row.length), labels.length);
    return {
        read: {
            source: 'inline',
            categories: categories ? labels : Array.from({ length: points }, (_, i) => String(i + 1)),
            series: series.map(({ ser }, i) => ({ id: ids[i], name: seriesName(ser), values: values[i] })),
        },
        points,
    };
}

function rangeData(
    series: readonly PlotSeries[],
    ids: readonly string[],
    sheetId: (sheetName: string) => string | undefined,
): PlotData {
    const values = series.map(({ ser }) => followed(lineOfCells(child(ser, 'val'), sheetId)));
    const first = values[0] ?? null;
    const across = first !== null && first.column[0] !== first.column[1];
    const names = (source: XmlElement | undefined) => lineOfCells(source, sheetId, across);
    return {
        read: {
            source: 'range',
            categories: followed(names(categorySource(series, (source) => names(source) !== undefined))),
            series: series.map(({ ser }, i) => {
                const name = child(child(ser, 'tx'), 'strRef');
                return {
                    id: ids[i],
                    name: (name && followed(refOfFormula(name, sheetId))) ?? seriesName(ser),
                    values: values[i],
                };
            }),
        },
        points: first ? (first.row[1] - first.row[0] + 1) * (first.column[1] - first.column[0] + 1) : 0,
    };
}

// The row or column of cells a c:cat or c:val names, which is all a sheet chart draws. An empty one names none, and one
// that can't be followed, such as a literal or an area, is undefined.
function lineOfCells(
    source: XmlElement | undefined,
    sheetId: (sheetName: string) => string | undefined,
    across = false,
): CellRangeRef | null | undefined {
    const ref = refOf(source);
    if (!ref) return child(source, 'numLit') || child(source, 'strLit') ? undefined : null;
    const cells = refOfFormula(ref, sheetId);
    if (!cells) return cells;
    const { row, column } = cells;
    // A multi-level ref spans a column per level, or a row per level when the values run across. Its innermost level is
    // the last, which is the one read.
    if (ref.local === 'multiLvlStrRef')
        return across ? { ...cells, row: [row[1], row[1]] } : { ...cells, column: [column[1], column[1]] };
    return row[0] !== row[1] && column[0] !== column[1] ? undefined : cells;
}

function followed(cells: CellRangeRef | null | undefined): CellRangeRef | null {
    return cells === undefined ? unsupported() : cells;
}

// A series' id: Office's c16:uniqueId without its GUID's braces, when it is a valid series id no earlier series took.
// Else x- and the c:idx, else that and the series' place.
function seriesIds(series: readonly XmlElement[]): string[] {
    const ids: string[] = [];
    for (const [i, ser] of series.entries()) {
        const [unique] = elements(child(ser, 'extLst'))
            .flatMap((ext) => xmlChildren(ext, C16_NS, 'uniqueId'))
            .map((element) => xmlAttr(element, '', 'val')?.replace(/^\{(.*)\}$/, '$1'));
        const index = nonNegativeInt(val(child(ser, 'idx'))) ?? i;
        const id = [unique, `x-${index}`].find(
            (candidate) => candidate !== undefined && isChartSeriesId(candidate) && !ids.includes(candidate),
        );
        ids.push(id ?? `x-${index}-${i}`);
    }
    return ids;
}

// Excel's chart title. Without a title element, or with one that has no text, a chart shows its only series' name,
// unless the automatic title was deleted; with more series an empty title element shows a placeholder.
function chartTitle(chart: XmlElement | undefined, groups: readonly XmlElement[]): string {
    const title = child(chart, 'title');
    const text = titleText(child(title, 'tx'));
    if (text !== undefined) return chartLabel(text);
    if (!title && isOnElement(child(chart, 'autoTitleDeleted')) !== false) return '';
    const series = groups.flatMap((group) => children(group, 'ser'));
    if (series.length === 1) return chartLabel(titleText(child(series[0], 'tx')) ?? '');
    return title ? 'Chart Title' : '';
}

// Excel shows a placeholder for an axis title element without text.
function axisTitle(axis: XmlElement | undefined): string {
    const title = child(axis, 'title');
    if (!title) return '';
    return chartLabel(titleText(child(title, 'tx')) ?? 'Axis Title');
}

// A title's text without the spaces at its ends. The writer writes a title as rich text, which reads trimmed, so a
// title from a cell reads the same on a round trip.
function titleText(tx: XmlElement | undefined): string | undefined {
    return cachedText(tx)?.trim();
}

function legendPosition(legend: XmlElement | undefined): LegendPosition {
    if (!legend) return 'none';
    return LEGEND_BY_POSITION.get(val(child(legend, 'legendPos')) ?? 'r') ?? 'right';
}

// Excel names a series without a name by its index.
function seriesName(ser: XmlElement | undefined): string {
    const text = cachedText(child(ser, 'tx'));
    return chartLabel(text ?? `Series${(nonNegativeInt(val(child(ser, 'idx'))) ?? 0) + 1}`);
}

// A c:tx's text: rich text, a literal, or a ref's cached cells, joined as Excel joins a name over several cells. A
// label is one line, so a line break in a cell becomes a space, as one in rich text does.
function cachedText(tx: XmlElement | undefined): string | undefined {
    if (!tx) return undefined;
    const rich = child(tx, 'rich');
    if (rich) return drawingLines(rich).join(' ').trim();
    const literal = child(tx, 'v');
    const points = children(child(child(tx, 'strRef'), 'strCache'), 'pt');
    const text = literal ? xmlText(literal) : points.map(pointText).join(' ');
    return text.replace(/\r?\n|\r/g, ' ');
}

// A c:cat's or c:val's container of points: a ref's cache, or a literal.
function cacheOf(source: XmlElement | undefined): XmlElement | undefined {
    const ref = refOf(source);
    return ref
        ? (child(ref, 'numCache') ?? child(ref, 'strCache') ?? child(ref, 'multiLvlStrCache'))
        : (child(source, 'numLit') ?? child(source, 'strLit'));
}

function refOf(source: XmlElement | undefined): XmlElement | undefined {
    return child(source, 'numRef') ?? child(source, 'strRef') ?? child(source, 'multiLvlStrRef');
}

// A cache's c:pt elements. A multi-level cache gives its innermost level.
function cachePoints(cache: XmlElement | undefined): XmlElement[] {
    return children(child(cache, 'lvl') ?? cache, 'pt');
}

// A cache's points by index, with a missing point undefined. The count comes from the file, so it is checked against the
// cap before anything is built.
function cachedPoints(cache: XmlElement | undefined): (string | undefined)[] {
    const points = cachePoints(cache);
    let total = nonNegativeInt(val(child(cache, 'ptCount')));
    if (total === undefined) {
        total = 0;
        for (const point of points) total = Math.max(total, (nonNegativeInt(xmlAttr(point, '', 'idx')) ?? -1) + 1);
    }
    if (total > MAX_CHART_POINTS) tooLarge();
    const values = new Array<string | undefined>(total).fill(undefined);
    for (const point of points) {
        const index = nonNegativeInt(xmlAttr(point, '', 'idx'));
        if (index !== undefined && index < total) values[index] = pointText(point);
    }
    return values;
}

// A point's c:v as written. A label keeps its spaces, as Excel shows them, and a number reads the same either way.
function pointText(point: XmlElement): string {
    const value = child(point, 'v');
    return value ? xmlText(value) : '';
}

// A ref's cells, null for one Excel shows as #REF!, and undefined for one that can't be followed. Excel leaves a sheet
// name of any script's letters unquoted, so it is split at its last '!' and not by the engine's sheet prefix.
function refOfFormula(
    ref: XmlElement,
    sheetId: (sheetName: string) => string | undefined,
): CellRangeRef | null | undefined {
    const formula = xmlTrimmedText(child(ref, 'f'));
    if (formula.includes('#REF!')) return null;
    const bang = formula.lastIndexOf('!');
    if (bang < 1 || formula.startsWith('(')) return undefined;
    const range = parseA1Range(formula.slice(bang + 1));
    const id = sheetId(unquoteSheetName(formula.slice(0, bang)));
    return range && id !== undefined
        ? { sheetId: id, row: [range.start.row, range.end.row], column: [range.start.column, range.end.column] }
        : undefined;
}

// The Latin typeface of the chart-wide text properties, as a bundled font. A theme font (+mn-lt) or a font Eigen
// doesn't bundle reads as the default.
function chartFont(root: XmlElement): string {
    let latin = child(root, 'txPr');
    for (const local of ['p', 'pPr', 'defRPr', 'latin']) latin = latin && xmlChild(latin, A_NS, local);
    const typeface = latin && xmlAttr(latin, '', 'typeface');
    return (typeface && bundledFont(typeface)) ?? DEFAULT_CHART_FONT;
}

// ── A chart the spec cannot draw ────────────────────────────────────────────────────────────────────────────────

// What a format shows in place of a chart readChart can't draw: which kind it was, and its title.
export function droppedChart({ title, name }: { title: string; name: string }): string[] {
    const label = name ? `${name} ${KIND_NOT_IMPORTED}` : CHART_NOT_IMPORTED;
    return title ? [label, title] : [label];
}

const GROUPINGS = new Map([
    ['stacked', 'Stacked'],
    ['percentStacked', '100% Stacked'],
]);

// PowerPoint's name for a plot's groups. One group is named by its kind with its depth, direction, grouping, markers,
// lines or wireframe. A volume bar group with a stock group is one stock chart, and any other two groups are a combo.
function chartName(groups: readonly XmlElement[]): string {
    const kinds = groups.map((group) => group.local).join(' ');
    const stock = (group: XmlElement) =>
        children(group, 'ser').length === 4 ? 'Open-High-Low-Close' : 'High-Low-Close';
    if (kinds === 'barChart stockChart') return `Volume-${stock(groups[1])}`;
    const [group] = groups;
    if (!group || groups.length > 1) return group ? 'Combo' : '';
    const words = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(' ');
    const option = (local: string) => val(child(group, local));
    const grouping = GROUPINGS.get(option('grouping') ?? '');
    const depth = group.local.includes('3D') && '3-D';
    const [first] = children(group, 'ser');
    const symbol = val(child(child(first, 'marker'), 'symbol'));
    const markers = (automatic: boolean) => (symbol ? symbol !== 'none' : automatic);
    const direction = option('barDir') === 'bar' ? 'Bar' : 'Column';
    switch (group.local) {
        case 'barChart':
        case 'bar3DChart':
            if (depth && option('grouping') === 'standard') return `3-D ${direction}`;
            return words(depth, grouping ?? 'Clustered', direction);
        case 'lineChart':
            return words(
                grouping,
                'Line',
                isOnElement(child(group, 'marker')) !== false && markers(true) && 'with Markers',
            );
        case 'line3DChart':
            return '3-D Line';
        case 'areaChart':
        case 'area3DChart':
            return words(depth, grouping, 'Area');
        case 'pieChart':
            return 'Pie';
        case 'pie3DChart':
            return '3-D Pie';
        case 'doughnutChart':
            return 'Doughnut';
        case 'ofPieChart':
            return option('ofPieType') === 'bar' ? 'Bar of Pie' : 'Pie of Pie';
        case 'scatterChart': {
            // Excel writes lineMarker for every scatter chart it makes, so the series tell which kind it is.
            const style = option('scatterStyle') ?? 'marker';
            const shape = child(first, 'spPr');
            const line = shape && xmlChild(shape, A_NS, 'ln');
            const lines = line ? !xmlChild(line, A_NS, 'noFill') : style !== 'marker' && style !== 'none';
            if (!lines) return 'Scatter';
            const smooth = isOnElement(child(first, 'smooth')) ?? style.startsWith('smooth');
            const marked = markers(style === 'lineMarker' || style === 'smoothMarker');
            return words('Scatter with', smooth ? 'Smooth' : 'Straight', 'Lines', marked && 'and Markers');
        }
        case 'bubbleChart':
            return isOnElement(child(group, 'bubble3D')) ? '3-D Bubble' : 'Bubble';
        case 'radarChart':
            if (option('radarStyle') === 'filled') return 'Filled Radar';
            return words('Radar', markers(option('radarStyle') === 'marker') && 'with Markers');
        case 'stockChart':
            return stock(group);
        case 'surfaceChart':
        case 'surface3DChart':
            return words(isOnElement(child(group, 'wireframe')) && 'Wireframe', depth ? '3-D Surface' : 'Contour');
        default:
            return '';
    }
}

// ── The look ────────────────────────────────────────────────────────────────────────────────────────────────────

// Where a part states no look of its own, Office draws chart style 2's automatic look: a bg1 background, but none
// on a slide, and every line tx1 at a 75% tint, 9525 EMU wide.
const BG1 = automaticShape('<a:solidFill><a:schemeClr val="bg1"/></a:solidFill>');
const NONE = automaticShape('<a:noFill/>');
const AUTOMATIC_BACKGROUND: Record<ChartHost, XmlElement | undefined> = { docx: BG1, xlsx: BG1, pptx: NONE };
// Excel and Word border the chart area in 0.75 pt of #D9D9D9, which PowerPoint leaves out.
const D9D9D9 = automaticShape('<a:solidFill><a:srgbClr val="D9D9D9"/></a:solidFill>');
const AUTOMATIC_BORDER: Record<ChartHost, XmlElement | undefined> = { docx: D9D9D9, xlsx: D9D9D9, pptx: NONE };
const AUTOMATIC_LINE = automaticShape(
    '<a:solidFill><a:schemeClr val="tx1"><a:tint val="75000"/></a:schemeClr></a:solidFill>',
);
// A line series' own width where it states none, 2.25 pt, as Office draws it.
const AUTOMATIC_SERIES_WIDTH = 28575;

function automaticShape(fill: string): XmlElement | undefined {
    return parseXml(`<a:spPr xmlns:a="${A_NS}">${fill}</a:spPr>`) ?? undefined;
}

// The look writeChart maps onto the part, read back from where the writer puts it, Office's automatic look where the
// part states none and flat where no part can say, such as a sketch. `emuPerPx` is EMU per px of the chart's box.
export function readChartPartLook(
    root: XmlElement,
    { theme, emuPerPx, host }: { theme: DrawingTheme; emuPerPx: number; host: ChartHost },
): Omit<ChartLook, 'seed'> {
    const colors = chartColors(root, theme);
    const drawn = (shape: XmlElement | undefined): string | undefined => {
        if (!shape) return undefined;
        if (xmlChild(shape, A_NS, 'noFill')) return TRANSPARENT_COLOR;
        const gradient = xmlChild(shape, A_NS, 'gradFill');
        if (gradient) return gradientMiddle(gradient, colors);
        const pattern = xmlChild(shape, A_NS, 'pattFill');
        return drawingColor(pattern ? xmlChild(pattern, A_NS, 'fgClr') : xmlChild(shape, A_NS, 'solidFill'), colors);
    };
    const px = (emu: number) => lookPx(emu, emuPerPx);
    let text = child(root, 'txPr');
    for (const local of ['p', 'pPr', 'defRPr']) text = text && xmlChild(text, A_NS, local);
    const tx1 = colors.map.get('tx1');
    const background = drawn(child(root, 'spPr')) ?? drawn(AUTOMATIC_BACKGROUND[host]);
    const border = lineOf(root);
    const plotArea = child(child(root, 'chart'), 'plotArea');
    const { x: axis, y } = plotAxes(plotArea);
    const gridlines = child(y, 'majorGridlines');
    const axisLine = lineOf(axis);
    const line = gridlines && drawn(axisLine) === TRANSPARENT_COLOR ? lineOf(gridlines) : axisLine;
    const axisWidth = axis ? px(emuOf(line) ?? DEFAULT_LINE_WIDTH_EMU) : FLAT_CHART_LOOK.axisWidth;
    const groups = chartGroups(plotArea).map((element) => ({ element, type: TYPE_BY_GROUP.get(element.local) }));
    const series = orderedSeries(groups);
    // A line series is its line, so its shape's fill says nothing about the fill of bars.
    const filled = series.find(({ group }) => group.type !== 'line')?.ser;
    const shape = child(filled, 'spPr');
    const outline = shape && xmlChild(shape, A_NS, 'ln');
    const unfilled = outline && xmlChild(shape, A_NS, 'noFill') && drawn(outline) !== TRANSPARENT_COLOR;
    const automatic = series.length === 0 && groups[0]?.type === 'line' ? px(AUTOMATIC_SERIES_WIDTH) : axisWidth;
    return {
        fill: background ? solidFill(background) : FLAT_CHART_LOOK.fill,
        strokeColor: drawn(border) ?? drawn(AUTOMATIC_BORDER[host]) ?? TRANSPARENT_COLOR,
        strokeWidth: px(emuOf(border) ?? DEFAULT_LINE_WIDTH_EMU),
        strokeStyle: FLAT_CHART_LOOK.strokeStyle,
        corners: isOnElement(child(root, 'roundedCorners')) === false ? 'straight' : 'curved',
        roughness: FLAT_CHART_LOOK.roughness,
        color: drawn(text) ?? (tx1 && colors.scheme.get(tx1)) ?? FLAT_CHART_LOOK.color,
        axisColor: (axis && (drawn(line) ?? drawn(AUTOMATIC_LINE))) ?? FLAT_CHART_LOOK.axisColor,
        axisWidth,
        axisStyle: FLAT_CHART_LOOK.axisStyle,
        seriesFillStyle: unfilled ? 'none' : 'solid',
        seriesStrokeWidth: lineWidths(series, emuPerPx).look ?? automatic,
    };
}

// The color halfway along a gradient's stops that show a color, by position, as the writer writes a gradient
// background.
function gradientMiddle(gradient: XmlElement, colors: DrawingTheme): string | undefined {
    const list = xmlChild(gradient, A_NS, 'gsLst');
    const stops = (list ? xmlChildren(list, A_NS, 'gs') : [])
        .map((stop) => ({ color: drawingColor(stop, colors), at: Number(xmlAttr(stop, '', 'pos')) || 0 }))
        .filter((stop) => stop.color !== undefined)
        .sort((a, b) => a.at - b.at);
    const from = stops[0]?.color;
    const to = stops.at(-1)?.color;
    if (!from || !to) return undefined;
    const { color, opacity } = gradientStops(from, to, 3)[1];
    const alpha = Math.round(opacity * 255)
        .toString(16)
        .padStart(2, '0');
    return opacity < 1 ? `${color}${alpha}` : color;
}

// A line's width in the px of the chart's box, to a hundredth.
function lookPx(emu: number, emuPerPx: number): number {
    return Math.round((emu / emuPerPx) * 100) / 100;
}

function lineOf(owner: XmlElement | undefined): XmlElement | undefined {
    const shape = child(owner, 'spPr');
    return shape && xmlChild(shape, A_NS, 'ln');
}

function hidesLine(line: XmlElement | undefined): boolean {
    return line !== undefined && xmlChild(line, A_NS, 'noFill') !== undefined;
}

function emuOf(line: XmlElement | undefined): number | undefined {
    return lineWidthEmu(line && xmlAttr(line, '', 'w'));
}

// ── Elements ────────────────────────────────────────────────────────────────────────────────────────────────────

// The host's colors through the part's own c:clrMapOvr, which replaces the host's color map.
function chartColors(root: XmlElement, theme: DrawingTheme): DrawingTheme {
    const override = child(root, 'clrMapOvr');
    return override ? { scheme: theme.scheme, map: readColorMap(override) } : theme;
}

// A plot area's chart groups, such as its c:barChart and c:lineChart.
function chartGroups(plotArea: XmlElement | undefined): XmlElement[] {
    return elements(plotArea).filter((element) => element.ns === C_NS && element.local.endsWith('Chart'));
}

// An element's children, with each mc:AlternateContent read as the branch this reader understands.
function elements(element: XmlElement | undefined): XmlElement[] {
    return element ? ooxmlElements(element, alternative) : [];
}

function children(element: XmlElement | undefined, local: string): XmlElement[] {
    return elements(element).filter((item) => hasXmlName(item, C_NS, local));
}

function child(element: XmlElement | undefined, local: string): XmlElement | undefined {
    return elements(element).find((item) => hasXmlName(item, C_NS, local));
}

function val(element: XmlElement | undefined): string | undefined {
    return element && xmlAttr(element, '', 'val');
}

function nonNegativeInt(value: string | undefined): number | undefined {
    const number = value?.trim() ? Number(value) : Number.NaN;
    return Number.isInteger(number) && number >= 0 ? number : undefined;
}

function numberOf(value: string | undefined): number | null {
    const number = value?.trim() ? Number(value) : Number.NaN;
    return Number.isFinite(number) ? number : null;
}
