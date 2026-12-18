// The chart spec every chart host stores, such as a canvas element, a Docs node or a sheet's chart, and the change an
// editor hands its host. The API and the apps share these types, so a chart reads the same wherever it is drawn.

import type {
    TextLine,
    VectorChartElement,
    VectorEllipseElement,
    VectorLinearElement,
    VectorPieElement,
    VectorRectangleElement,
} from '../vector/types';

// The marks a chart draws, direction-free: a bar chart is a column chart on its side (ChartOrientation).
export const CHART_TYPES = ['column', 'line', 'pie', 'area'] as const;
// Google's and Excel's bar chart turns its value axis across, Excel's barDir. Only a column chart draws it.
export const CHART_ORIENTATIONS = ['vertical', 'horizontal'] as const;
export const LEGEND_POSITIONS = ['top', 'bottom', 'left', 'right', 'none'] as const;
// DrawingML dispBlanksAs: how a null value draws.
export const CHART_BLANKS = ['gap', 'zero', 'span'] as const;
// Excel's grouping: percent stacks each category's values as shares of their absolute sum.
export const CHART_STACKINGS = ['none', 'stacked', 'percent'] as const;
// Excel's crossBetween: a category's point at its band's center, or on the tick between bands, so the first and last
// points reach the plot's ends.
export const CHART_PLACEMENTS = ['between', 'onTicks'] as const;

// What the Type switch and Insert → Chart offer, in Google's order. Bar is a column chart on its side, and Combo a mix of
// types, which no chart stores: a chart is a combo when its series draw more than one.
export const CHART_PRESETS = ['bar', 'column', 'line', 'area', 'combo', 'pie'] as const;

export type ChartType = (typeof CHART_TYPES)[number];
export type ChartPresetName = (typeof CHART_PRESETS)[number];
type ChartOrientation = (typeof CHART_ORIENTATIONS)[number];
export type LegendPosition = (typeof LEGEND_POSITIONS)[number];
export type ChartBlanks = (typeof CHART_BLANKS)[number];
export type ChartStacking = (typeof CHART_STACKINGS)[number];
export type ChartPlacement = (typeof CHART_PLACEMENTS)[number];

// Sheets only. Zero-based, inclusive, row[0] <= row[1] and column[0] <= column[1].
export type CellRangeRef = { sheetId: string; row: [number, number]; column: [number, number] };

// The first and the second value axis. Fixed, never minted, so two peers who each add the second write the same key.
export const CHART_VALUE_AXIS_IDS = ['y', 'y2'] as const;

export type ChartValueAxisId = (typeof CHART_VALUE_AXIS_IDS)[number];

// `reversed` is Excel's direction, true from the far end (maxMin), turning a band's series with it. A null `gridlines`,
// `reversed` or `placement` is the chart's own, so a Type or orientation switch brings its own.
export type ChartAxis = {
    title: { text: string };
    visible: boolean;
    gridlines: { visible: boolean | null };
    labels: { format: string | null };
    scale: { min: number | null; max: number | null; reversed: boolean | null; placement: ChartPlacement | null };
};

type ChartStackingPlot = { stacking: ChartStacking };
// A type with no options of its own takes none, so a key written there is a type error.
type ChartPlotWithout = { readonly [key: string]: never };

// Each type's own options, which every series drawn in that type shares, and only those: a type that stacks has a
// stacking, and an area's fill draws at fillOpacity percent under its top edge in the full color.
export type ChartPlots = {
    column: ChartStackingPlot;
    line: ChartPlotWithout;
    area: ChartStackingPlot & { fillOpacity: number };
    pie: ChartPlotWithout;
};

export type StackingChartType = { [T in ChartType]: ChartPlots[T] extends ChartStackingPlot ? T : never }[ChartType];

// A null color is the palette's at the series' index (chartColor), so deleting a series shifts the ones after it. A
// null type is the chart's, a null marker the type's own, and a null line width the look's, where 0 draws no line.
export type ChartSeriesStyle = {
    type: ChartType | null;
    yAxis: ChartValueAxisId;
    color: string | null;
    line: { smooth: boolean; widthPx: number | null };
    marker: { visible: boolean | null };
    labels: { visible: boolean };
};

// One point's style over its series', by the point's index. A pie's slices are its first series' points, and a null
// color is automatic: the palette's at the slice's index.
export type ChartPoint = { color: string | null };

// id is stable across a delete or a reorder and unique in its chart, so the styles keyed by it follow their series.
export type InlineChartSeries = { id: string; name: string; values: (number | null)[] };
export type RangeChartSeries = { id: string; name: string | CellRangeRef; values: CellRangeRef | null };

export type InlineChartData = { source: 'inline'; categories: string[]; series: InlineChartSeries[] };
export type RangeChartData = { source: 'range'; categories: CellRangeRef | null; series: RangeChartSeries[] };

// Each of the eight parts is a record, so a new option nests in one. A null legend position is the type's own.
export type ChartSpec = {
    chart: { type: ChartType; orientation: ChartOrientation; blanks: ChartBlanks; fontFamily: string };
    title: { text: string };
    legend: { position: LegendPosition | null };
    axes: Record<'x' | ChartValueAxisId, ChartAxis>;
    plots: ChartPlots;
    series: Record<string, ChartSeriesStyle>;
    points: Record<string, Record<number, ChartPoint>>;
    data: InlineChartData | RangeChartData;
};

// Each part is stored apart, as one JSON string, so two peers who edit two parts both keep their edit. The set never
// grows: a later option nests in a part.
export const CHART_SPEC_PARTS = [
    'chart',
    'title',
    'legend',
    'axes',
    'plots',
    'series',
    'points',
    'data',
] as const satisfies readonly (keyof ChartSpec)[];

export type ChartSpecPart = (typeof CHART_SPEC_PARTS)[number];

// A part's key on the record a host stores, an element, a node's attributes or a sheet's chart: specChart … specData.
export type ChartSpecPartKey<P extends ChartSpecPart = ChartSpecPart> = `spec${Capitalize<P>}`;

// Spelled out, since a capital made at run time types as a string; the type holds each to its part's.
export const CHART_SPEC_PART_KEY = {
    chart: 'specChart',
    title: 'specTitle',
    legend: 'specLegend',
    axes: 'specAxes',
    plots: 'specPlots',
    series: 'specSeries',
    points: 'specPoints',
    data: 'specData',
} as const satisfies { [P in ChartSpecPart]: ChartSpecPartKey<P> };

export const CHART_SPEC_PART_KEYS = Object.values(CHART_SPEC_PART_KEY);

const PART_KEYS: ReadonlySet<string> = new Set(CHART_SPEC_PART_KEYS);

export function isChartSpecPartKey(key: string): key is ChartSpecPartKey {
    return PART_KEYS.has(key);
}

// A chart's parts as a host stores them and the clipboard carries them: each part's JSON text, parsed or not.
export type ChartSpecTexts = { readonly [K in ChartSpecPartKey]?: string };

// A stored spec as JSON.parse made it, whole or a part at a time, unvalidated: every key a peer stored, this build's or
// a newer one's.
export type StoredChartSpec = { readonly [key: string]: unknown };

// An edit of a chart, as ops on paths into its stored spec, so what an editor didn't touch stays as stored. An array is
// a leaf, set whole.
export type ChartSpecOp = { op: 'set'; path: string[]; value: unknown } | { op: 'remove'; path: string[] };
export type ChartSpecChange = ChartSpecOp[];

// A chart's data with its ranges resolved: inline data as stored, or the values a sheet reads from its ranges.
export type ChartData = { categories: string[]; series: InlineChartSeries[] };
// Why a sheet's range chart has no data. 'ref': every series was deleted, or a ref names a missing sheet or
// spans rows and columns, Excel's #REF.
export type ChartDataError = 'ref' | 'too-many-points';

// A chart's look: the fields a canvas chart element paints with, which a doc's and a sheet's chart store under the
// same names beside the spec. Opacity is a canvas layer's, not the chart's.
export const CHART_LOOK_FIELDS = [
    'fill',
    'strokeColor',
    'strokeWidth',
    'strokeStyle',
    'corners',
    'roughness',
    'seed',
    'color',
    'axisColor',
    'axisWidth',
    'axisStyle',
    'seriesFillStyle',
    'seriesStrokeWidth',
] as const satisfies readonly (keyof VectorChartElement)[];

export type ChartLook = Pick<VectorChartElement, (typeof CHART_LOOK_FIELDS)[number]>;

// One line of chart text, turned 0, -45 or -90 degrees; Convert to shapes takes its y as a rich-text box's top.
export type ChartLabel = TextLine;

// A tick and a data label read in their value axis' own format, else in its source format, which a sheet reads from its
// cells. The data labels on an axis of shares skip the axis format, which reads shares.
export type ChartLayoutInput = {
    id: string;
    spec: ChartSpec;
    data: ChartData;
    width: number;
    height: number;
    look: ChartLook;
    sourceFormats?: Partial<Record<ChartValueAxisId, string>>;
};

// The box and look every layout starts from, a message's included.
export type ChartBox = Pick<ChartLayoutInput, 'id' | 'width' | 'height' | 'look'>;

// A chart outside a canvas, in a document or on a sheet: spec null for one that doesn't parse, and data the
// sheet's resolved ranges or why it has none; inline data draws without it. No look draws flat.
export type ChartSpecSvgInput = {
    id: string;
    spec: ChartSpec | null;
    data?: ChartData | ChartDataError;
    width: number;
    height: number;
    look?: ChartLook;
    sourceFormats?: ChartLayoutInput['sourceFormats'];
};

// The elements a chart draws with: rectangles, lines, marker ellipses and pie slices.
export type ChartShape =
    | VectorRectangleElement
    | (VectorLinearElement & { type: 'line' })
    | VectorEllipseElement
    | VectorPieElement;

// shapes are in paint order: background, gridlines, bars, slices or area fills, lines, markers, baseline, legend
// swatches.
export type ChartLayout = { shapes: ChartShape[]; labels: ChartLabel[] };
