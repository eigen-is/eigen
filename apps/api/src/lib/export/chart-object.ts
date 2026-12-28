// The charts the OpenDocument writers add, one rule for the odt, ods and odp writers: each chart as an object, a numbered
// folder of the package with parts of its own, and the draw:object the frame around it holds. A chart in an ods
// names the workbook's own cells, and any other keeps its numbers itself. What an object can't hold is counted here.

import type { ChartSpec } from '@workspace/lib/types/chart';
import type { Lost } from '../document/transform/protocol';
import { CHART_MEDIA_TYPE } from '../odf/odf-chart';
import type { ChartWriteOptions } from '../odf/odf-chart-writer';
import { isChartSimplified, writeChart } from '../odf/odf-chart-writer';
import type { OdfPackageFile } from '../odf/package';
import { odfRoot } from '../odf/package';

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>\n';

// Excel and PowerPoint for the web leave out a chart without a styles.xml, though it has nothing to say.
const STYLES = `${XML_DECLARATION}${odfRoot('document-styles', ['office'], '<office:styles/>')}`;

// The entries of one chart: its folder, which the manifest calls a chart, its content and its styles.
const CHART_ENTRIES = 3;

// Adds the chart to `files`, which holds the package's charts alone, and returns the draw:object that shows it. A spec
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
    const folder = `Object ${files.length / CHART_ENTRIES + 1}`;
    files.push(
        { name: `${folder}/`, data: '', type: CHART_MEDIA_TYPE },
        {
            name: `${folder}/content.xml`,
            data: `${XML_DECLARATION}${writeChart(spec, options)}`,
            type: 'text/xml',
        },
        { name: `${folder}/styles.xml`, data: STYLES, type: 'text/xml' },
    );
    return `<draw:object xlink:href="./${folder}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/>`;
}
