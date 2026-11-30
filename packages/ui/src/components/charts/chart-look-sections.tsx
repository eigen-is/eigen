// A chart's own look rows, the parts that are not its chart area: the axes and gridlines, the series and the labels,
// each merged across the selected charts. The canvas panel shows them for a selection of charts and ChartSections for
// one chart. One chart's series rows sit in its editor's Series or Slices section, through the editor's slot, so
// only several charts get a Series section here.

import type { ChartLook } from '@workspace/lib/types/chart';
import type { SeriesFillStyle } from '@workspace/lib/vector';
import { round } from '@workspace/lib/vector';
import {
    ColorRow,
    FILL_STYLE_OPTIONS,
    getMergedValue,
    MergedNumberInput,
    MergedSelect,
    PropertyRow,
    PropertySection,
    StrokeRows,
} from '@workspace/ui/components/properties-panel';

const SERIES_FILL_OPTIONS: { value: SeriesFillStyle; label: string }[] = [
    { value: 'none', label: 'None' },
    ...FILL_STYLE_OPTIONS,
];

type ChartLookProps = {
    charts: readonly ChartLook[];
    onChange: (patch: Partial<ChartLook>) => void;
};

export function ChartLookSections({ charts, onChange }: ChartLookProps) {
    return (
        <>
            <PropertySection title="Axes and gridlines">
                <StrokeRows
                    color={getMergedValue(charts, (chart) => chart.axisColor)}
                    width={getMergedValue(charts, (chart) => chart.axisWidth)}
                    style={getMergedValue(charts, (chart) => chart.axisStyle)}
                    onColor={(axisColor) => onChange({ axisColor })}
                    onWidth={(axisWidth) => onChange({ axisWidth })}
                    onStyle={(axisStyle) => onChange({ axisStyle })}
                />
            </PropertySection>
            {charts.length > 1 && (
                <PropertySection title="Series">
                    <SeriesLookRows charts={charts} onChange={onChange} />
                </PropertySection>
            )}
            <PropertySection title="Labels">
                <ColorRow
                    label="Color"
                    value={getMergedValue(charts, (chart) => chart.color)}
                    onChange={(color) => onChange({ color })}
                />
            </PropertySection>
        </>
    );
}

// The fill of the bars, slices and legend swatches, and the width of the lines and of an unfilled or hatched mark's
// outline.
export function SeriesLookRows({ charts, onChange }: ChartLookProps) {
    const width = getMergedValue(charts, (chart) => chart.seriesStrokeWidth);
    return (
        <>
            <PropertyRow label="Fill">
                <MergedSelect
                    value={getMergedValue(charts, (chart) => chart.seriesFillStyle)}
                    onChange={(seriesFillStyle) => onChange({ seriesFillStyle })}
                    options={SERIES_FILL_OPTIONS}
                />
            </PropertyRow>
            <PropertyRow label="Line width">
                <MergedNumberInput
                    value={typeof width === 'number' ? round(width) : width}
                    onChange={(seriesStrokeWidth) => onChange({ seriesStrokeWidth })}
                    step={1}
                    min={0}
                    max={100}
                />
            </PropertyRow>
        </>
    );
}
