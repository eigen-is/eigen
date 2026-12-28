// The charts the OpenDocument writers add, one rule for the odt, ods and odp writers: each chart as an object of the
// package, and the draw:object the frame around it holds. A chart in an ods names the workbook's own cells, and any other
// keeps its numbers itself. What an object can't hold is counted here.

import type { ChartSpec } from '@workspace/lib/types/chart';
import type { Lost } from '../document/transform/protocol';
import type { ChartWriteOptions } from '../odf/odf-chart-writer';
import { isChartSimplified, writeChart } from '../odf/odf-chart-writer';
import type { OdfPackageFile } from '../odf/package';
import { addObject } from '../odf/package';

// Adds the chart to `files`, which holds the package's objects alone, and returns the draw:object that shows it. A spec
// that doesn't parse writes nothing and is counted as a chart left out. So is range data without `ranges`, since only an
// ods has the cells it names. `layer` is the turn and the fade a host draws the chart with, which no object carries.
export function addChartObject(
    files: OdfPackageFile[],
    spec: ChartSpec | null,
    options: ChartWriteOptions,
    lost: Lost,
    layer?: { angle: number; opacity: number },
): string | undefined {
    if (!spec || (spec.data.source === 'range' && !options.ranges)) {
        lost('charts-dropped');
        return undefined;
    }
    if (isChartSimplified(spec, options.look, layer)) lost('charts-simplified');
    return addObject(files, 'chart', writeChart(spec, options));
}
