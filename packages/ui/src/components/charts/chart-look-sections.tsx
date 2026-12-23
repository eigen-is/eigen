// A chart's own look rows, the parts that are not its chart area: the axes and gridlines, the series and the labels,
// each merged across the selected charts. They follow the chart editor wherever a chart is edited, such as the canvas
// panel's chart section. The axes rows show while one of the charts has axes, which a pie has not. The chart editor
// draws one chart's series rows in its own Series or Slices section, so only several charts get a Series section here.

import type { ChartLook } from '@workspace/lib/types/chart';
import type { SeriesFillStyle } from '@workspace/lib/vector';
import {
    ColorRow,
    FILL_STYLE_OPTIONS,
    getMergedValue,
    MergedSelect,
    PropertySection,
    StrokeRows,
    WidthRow,
} from '@workspace/ui/components/properties-panel';

const SERIES_FILL_OPTIONS: { value: SeriesFillStyle; label: string }[] = [
    { value: 'none', label: 'None' },
    ...FILL_STYLE_OPTIONS,
];

type ChartLookProps = {
    charts: readonly ChartLook[];
    onChange: (patch: Partial<ChartLook>) => void;
};

export function ChartLookSections({ charts, hasAxes, onChange }: ChartLookProps & { hasAxes: boolean }) {
    return (
        <>
            {hasAxes && (
                <PropertySection title="Axes and gridlines">
                    <StrokeRows
                        name="Axes and gridlines"
                        color={getMergedValue(charts, (chart) => chart.axisColor)}
                        width={getMergedValue(charts, (chart) => chart.axisWidth)}
                        style={getMergedValue(charts, (chart) => chart.axisStyle)}
                        onColor={(axisColor) => onChange({ axisColor })}
                        onWidth={(axisWidth) => onChange({ axisWidth })}
                        onStyle={(axisStyle) => onChange({ axisStyle })}
                    />
                </PropertySection>
            )}
            {charts.length > 1 && (
                <PropertySection title="Series">
                    <SeriesLookRows charts={charts} onChange={onChange} />
                </PropertySection>
            )}
            <PropertySection title="Labels">
                <ColorRow
                    label="Color"
                    aria-label="Label color"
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
    return (
        <>
            <MergedSelect
                label="Fill"
                value={getMergedValue(charts, (chart) => chart.seriesFillStyle)}
                onChange={(seriesFillStyle) => onChange({ seriesFillStyle })}
                options={SERIES_FILL_OPTIONS}
            />
            <WidthRow
                label="Width"
                aria-label="Series width"
                value={getMergedValue(charts, (chart) => chart.seriesStrokeWidth)}
                onChange={(seriesStrokeWidth) => onChange({ seriesStrokeWidth })}
            />
        </>
    );
}
