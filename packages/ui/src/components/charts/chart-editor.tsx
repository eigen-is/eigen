// The chart editor every host's panel shows: Google's Customize rows over one ChartSpec. It knows nothing of
// where the chart lives, such as a canvas element or a sheet. It reads a spec and hands back a change of the
// fields a row edits, which the host applies onto the spec it stores. A typed field writes as the user goes,
// inside the host's gesture (PropertyGestureContext), so a typed title is one undo step. Which series the Series
// section shows is the editor's own state, so a host keys it by chart.

import {
    chartColor,
    chartGridlines,
    chartGridlinesChange,
    chartMarkers,
    chartPointColor,
    chartPresetChange,
    chartPresetOf,
    chartReversed,
    chartSeriesAxis,
    chartSeriesAxisChange,
    chartSeriesStyle,
    chartSeriesType,
    chartSeriesTypeChange,
    chartStacking,
    chartStackingChange,
    drawnChartTypes,
    isHorizontalChart,
    isPercentAxis,
    isStackingChartType,
    isValueAxisDrawn,
    MAX_CHART_LABEL_LENGTH,
    storedChartDirection,
} from '@workspace/lib/charts';
import type {
    ChartLook,
    ChartSeriesStyle,
    ChartSpec,
    ChartSpecChange,
    ChartSpecOp,
    ChartStacking,
    ChartValueAxisId,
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
    WidthRow,
} from '@workspace/ui/components/properties-panel';
import { Table } from 'lucide-react';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { ChartDataDialog } from './chart-data-dialog';
import { SeriesLookRows } from './chart-look-sections';
import { CHART_TYPE_OPTIONS, SERIES_TYPE_OPTIONS } from './chart-types';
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

// A series id holds letters, digits, - and _, so this one is none.
const ALL_SERIES = '*';
const SERIES_AXIS_OPTIONS: { value: ChartValueAxisId; label: string }[] = [
    { value: 'y', label: 'Left axis' },
    { value: 'y2', label: 'Right axis' },
];

type ChartEditorProps = {
    spec: ChartSpec;
    // As stored, which Edit data reads for keys this build doesn't know.
    stored: StoredChartSpec;
    onChange: (change: ChartSpecChange) => void;
    look: ChartLook;
    onLookChange: (patch: Partial<ChartLook>) => void;
    // A sheet's resolved categories, which name a range chart's pie slices, and its series names, one per
    // series in the spec.
    categories?: string[];
    seriesNames?: string[];
    // A host whose double-click opens the same Edit data (Docs) opens it itself.
    onEditData?: () => void;
    // The host's actions on the chart (the canvas's Convert to shapes), at the end of the Chart section.
    children?: ReactNode;
};

export function ChartEditor({
    spec,
    stored,
    onChange,
    look,
    onLookChange,
    categories,
    seriesNames,
    onEditData,
    children,
}: ChartEditorProps) {
    const [dataOpen, setDataOpen] = useState(false);
    const [pickedId, setPickedId] = useState(ALL_SERIES);
    const { data } = spec;
    const pie = spec.chart.type === 'pie';
    // A bar chart lies on its side, so its value axis is the horizontal one.
    const horizontal = isHorizontalChart(spec);
    const stackingTypes = drawnChartTypes(spec).filter(isStackingChartType);

    // A range series whose values were deleted draws nothing, so it has no row and no say in the Data labels box, which
    // a chart without a drawn series doesn't show. The others keep the number and the color of their place in the data.
    const drawn = data.series.flatMap(({ id, name, values }, i) =>
        values === null
            ? []
            : [{ id, name: seriesNames?.[i] || (typeof name === 'string' && name) || `Series ${i + 1}`, index: i }],
    );
    const picked = drawn.length > 1 ? drawn.find(({ id }) => id === pickedId) : undefined;
    // The series the section's rows edit. One series alone has no select to pick it in, so its Type shows beside the
    // chart's rows.
    const shown = picked ? [picked] : drawn;
    const ids = shown.map(({ id }) => id);

    // The look each series draws in, its own line width in place of the chart's.
    const looks = drawn.map(({ id }) => ({
        ...look,
        seriesStrokeWidth: ownLineWidth(spec, id) ?? look.seriesStrokeWidth,
    }));
    const setSeriesLook = (patch: Partial<ChartLook>) => {
        onLookChange(patch);
        if (patch.seriesStrokeWidth === undefined) return;
        const own = drawn.filter(({ id }) => ownLineWidth(spec, id) !== null);
        if (own.length > 0) onChange(own.map(({ id }) => set(['series', id, 'line', 'widthPx'], null)));
    };

    // A pie's slices are its first series with values' points, so a range pie whose values were all deleted has none.
    // Without the sheet's resolved categories its slices go by number.
    const pieId = drawn.at(0)?.id;
    const colored = pieId && Object.hasOwn(spec.points, pieId) ? Object.keys(spec.points[pieId]).map(Number) : [];
    const sliceLabels = (
        data.source === 'inline'
            ? data.categories
            : (categories ?? Array.from({ length: Math.max(-1, ...colored) + 1 }, () => ''))
    ).map((category, i) => category || `Slice ${i + 1}`);

    const setSliceColor = (id: string, index: number, color: string | null) =>
        onChange([set(['points', id, String(index), 'color'], color)]);

    const categoryRows = (name: AxisName) => (
        <AxisRows spec={spec} axis="x" name={name} onChange={onChange}>
            <PropertyCheckbox
                label="Reverse axis order"
                aria-label={`${name}: Reverse axis order`}
                checked={chartReversed(spec)}
                onCheckedChange={(reversed) =>
                    onChange([set(['axes', 'x', 'scale', 'reversed'], storedChartDirection(spec, reversed))])
                }
            />
        </AxisRows>
    );
    const valueRows = (name: AxisName, axis: ChartValueAxisId) => (
        <ValueAxisRows spec={spec} axis={axis} name={name} onChange={onChange} />
    );

    return (
        <>
            <PropertySection title="Chart">
                <MergedSelect
                    label="Type"
                    value={chartPresetOf(spec)}
                    options={CHART_TYPE_OPTIONS.map((option) => ({
                        ...option,
                        disabled: option.value === 'combo' && drawn.length < 2,
                    }))}
                    onChange={(preset) => onChange(chartPresetChange(spec, preset))}
                />
                {stackingTypes.length > 0 && (
                    <MergedSelect
                        label="Stacking"
                        value={getMergedValue(stackingTypes, (type) => chartStacking(spec, type))}
                        options={STACKING_OPTIONS}
                        onChange={(stacking) => onChange(chartStackingChange(spec, stacking))}
                    />
                )}
                <PropertyRow label="Title" aria-label="Chart title">
                    <PropertyTextInput
                        value={spec.title.text}
                        placeholder="Chart title"
                        maxLength={MAX_CHART_LABEL_LENGTH}
                        onChange={(text) => onChange([set(['title', 'text'], text)])}
                    />
                </PropertyRow>
                <MergedSelect
                    label="Legend"
                    value={spec.legend.position ?? 'auto'}
                    options={LEGEND_OPTIONS}
                    onChange={(position) =>
                        onChange([set(['legend', 'position'], position === 'auto' ? null : position)])
                    }
                />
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
                    {horizontal ? valueRows('Horizontal axis', 'y') : categoryRows('Horizontal axis')}
                </PropertySection>
            )}
            {!pie && (horizontal || isValueAxisDrawn(spec, 'y')) && (
                <PropertySection title="Vertical axis">
                    {horizontal ? categoryRows('Vertical axis') : valueRows('Vertical axis', 'y')}
                </PropertySection>
            )}
            {!pie && isValueAxisDrawn(spec, 'y2') && (
                <PropertySection title="Right vertical axis">{valueRows('Right vertical axis', 'y2')}</PropertySection>
            )}

            {pie ? (
                <PropertySection title="Slices">
                    <SeriesLookRows charts={[look]} onChange={onLookChange} />
                    {pieId &&
                        sliceLabels.map((label, i) => {
                            const color = chartPointColor(spec, pieId, i);
                            return (
                                <ColorRow
                                    key={i}
                                    label={label}
                                    aria-label={`${label}: Color`}
                                    value={color ?? chartColor(i)}
                                    onChange={(value) => setSliceColor(pieId, i, value)}
                                    automatic={{ active: color === null, onReset: () => setSliceColor(pieId, i, null) }}
                                />
                            );
                        })}
                </PropertySection>
            ) : (
                <PropertySection title="Series">
                    {drawn.length > 1 && (
                        <MergedSelect
                            label="Series"
                            value={picked?.id ?? ALL_SERIES}
                            options={[
                                { value: ALL_SERIES, label: 'All series' },
                                ...drawn.map(({ id, name }) => ({ value: id, label: name })),
                            ]}
                            onChange={setPickedId}
                        />
                    )}
                    {/* A bar chart has one type and one value axis, so its series have no choice of either. */}
                    {!horizontal && ids.length > 0 && <SeriesPlotRows spec={spec} ids={ids} onChange={onChange} />}
                    {picked ? (
                        <>
                            {chartSeriesType(spec, picked.id) !== 'column' && (
                                <SeriesWidthRow spec={spec} {...picked} look={look} onChange={onChange} />
                            )}
                            <SeriesColorRow spec={spec} {...picked} label="Color" onChange={onChange} />
                            <SeriesBoxes spec={spec} ids={ids} onChange={onChange} />
                        </>
                    ) : (
                        <>
                            <SeriesLookRows charts={looks.length > 0 ? looks : [look]} onChange={setSeriesLook} />
                            <SeriesBoxes spec={spec} ids={ids} onChange={onChange} />
                            {drawn.map((series) => (
                                <SeriesColorRow
                                    key={series.id}
                                    spec={spec}
                                    {...series}
                                    label={series.name}
                                    onChange={onChange}
                                />
                            ))}
                        </>
                    )}
                </PropertySection>
            )}
        </>
    );
}

// A bar chart swaps which section holds which axis, so the rows take their section's name.
type AxisName = 'Horizontal axis' | 'Vertical axis' | 'Right vertical axis';

type SpecRowsProps = Pick<ChartEditorProps, 'spec' | 'onChange'>;

type AxisRowsProps = SpecRowsProps & { axis: 'x' | ChartValueAxisId; name: AxisName; children: ReactNode };

function AxisRows({ spec, axis, name, onChange, children }: AxisRowsProps) {
    const { title, visible } = spec.axes[axis];
    return (
        <>
            <PropertyRow label="Title" aria-label={`${name}: Title`}>
                <PropertyTextInput
                    value={title.text}
                    placeholder={`${name} title`}
                    maxLength={MAX_CHART_LABEL_LENGTH}
                    onChange={(text) => onChange([set(['axes', axis, 'title', 'text'], text)])}
                />
            </PropertyRow>
            <PropertyCheckbox
                label="Show axis"
                aria-label={`${name}: Show axis`}
                checked={visible}
                onCheckedChange={(next) => onChange([set(['axes', axis, 'visible'], next)])}
            />
            {children}
        </>
    );
}

function ValueAxisRows({ spec, axis, name, onChange }: SpecRowsProps & { axis: ChartValueAxisId; name: AxisName }) {
    const { scale } = spec.axes[axis];
    // A 100% stack's min and max are fractions of the whole, Excel's c:min and c:max, shown and typed as percents.
    const percent = isPercentAxis(spec, axis);
    const setBound = (end: 'min' | 'max', bound: number | null) => {
        const next = { ...scale, [end]: bound };
        // The reader drops a min at or past the max, so it would not stick.
        if (next.min !== null && next.max !== null && next.min >= next.max) return;
        onChange([set(['axes', axis, 'scale', end], bound)]);
    };
    const boundRow = (label: string, end: 'min' | 'max') => {
        const bound = scale[end];
        return (
            <PropertyRow label={label} aria-label={`${name}: ${label}`}>
                <PropertyNumberInput
                    value={bound === null ? undefined : percent ? toPercent(bound) : bound}
                    placeholder="Auto"
                    onChange={(typed) => setBound(end, percent ? fromPercent(typed) : typed)}
                    onClear={() => setBound(end, null)}
                />
            </PropertyRow>
        );
    };
    return (
        <AxisRows spec={spec} axis={axis} name={name} onChange={onChange}>
            {boundRow('Min', 'min')}
            {boundRow('Max', 'max')}
            <PropertyCheckbox
                label="Gridlines"
                aria-label={`${name}: Gridlines`}
                checked={chartGridlines(spec, axis)}
                onCheckedChange={(visible) => onChange(chartGridlinesChange(spec, axis, visible))}
            />
        </AxisRows>
    );
}

// The width a drawn series' line or area edge has of its own. A column draws none, whatever it kept from when it did.
const ownLineWidth = (spec: ChartSpec, id: string) =>
    chartSeriesType(spec, id) === 'column' ? null : chartSeriesStyle(spec, id).line.widthPx;

type SeriesIdsProps = SpecRowsProps & { ids: string[] };

// The Type of one series, where several have the chart's, and the axis they all draw on.
function SeriesPlotRows({ spec, ids, onChange }: SeriesIdsProps) {
    return (
        <>
            {ids.length === 1 && (
                <MergedSelect
                    label="Type"
                    aria-label="Series type"
                    value={chartSeriesType(spec, ids[0])}
                    options={SERIES_TYPE_OPTIONS}
                    onChange={(type) => onChange(chartSeriesTypeChange(spec, ids[0], type))}
                />
            )}
            <MergedSelect
                label="Axis"
                value={getMergedValue(ids, (id) => chartSeriesAxis(spec, id))}
                options={SERIES_AXIS_OPTIONS}
                onChange={(axis) => onChange(chartSeriesAxisChange(spec, ids, axis))}
            />
        </>
    );
}

type SeriesRowProps = SpecRowsProps & { id: string; name: string };

function SeriesWidthRow({ spec, id, name, look, onChange }: SeriesRowProps & { look: ChartLook }) {
    return (
        <WidthRow
            label="Width"
            aria-label={`${name}: Width`}
            value={ownLineWidth(spec, id) ?? look.seriesStrokeWidth}
            // The chart's own width stores null, so the series follows the chart again.
            onChange={(width) =>
                onChange([set(['series', id, 'line', 'widthPx'], width === look.seriesStrokeWidth ? null : width)])
            }
        />
    );
}

function SeriesColorRow({ spec, id, name, index, label, onChange }: SeriesRowProps & { index: number; label: string }) {
    const { color } = chartSeriesStyle(spec, id);
    const setColor = (value: string | null) => onChange([set(['series', id, 'color'], value)]);
    return (
        <ColorRow
            label={label}
            aria-label={`${name}: Color`}
            value={color ?? chartColor(index)}
            onChange={setColor}
            automatic={{ active: color === null, onReset: () => setColor(null) }}
        />
    );
}

// Only a line draws points or curves, so the boxes for those leave every other series out.
function SeriesBoxes({ spec, ids, onChange }: SeriesIdsProps) {
    const lineIds = ids.filter((id) => chartSeriesType(spec, id) === 'line');
    return (
        <>
            <SeriesBox
                label="Points"
                styles={lineIds.map((id) => chartSeriesStyle(spec, id))}
                isOn={chartMarkers}
                // Off is the automatic value, which stores null.
                onChange={(on) => onChange(lineIds.map((id) => set(['series', id, 'marker', 'visible'], on || null)))}
            />
            <SeriesBox
                label="Smooth"
                styles={lineIds.map((id) => chartSeriesStyle(spec, id))}
                isOn={({ line }) => line.smooth}
                onChange={(on) => onChange(lineIds.map((id) => set(['series', id, 'line', 'smooth'], on)))}
            />
            <SeriesBox
                label="Data labels"
                styles={ids.map((id) => chartSeriesStyle(spec, id))}
                isOn={({ labels }) => labels.visible}
                onChange={(on) => onChange(ids.map((id) => set(['series', id, 'labels', 'visible'], on)))}
            />
        </>
    );
}

type SeriesBoxProps = {
    label: string;
    styles: ChartSeriesStyle[];
    isOn: (style: ChartSeriesStyle) => boolean;
    onChange: (on: boolean) => void;
};

function SeriesBox({ label, styles, isOn, onChange }: SeriesBoxProps) {
    if (styles.length === 0) return null;
    const checked = getMergedValue(styles, isOn) ?? false;
    return <PropertyCheckbox label={label} checked={checked} onCheckedChange={() => onChange(checked !== true)} />;
}
