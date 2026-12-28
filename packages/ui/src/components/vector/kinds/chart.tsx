// The chart's UI entry: its panel section, the Edit data dialog a double-click opens, Convert to shapes, and the
// element Insert → Chart places. One selected chart shows the shared chart editor, its series look rows in the Series
// section, then its look rows; several show only the look rows, merged. Every edit is a change applied onto the parts
// as stored, so a key this build doesn't know stays, and writes only the parts it changed.

import { chartSpecWrites, newChartSpecParts, readChartSpec, sampleChartSpec } from '@workspace/lib/charts';
import type { ChartPresetName } from '@workspace/lib/types/chart';
import type { Extent, NewVectorElement, Point, StyleDefaults } from '@workspace/lib/vector';
import { convertToShapes } from '@workspace/lib/vector';
import { Button } from '@workspace/ui/components/button';
import { ChartEditor, ChartLookSections, InlineChartDataDialog } from '@workspace/ui/components/charts';
import { Shapes } from 'lucide-react';
import type { KindEditDialogProps, KindPanelSectionProps } from './index';

// A canvas chart's own sizes, which differ from CHART_DEFAULT_SIZE, the size of a doc's or a sheet's new chart: Google
// Drawings inserts a chart at 640 × 400, and on a 16:9 slide (1920 × 1080) a new chart fills most of it.
const DRAWING_CHART_SIZE = { width: 640, height: 400 };
const SLIDE_CHART_SIZE = { width: 1200, height: 675 };

// In the host's font, which the spec carries from then on. `page` is the slide it goes on, and a chart too large for
// it shrinks to fit.
export function newChartElement(
    preset: ChartPresetName,
    center: Point,
    page: Extent | undefined,
    style: StyleDefaults,
): NewVectorElement {
    const size = page ? SLIDE_CHART_SIZE : DRAWING_CHART_SIZE;
    const scale = page ? Math.min(1, page.width / size.width, page.height / size.height) : 1;
    const [width, height] = [size.width * scale, size.height * scale];
    return {
        type: 'chart',
        x: center.x - width / 2,
        y: center.y - height / 2,
        width,
        height,
        ...newChartSpecParts(sampleChartSpec(preset, style.fontFamily)),
    };
}

// A spec doesn't merge across charts the way a color does, so only one chart gets the editor.
export function ChartPanelSection({ elements, onChange, onReplace }: KindPanelSectionProps) {
    const charts = elements.filter((el) => el.type === 'chart');
    const one = charts.length === 1 ? charts[0] : undefined;
    const { stored, spec } = readChartSpec(one ?? {});
    return (
        <>
            {one && spec && (
                <ChartEditor
                    key={one.id}
                    spec={spec}
                    stored={stored}
                    onChange={(change) => onChange(chartSpecWrites(stored, change))}
                    look={one}
                    onLookChange={onChange}
                >
                    {spec.data.source === 'inline' && (
                        // Laid out on the click, not on every render of the panel.
                        <Button
                            variant="outline"
                            size="sm"
                            className="w-full"
                            onClick={() => {
                                const shapes = convertToShapes(one);
                                if (shapes.length) onReplace(shapes);
                            }}
                        >
                            <Shapes /> Convert to shapes
                        </Button>
                    )}
                </ChartEditor>
            )}
            <ChartLookSections
                charts={charts}
                hasAxes={charts.some((chart) => readChartSpec(chart).spec?.chart.type !== 'pie')}
                onChange={onChange}
            />
        </>
    );
}

// Apply writes onto the element as it is then, so a peer's edit while the dialog was open stays.
export function ChartEditDialog({ element, onChange, onClose }: KindEditDialogProps) {
    const { stored, spec } = readChartSpec(element.type === 'chart' ? element : {});
    return (
        <InlineChartDataDialog
            spec={spec}
            stored={stored}
            onSave={(change) => onChange(chartSpecWrites(stored, change))}
            onClose={onClose}
        />
    );
}
