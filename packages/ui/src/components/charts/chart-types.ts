// The chart presets as the menus list them, with a name and an icon each: the editor's Type switch and every app's
// Insert → Chart.

import type { ChartPresetName } from '@workspace/lib/types/chart';
import { CHART_PRESETS } from '@workspace/lib/types/chart';
import type { LucideIcon } from 'lucide-react';
import { ChartArea, ChartBar, ChartColumn, ChartLine, ChartNoAxesCombined, ChartPie } from 'lucide-react';

// A bar chart's bars are horizontal, a column chart's vertical.
const CHART_TYPE_ROWS: Record<ChartPresetName, { label: string; icon: LucideIcon }> = {
    bar: { label: 'Bar', icon: ChartBar },
    column: { label: 'Column', icon: ChartColumn },
    line: { label: 'Line', icon: ChartLine },
    area: { label: 'Area', icon: ChartArea },
    combo: { label: 'Combo', icon: ChartNoAxesCombined },
    pie: { label: 'Pie', icon: ChartPie },
};

export const CHART_TYPE_OPTIONS = CHART_PRESETS.map((value) => ({ value, ...CHART_TYPE_ROWS[value] }));
