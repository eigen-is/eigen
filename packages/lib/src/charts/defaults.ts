// What a chart reads when it says nothing: Google's defaults for every field, the palette that colors a series or
// slice with no color of its own, Insert → Chart's sample, and the facts about each type, such as which stack. The
// reader fills a missing or invalid field from defaultChartSpec. A default that depends on the type or orientation is
// null there and resolved here when read, such as the legend's position, so a switch brings its own. The layout, the
// editors and the importers look those up here.

import { EIGEN_ACCENT_COLORS_SHUFFLED } from '../constants/colors';
import { DOCUMENT_FONT } from '../constants/fonts';
import type {
    ChartAxis,
    ChartPlacement,
    ChartPlots,
    ChartPreset,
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

// Insert → Chart's sample, one dataset for every type since the Type switch keeps the data: the share of a source's
// light per 100 nm bin from 300 to 1000 nm, Planck's law at 5772 K (Sun), 2700 K (bulb) and 10000 K (hot star), each
// source summing to 100, so the bars compare and the peak moves with temperature. A pie draws the Sun. Its labels draw in
// the host's font.
export function sampleChartSpec({ type, orientation }: ChartPreset, fontFamily = DEFAULT_CHART_FONT): ChartSpec {
    const categories = ['300–400', '400–500', '500–600', '600–700', '700–800', '800–900', '900–1000'];
    const sources = [
        { name: 'Sun', values: [13.1, 18.3, 18.6, 16.5, 13.7, 11.0, 8.8] },
        { name: 'Bulb (incandescent)', values: [0.3, 2.5, 7.5, 14.3, 20.9, 25.8, 28.7] },
        { name: 'Hot star', values: [32.4, 23.8, 16.2, 11.0, 7.5, 5.3, 3.8] },
    ];
    const defaults = defaultChartSpec(type, {
        source: 'inline',
        categories,
        series: (type === 'pie' ? sources.slice(0, 1) : sources).map((source, i) => ({ ...source, id: `s-${i + 1}` })),
    });
    const { x, y, y2 } = defaults.axes;
    return {
        ...defaults,
        chart: { ...defaults.chart, orientation, fontFamily },
        title: { text: "Where a star's light goes" },
        axes: {
            x: { ...x, title: { text: 'Wavelength (nm)' } },
            y: { ...y, title: { text: 'Share of light, 300–1000 nm (%)' } },
            y2,
        },
    };
}

// The accent colors in the order calendars hand them out, so the first few series and every neighbor stay apart, for a
// color-blind reader too. A series or slice whose color is null draws in the one at its index.
export function chartColor(index: number): string {
    return EIGEN_ACCENT_COLORS_SHUFFLED[index % EIGEN_ACCENT_COLORS_SHUFFLED.length].value;
}

// The types that share one plot, on one pair of axes. Every other type stands alone, so a series of another family
// draws in the chart's type.
const CARTESIAN_CHART_TYPES: ReadonlySet<ChartType> = new Set(['column', 'line', 'area']);

export function chartFamily(type: ChartType): 'cartesian' | ChartType {
    return CARTESIAN_CHART_TYPES.has(type) ? 'cartesian' : type;
}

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

export function chartSeriesType(spec: ChartSpec, id: string): ChartType {
    return chartSeriesStyle(spec, id).type ?? spec.chart.type;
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

// The types the value axis carries. A chart without a drawn series has its own type on y.
function drawnTypesOn(spec: ChartSpec, axis: ChartValueAxisId): ChartType[] {
    const drawn = drawnChartSeries(spec);
    if (drawn.length === 0) return axis === 'y' ? [spec.chart.type] : [];
    return drawn.flatMap(({ id }) => (chartSeriesAxis(spec, id) === axis ? [chartSeriesType(spec, id)] : []));
}

// One value axis' gridlines are enough to read a chart by, so the second draws its own only when it stands alone.
export function chartGridlines(spec: ChartSpec, axis: ChartValueAxisId): boolean {
    return spec.axes[axis].gridlines.visible ?? (axis === 'y' || drawnTypesOn(spec, 'y').length === 0);
}

// Whether the axis shows shares, where 1 is 100%: a drawn series on it is in a 100% stack.
export function isPercentAxis(spec: ChartSpec, axis: ChartValueAxisId): boolean {
    return drawnTypesOn(spec, axis).some((type) => chartStacking(spec, type) === 'percent');
}

// Only a chart of columns alone lies on its side: any other keeps the orientation it is given and draws upright.
export function isHorizontalChart(spec: ChartSpec): boolean {
    return spec.chart.orientation === 'horizontal' && drawnChartTypes(spec).every((type) => type === 'column');
}

// Whether the categories run against the orientation's own way, Google's: left to right, and down a bar chart's side.
// The stored direction is Excel's, whose minMax runs from the origin, up a bar chart's side.
export function chartReversed(spec: ChartSpec): boolean {
    const horizontal = isHorizontalChart(spec);
    return (spec.axes.x.scale.reversed ?? horizontal) !== horizontal;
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
