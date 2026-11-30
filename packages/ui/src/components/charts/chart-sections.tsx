// A selected chart's own panel sections, the rows one chart shows on the canvas: the chart editor over its spec with
// the series look in its Series section, then its chart area's background, border and corners, its axes and labels,
// and the sketch. The host that edits one chart record, such as a doc's chart node, wraps them in its own panel. Each
// row hands back what the host writes: a change of the spec, or the look fields it changed.

import type { ChartLook, ChartSpec, ChartSpecChange, StoredChartSpec } from '@workspace/lib/types/chart';
import { parseFill, serializeFill } from '@workspace/lib/vector';
import {
    CORNERS_OPTIONS,
    MergedSelect,
    PaintSections,
    PropertyRow,
    PropertySection,
} from '@workspace/ui/components/properties-panel';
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
                    <PropertyRow label="Corners">
                        <MergedSelect
                            value={look.corners}
                            onChange={(corners) => onLookChange({ corners })}
                            options={CORNERS_OPTIONS}
                        />
                    </PropertyRow>
                </PropertySection>
                <ChartLookSections charts={[look]} onChange={onLookChange} />
            </PaintSections>
        </>
    );
}
