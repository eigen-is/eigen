// The chart editor every host's panel shows: Google's Customize rows over one ChartSpec. It knows nothing of
// where the chart lives, such as a canvas element or a sheet. It reads a spec and hands back a change of the
// fields a row edits, which the host applies onto the spec it stores. A typed field writes as the user goes,
// inside the host's gesture (PropertyGestureContext), so a typed title is one undo step.

import {
    chartColor,
    chartPointColor,
    chartReversed,
    chartSeriesStyle,
    chartStacking,
    isHorizontalChart,
    isStackingChartType,
    MAX_CHART_LABEL_LENGTH,
} from '@workspace/lib/charts';
import type {
    ChartAxis,
    ChartPreset,
    ChartSpec,
    ChartSpecChange,
    ChartSpecOp,
    ChartStacking,
    LegendPosition,
    StoredChartSpec,
} from '@workspace/lib/types/chart';
import { LEGEND_POSITIONS } from '@workspace/lib/types/chart';
import { Button } from '@workspace/ui/components/button';
import {
    ColorRow,
    FontRow,
    getMergedValue,
    MergedSelect,
    PropertyCheckbox,
    PropertyNumberInput,
    PropertyRow,
    PropertySection,
    PropertyTextInput,
} from '@workspace/ui/components/properties-panel';
import { Table } from 'lucide-react';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { ChartDataDialog } from './chart-data-dialog';
import { CHART_TYPE_OPTIONS, CHART_TYPE_ROWS, chartTypeName } from './chart-types';
import { fromPercent, toPercent } from './percent';

const LEGEND_LABELS: Record<LegendPosition, string> = {
    top: 'Top',
    bottom: 'Bottom',
    left: 'Left',
    right: 'Right',
    none: 'None',
};
// Auto, last as in Google's list, stores null: the type's own position.
const LEGEND_OPTIONS: { value: LegendPosition | 'auto'; label: string }[] = [
    ...LEGEND_POSITIONS.map((value) => ({ value, label: LEGEND_LABELS[value] })),
    { value: 'auto', label: 'Auto' },
];
// Google's words for Excel's grouping.
const STACKING_OPTIONS: { value: ChartStacking; label: string }[] = [
    { value: 'none', label: 'None' },
    { value: 'stacked', label: 'Standard' },
    { value: 'percent', label: '100%' },
];

const set = (path: string[], value: unknown): ChartSpecOp => ({ op: 'set', path, value });

type ChartEditorProps = {
    spec: ChartSpec;
    // As stored, which Edit data reads for keys this build doesn't know.
    stored: StoredChartSpec;
    onChange: (change: ChartSpecChange) => void;
    // A sheet's resolved categories, which name a range chart's pie slices, and its series names, one per
    // series in the spec.
    categories?: string[];
    seriesNames?: string[];
    // A host whose double-click opens the same Edit data (Docs) opens it itself.
    onEditData?: () => void;
    // The host's series look rows, at the top of the Series or the Slices section.
    seriesLook: ReactNode;
    // The host's actions on the chart (the canvas's Convert to shapes), at the end of the Chart section.
    children?: ReactNode;
};

export function ChartEditor({
    spec,
    stored,
    onChange,
    categories,
    seriesNames,
    onEditData,
    seriesLook,
    children,
}: ChartEditorProps) {
    const [dataOpen, setDataOpen] = useState(false);
    const { data } = spec;
    const { type } = spec.chart;
    const { x, y } = spec.axes;
    const stacking = chartStacking(spec, type);
    const pie = type === 'pie';
    // A bar chart lies on its side, so its value axis is the horizontal one.
    const valueHorizontal = isHorizontalChart(spec.chart);

    // A pie's slices are its first series with values' points, so a range pie whose values were all deleted has none.
    // Without the sheet's resolved categories its slices go by number.
    const pieId = data.series.find((series) => series.values !== null)?.id;
    const colored = pieId && Object.hasOwn(spec.points, pieId) ? Object.keys(spec.points[pieId]).map(Number) : [];
    const sliceLabels = (
        data.source === 'inline'
            ? data.categories
            : (categories ?? Array.from({ length: Math.max(-1, ...colored) + 1 }, () => ''))
    ).map((category, i) => category || `Slice ${i + 1}`);

    // A 100% stack's min and max are fractions of the whole, Excel's c:min and c:max, shown and typed as percents.
    const percent = stacking === 'percent';
    const shownBound = (bound: number | null) => (bound === null ? undefined : percent ? toPercent(bound) : bound);
    const storedBound = (typed: number) => (percent ? fromPercent(typed) : typed);
    // Shares and raw values don't carry over: a raw max of 100 would be 10,000%.
    const unbounded = [set(['axes', 'y', 'scale', 'min'], null), set(['axes', 'y', 'scale', 'max'], null)];

    const setBounds = (bounds: Partial<ChartAxis['scale']>) => {
        const next = { ...y.scale, ...bounds };
        // The reader drops a min at or past the max, so it would not stick.
        if (next.min !== null && next.max !== null && next.min >= next.max) return;
        onChange(Object.entries(bounds).map(([key, value]) => set(['axes', 'y', 'scale', key], value)));
    };

    const setSliceColor = (id: string, index: number, color: string | null) =>
        onChange([set(['points', id, String(index), 'color'], color)]);

    const setSeriesColor = (id: string, color: string | null) => onChange([set(['series', id, 'color'], color)]);

    // A range series whose values were deleted draws nothing, so it has no row and no say in the Data labels box, which
    // a chart without a drawn series doesn't show.
    const drawn = data.series.flatMap((series, i) => (series.values === null ? [] : [{ series, i }]));
    const labels = getMergedValue(drawn, ({ series }) => chartSeriesStyle(spec, series.id).labels.visible) ?? false;
    const setLabels = (visible: boolean) =>
        onChange(drawn.map(({ series }) => set(['series', series.id, 'labels', 'visible'], visible)));

    // An axis's rows take their section's name, since a bar chart swaps which section holds which axis.
    type AxisName = 'Horizontal axis' | 'Vertical axis';
    const showAxisRow = (axis: AxisName, visible: boolean, onVisible: (visible: boolean) => void) => (
        <PropertyCheckbox
            label="Show axis"
            aria-label={`${axis}: Show axis`}
            checked={visible}
            onCheckedChange={onVisible}
        />
    );
    const categoryRows = (axis: AxisName) => (
        <>
            <PropertyRow label="Title">
                <PropertyTextInput
                    value={x.title.text}
                    placeholder={`${axis} title`}
                    maxLength={MAX_CHART_LABEL_LENGTH}
                    onChange={(text) => onChange([set(['axes', 'x', 'title', 'text'], text)])}
                />
            </PropertyRow>
            {showAxisRow(axis, x.visible, (visible) => onChange([set(['axes', 'x', 'visible'], visible)]))}
            <PropertyCheckbox
                label="Reverse axis order"
                aria-label={`${axis}: Reverse axis order`}
                checked={chartReversed(spec)}
                onCheckedChange={(reversed) =>
                    onChange([set(['axes', 'x', 'scale', 'reversed'], reversed ? !valueHorizontal : null)])
                }
            />
        </>
    );

    const valueRows = (axis: AxisName) => (
        <>
            <PropertyRow label="Title">
                <PropertyTextInput
                    value={y.title.text}
                    placeholder={`${axis} title`}
                    maxLength={MAX_CHART_LABEL_LENGTH}
                    onChange={(text) => onChange([set(['axes', 'y', 'title', 'text'], text)])}
                />
            </PropertyRow>
            {showAxisRow(axis, y.visible, (visible) => onChange([set(['axes', 'y', 'visible'], visible)]))}
            <PropertyRow label="Min">
                <PropertyNumberInput
                    value={shownBound(y.scale.min)}
                    placeholder="Auto"
                    onChange={(min) => setBounds({ min: storedBound(min) })}
                    onClear={() => setBounds({ min: null })}
                />
            </PropertyRow>
            <PropertyRow label="Max">
                <PropertyNumberInput
                    value={shownBound(y.scale.max)}
                    placeholder="Auto"
                    onChange={(max) => setBounds({ max: storedBound(max) })}
                    onClear={() => setBounds({ max: null })}
                />
            </PropertyRow>
            <PropertyCheckbox
                label="Gridlines"
                aria-label={`${axis}: Gridlines`}
                checked={y.gridlines.visible}
                onCheckedChange={(visible) => onChange([set(['axes', 'y', 'gridlines', 'visible'], visible)])}
            />
        </>
    );

    // Column and area share their stacking; a 100% switch resets min and max, as the Stacking row does. A turn on or
    // off the chart's side rewrites the stored direction, Excel's, so the categories keep the order the user sees.
    const setPreset = (next: ChartPreset) => {
        const carried = isStackingChartType(type) && isStackingChartType(next.type);
        const nextStacking = carried ? stacking : chartStacking(spec, next.type);
        onChange([
            ...(next.type === type ? [] : [set(['chart', 'type'], next.type)]),
            ...(next.orientation === spec.chart.orientation
                ? []
                : [
                      set(['chart', 'orientation'], next.orientation),
                      set(['axes', 'x', 'scale', 'reversed'], chartReversed(spec) ? !isHorizontalChart(next) : null),
                  ]),
            ...(carried && chartStacking(spec, next.type) !== stacking
                ? [set(['plots', next.type, 'stacking'], stacking)]
                : []),
            ...((nextStacking === 'percent') === percent ? [] : unbounded),
        ]);
    };

    return (
        <>
            <PropertySection title="Chart">
                <PropertyRow label="Type">
                    <MergedSelect
                        value={chartTypeName(spec.chart)}
                        options={CHART_TYPE_OPTIONS}
                        onChange={(name) => setPreset(CHART_TYPE_ROWS[name].preset)}
                    />
                </PropertyRow>
                {isStackingChartType(type) && (
                    <PropertyRow label="Stacking">
                        <MergedSelect
                            value={stacking}
                            options={STACKING_OPTIONS}
                            onChange={(next) =>
                                onChange([
                                    set(['plots', type, 'stacking'], next),
                                    ...((next === 'percent') === percent ? [] : unbounded),
                                ])
                            }
                        />
                    </PropertyRow>
                )}
                <PropertyRow label="Title">
                    <PropertyTextInput
                        value={spec.title.text}
                        placeholder="Chart title"
                        maxLength={MAX_CHART_LABEL_LENGTH}
                        onChange={(text) => onChange([set(['title', 'text'], text)])}
                    />
                </PropertyRow>
                <PropertyRow label="Legend">
                    <MergedSelect
                        value={spec.legend.position ?? 'auto'}
                        options={LEGEND_OPTIONS}
                        onChange={(position) =>
                            onChange([set(['legend', 'position'], position === 'auto' ? null : position)])
                        }
                    />
                </PropertyRow>
                <FontRow
                    value={spec.chart.fontFamily}
                    onChange={(fontFamily) => onChange([set(['chart', 'fontFamily'], fontFamily)])}
                />
                {data.source === 'inline' && (
                    <>
                        <Button
                            variant="outline"
                            size="sm"
                            className="w-full"
                            onClick={onEditData ?? (() => setDataOpen(true))}
                        >
                            <Table /> Edit data
                        </Button>
                        {!onEditData && (
                            <ChartDataDialog
                                spec={{ ...spec, data }}
                                stored={stored}
                                open={dataOpen}
                                onOpenChange={setDataOpen}
                                onSave={onChange}
                            />
                        )}
                    </>
                )}
                {children}
            </PropertySection>

            {!pie && (
                <PropertySection title="Horizontal axis">
                    {valueHorizontal ? valueRows('Horizontal axis') : categoryRows('Horizontal axis')}
                </PropertySection>
            )}
            {!pie && (
                <PropertySection title="Vertical axis">
                    {valueHorizontal ? categoryRows('Vertical axis') : valueRows('Vertical axis')}
                </PropertySection>
            )}

            {pie ? (
                <PropertySection title="Slices">
                    {seriesLook}
                    {pieId &&
                        sliceLabels.map((label, i) => {
                            const color = chartPointColor(spec, pieId, i);
                            return (
                                <ColorRow
                                    key={i}
                                    label={label}
                                    value={color ?? chartColor(i)}
                                    onChange={(picked) => setSliceColor(pieId, i, picked)}
                                    automatic={{ active: color === null, onReset: () => setSliceColor(pieId, i, null) }}
                                />
                            );
                        })}
                </PropertySection>
            ) : (
                <PropertySection title="Series">
                    {seriesLook}
                    {drawn.length > 0 && (
                        <PropertyCheckbox
                            label="Data labels"
                            checked={labels}
                            onCheckedChange={() => setLabels(labels !== true)}
                        />
                    )}
                    {drawn.map(({ series, i }) => {
                        const { color } = chartSeriesStyle(spec, series.id);
                        return (
                            <ColorRow
                                key={series.id}
                                label={
                                    seriesNames?.[i] ||
                                    (typeof series.name === 'string' && series.name) ||
                                    `Series ${i + 1}`
                                }
                                value={color ?? chartColor(i)}
                                onChange={(picked) => setSeriesColor(series.id, picked)}
                                automatic={{ active: color === null, onReset: () => setSeriesColor(series.id, null) }}
                            />
                        );
                    })}
                </PropertySection>
            )}
        </>
    );
}
