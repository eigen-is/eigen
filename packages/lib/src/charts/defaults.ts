// What a chart reads when it says nothing: Google's defaults for every field, the palette that colors a series or
// slice with no color of its own, and the facts about what its series draw, such as which type, which axis and whether
// it lies on its side. The reader fills a missing or invalid field from defaultChartSpec. A default that depends on
// those facts is null there and resolved here when read, such as the legend's position, so a switch brings its own. The
// layout, the editors and the importers look those up here.

import { EIGEN_ACCENT_COLORS_SHUFFLED } from '../constants/colors';
import { DOCUMENT_FONT } from '../constants/fonts';
import type {
    ChartAxis,
    ChartPlacement,
    ChartPlots,
    ChartSeriesStyle,
    ChartSpec,
    ChartStacking,
    ChartType,
    ChartValueAxisId,
    InlineChartSeries,
    LegendPosition,
    RangeChartSeries,
    StackingChartType,
} from '../types/chart';

// The size Google Docs and Sheets insert a chart at, which fits the default page's 642 px text column. A canvas chart
// starts at a size of its own.
export const CHART_DEFAULT_SIZE = { width: 600, height: 371 };

// Eigen's document font, which a spec that names no font, or a font Eigen doesn't bundle, reads as.
export const DEFAULT_CHART_FONT = DOCUMENT_FONT;

const DEFAULT_VALUE_AXIS: ChartAxis = {
    title: { text: '' },
    visible: true,
    gridlines: { visible: null },
    labels: { format: null },
    scale: { min: null, max: null, reversed: null, placement: null },
};

// Google's axes: a category axis without gridlines and value axes with automatic ones, each shown, none bounded.
const DEFAULT_AXES: ChartSpec['axes'] = {
    x: { ...DEFAULT_VALUE_AXIS, gridlines: { visible: false } },
    y: DEFAULT_VALUE_AXIS,
    y2: DEFAULT_VALUE_AXIS,
};

// Google's area fill is translucent, so a series behind another still shows.
const DEFAULT_PLOTS: ChartPlots = {
    column: { stacking: 'none' },
    line: {},
    area: { stacking: 'none', fillOpacity: 30 },
    pie: {},
};

// A new series, made in Eigen: in the chart's type on its value axis, its color automatic, so the palette colors it by
// position.
export const DEFAULT_CHART_SERIES_STYLE: ChartSeriesStyle = {
    type: null,
    yAxis: 'y',
    color: null,
    line: { smooth: false, widthPx: null },
    marker: { visible: null },
    labels: { visible: false },
};

// What a new chart of this data starts from, and what a missing or invalid field reads as.
export function defaultChartSpec(type: ChartType, data: ChartSpec['data']): ChartSpec {
    return {
        chart: { type, orientation: 'vertical', blanks: 'gap', fontFamily: DEFAULT_CHART_FONT },
        title: { text: '' },
        legend: { position: null },
        axes: DEFAULT_AXES,
        plots: DEFAULT_PLOTS,
        series: Object.fromEntries(data.series.map(({ id }) => [id, DEFAULT_CHART_SERIES_STYLE])),
        points: {},
        data,
    };
}

// The accent colors in the order calendars hand them out, so the first few series and every neighbor stay apart, for a
// color-blind reader too. A series or slice whose color is null draws in the one at its index.
export function chartColor(index: number): string {
    return EIGEN_ACCENT_COLORS_SHUFFLED[index % EIGEN_ACCENT_COLORS_SHUFFLED.length].value;
}

// The types that share one plot, on one pair of axes. Every other type stands alone.
export const CARTESIAN_CHART_TYPES: ReadonlySet<ChartType> = new Set(['column', 'line', 'area']);

// Column and area charts stack their series by their plot's stacking: the types whose plot has one.
export function isStackingChartType(type: ChartType): type is StackingChartType {
    return 'stacking' in DEFAULT_PLOTS[type];
}

export function chartStacking(spec: Pick<ChartSpec, 'plots'>, type: ChartType): ChartStacking {
    return isStackingChartType(type) ? spec.plots[type].stacking : 'none';
}

// The series the chart draws: a range series whose values were deleted draws nothing.
export function drawnChartSeries(spec: ChartSpec): (InlineChartSeries | RangeChartSeries)[] {
    return spec.data.series.filter(({ values }) => values !== null);
}

// A series whose own type can't share the chart's plot draws in the chart's type.
export function chartSeriesType(spec: ChartSpec, id: string): ChartType {
    const { type } = spec.chart;
    const own = chartSeriesStyle(spec, id).type;
    return own && CARTESIAN_CHART_TYPES.has(own) && CARTESIAN_CHART_TYPES.has(type) ? own : type;
}

// A bar chart has one value axis, so a series keeps its y2 there without drawing on it.
export function chartSeriesAxis(spec: ChartSpec, id: string): ChartValueAxisId {
    return isHorizontalChart(spec) ? 'y' : chartSeriesStyle(spec, id).yAxis;
}

// The type of each drawn series, or the chart's own when none draws.
export function drawnChartTypes(spec: ChartSpec): ChartType[] {
    const types = drawnChartSeries(spec).map(({ id }) => chartSeriesType(spec, id));
    return types.length > 0 ? types : [spec.chart.type];
}

// The types the value axis carries. A bar chart has them all on y, and so has a chart without a drawn series.
function drawnTypesOn(spec: ChartSpec, axis: ChartValueAxisId): ChartType[] {
    const drawn = drawnChartSeries(spec);
    if (drawn.length === 0 || isHorizontalChart(spec)) return axis === 'y' ? drawnChartTypes(spec) : [];
    return drawn.flatMap(({ id }) => (chartSeriesStyle(spec, id).yAxis === axis ? [chartSeriesType(spec, id)] : []));
}

export function isValueAxisDrawn(spec: ChartSpec, axis: ChartValueAxisId): boolean {
    return drawnTypesOn(spec, axis).length > 0;
}

// One value axis' gridlines are enough to read a chart by, so the second draws its own only when it stands alone.
export function automaticChartGridlines(spec: ChartSpec, axis: ChartValueAxisId): boolean {
    return axis === 'y' || !isValueAxisDrawn(spec, 'y');
}

export function chartGridlines(spec: ChartSpec, axis: ChartValueAxisId): boolean {
    return spec.axes[axis].gridlines.visible ?? automaticChartGridlines(spec, axis);
}

// Whether the axis shows shares, where 1 is 100%: a drawn series on it is in a 100% stack.
export function isPercentAxis(spec: ChartSpec, axis: ChartValueAxisId): boolean {
    return drawnTypesOn(spec, axis).some((type) => chartStacking(spec, type) === 'percent');
}

// The number format the axis gives its values' labels. On an axis of shares it reads those, so the labels do without.
export function chartValueFormat(spec: ChartSpec, axis: ChartValueAxisId): string | null {
    return isPercentAxis(spec, axis) ? null : spec.axes[axis].labels.format;
}

// Only a chart of columns alone lies on its side: any other keeps the orientation it is given and draws upright.
export function isHorizontalChart(spec: ChartSpec): boolean {
    return spec.chart.orientation === 'horizontal' && drawnChartTypes(spec).every((type) => type === 'column');
}

// Whether the category axis runs from its far end, Excel's maxMin. Google's own way does on a bar chart, down its side.
export function chartRunsMaxMin(spec: ChartSpec): boolean {
    return spec.axes.x.scale.reversed ?? isHorizontalChart(spec);
}

// Whether the categories run against the chart's own way.
export function chartReversed(spec: ChartSpec): boolean {
    return chartRunsMaxMin(spec) !== isHorizontalChart(spec);
}

// The inverse of chartReversed: the direction to store, null for the chart's own way.
export function storedChartDirection(spec: ChartSpec, reversed: boolean): boolean | null {
    return reversed ? !isHorizontalChart(spec) : null;
}

// A pie names its slices beside them, so it has no legend unless the chart asks for one.
export function chartLegendPosition(spec: Pick<ChartSpec, 'chart' | 'legend'>): LegendPosition {
    return spec.legend.position ?? (spec.chart.type === 'pie' ? 'none' : 'top');
}

// Google's and Excel's line and area charts draw no markers unless a series asks for them.
export function chartMarkers(style: ChartSeriesStyle): boolean {
    return style.marker.visible ?? false;
}

// Where a category's points sit on the category axis: on the ticks when only areas draw, reaching the plot's ends as
// Google and Excel draw them, else at its band's center, unless the axis says otherwise.
export function chartPlacement(spec: ChartSpec): ChartPlacement {
    const areas = drawnChartTypes(spec).every((type) => type === 'area');
    return spec.axes.x.scale.placement ?? (areas ? 'onTicks' : 'between');
}

// A series' style by its id, a new series' for one a spec built in memory doesn't style.
export function chartSeriesStyle(spec: Pick<ChartSpec, 'series'>, id: string): ChartSeriesStyle {
    return Object.hasOwn(spec.series, id) ? spec.series[id] : DEFAULT_CHART_SERIES_STYLE;
}

// A point's own color, or null for one that takes the palette's color at its index.
export function chartPointColor(spec: Pick<ChartSpec, 'points'>, id: string, index: number): string | null {
    const points = Object.hasOwn(spec.points, id) ? spec.points[id] : null;
    return points && Object.hasOwn(points, index) ? points[index].color : null;
}
