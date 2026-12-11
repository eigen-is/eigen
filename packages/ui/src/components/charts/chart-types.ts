// The chart types as the menus list them, with a name and an icon each: the editor's Type switch and every app's
// Insert → Chart. A row is a preset of a type and its orientation, so Bar and Column are two rows of one type.

import { isHorizontalChart } from '@workspace/lib/charts';
import type { ChartPreset } from '@workspace/lib/types/chart';
import type { LucideIcon } from 'lucide-react';
import { ChartArea, ChartBar, ChartColumn, ChartLine, ChartPie } from 'lucide-react';

// Google's names in its Insert → Chart order, an area after the line it fills as Sheets lists it.
const CHART_TYPE_NAMES = ['bar', 'column', 'line', 'area', 'pie'] as const;
type ChartTypeName = (typeof CHART_TYPE_NAMES)[number];

// A bar chart's bars are horizontal, a column chart's vertical.
export const CHART_TYPE_ROWS: Record<ChartTypeName, { label: string; icon: LucideIcon; preset: ChartPreset }> = {
    bar: { label: 'Bar', icon: ChartBar, preset: { type: 'column', orientation: 'horizontal' } },
    column: { label: 'Column', icon: ChartColumn, preset: { type: 'column', orientation: 'vertical' } },
    line: { label: 'Line', icon: ChartLine, preset: { type: 'line', orientation: 'vertical' } },
    area: { label: 'Area', icon: ChartArea, preset: { type: 'area', orientation: 'vertical' } },
    pie: { label: 'Pie', icon: ChartPie, preset: { type: 'pie', orientation: 'vertical' } },
};

export const CHART_TYPE_OPTIONS = CHART_TYPE_NAMES.map((value) => ({ value, ...CHART_TYPE_ROWS[value] }));

// The row a chart reads as: its type's, on its side or not. Only a column chart turns, so every other type has one row.
export function chartTypeName(chart: ChartPreset): ChartTypeName {
    const name = CHART_TYPE_NAMES.find((option) => {
        const { preset } = CHART_TYPE_ROWS[option];
        return preset.type === chart.type && isHorizontalChart(preset) === isHorizontalChart(chart);
    });
    if (!name) throw new Error(`no menu row for a ${chart.type} chart`);
    return name;
}
