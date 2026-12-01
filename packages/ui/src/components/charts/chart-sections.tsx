// A selected chart's own panel sections, the rows one chart shows on the canvas, in the same order: the chart editor
// over its spec with the series look in its Series section, its axes and labels, then its chart area's background,
// border and corners, and the sketch. The host that edits one chart record, such as a doc's chart node, wraps them in
// its own panel. Each row hands back what the host writes: a change of the spec, or the look fields it changed.

import type { ChartLook, ChartSpec, ChartSpecChange, StoredChartSpec } from '@workspace/lib/types/chart';
import { parseFill, serializeFill } from '@workspace/lib/vector';
import { CornersRow, PaintSections, PropertySection } from '@workspace/ui/components/properties-panel';
import type { ReactNode } from 'react';
import { ChartEditor } from './chart-editor';
import { ChartLookSections, SeriesLookRows } from './chart-look-sections';

type ChartSectionsProps = {
    spec: ChartSpec;
    stored: StoredChartSpec;
    onChange: (change: ChartSpecChange) => void;
    look: ChartLook;
    onLookChange: (patch: Partial<ChartLook>) => void;
    // The chart's data has more points than the sketch draws.
    sketchCapped: boolean;
    categories?: string[];
    seriesNames?: string[];
    onEditData?: () => void;
    // The host's rows at the end of the Chart section, where an inline chart's Edit data sits.
    children?: ReactNode;
};

export function ChartSections({
    spec,
    stored,
    onChange,
    look,
    onLookChange,
    sketchCapped,
    categories,
    seriesNames,
    onEditData,
    children,
}: ChartSectionsProps) {
    return (
        <>
            <ChartEditor
                spec={spec}
                stored={stored}
                onChange={onChange}
                categories={categories}
                seriesNames={seriesNames}
                onEditData={onEditData}
                seriesLook={<SeriesLookRows charts={[look]} onChange={onLookChange} />}
            >
                {children}
            </ChartEditor>
            <ChartLookSections charts={[look]} hasAxes={spec.chart.type !== 'pie'} onChange={onLookChange} />
            <PaintSections
                fill={look.fill}
                fillStyle={parseFill(look.fill).style}
                fillTitle="Background"
                strokeTitle="Border"
                strokeColor={look.strokeColor}
                strokeWidth={look.strokeWidth}
                strokeStyle={look.strokeStyle}
                strokeOptional
                roughness={look.roughness}
                sketchCapped={sketchCapped}
                onFill={(next) => onLookChange({ fill: serializeFill(next(parseFill(look.fill))) })}
                onChange={onLookChange}
            >
                <PropertySection title="Shape">
                    <CornersRow value={look.corners} onChange={(corners) => onLookChange({ corners })} />
                </PropertySection>
            </PaintSections>
        </>
    );
}
