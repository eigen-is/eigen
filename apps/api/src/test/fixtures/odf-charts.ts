import { DEFAULT_CHART_SERIES_STYLE, parseChartSpec, sampleChartSpec } from '@workspace/lib/charts';
import type { ChartPresetName, ChartSpec } from '@workspace/lib/types/chart';
import { budget } from '../../lib/core/budget';
import { parseXml } from '../../lib/core/xml';
import type { ZipWriteEntry } from '../../lib/core/zip';
import type { OdfCharts } from '../../lib/odf/odf-chart';
import { CHART_MEDIA_TYPE, odfCharts } from '../../lib/odf/odf-chart';
import { present } from '../wait-test-helpers';
import { axesOf } from './chart-parts';
import { XMLNS } from './odf';

// OpenDocument charts for the suites: objects built part by part as another program or a hostile hand would write them,
// and one opened as each format's reader opens it.

// The manifest entry that says a folder holds a chart.
export const chartEntry = (folder = 'Object 1/') =>
    `<manifest:file-entry manifest:full-path="${folder}" manifest:media-type="${CHART_MEDIA_TYPE}"/>`;

export const manifestPart = (entries: string) => `<manifest:manifest${XMLNS}>${entries}</manifest:manifest>`;

export const chartFile = (content: string, folder = 'Object 1'): ZipWriteEntry => ({
    name: `${folder}/content.xml`,
    data: content,
});

type ReadOptions = Partial<Parameters<typeof odfCharts>[1]> & { styles?: string };

// A package whose `Object 1` is a chart with this content.xml.
export function chartPackage(
    content: string,
    { data = 'table', work = budget(10_000_000, 'too much work'), styles = '' }: ReadOptions = {},
): OdfCharts {
    const parts = new Map([
        ['META-INF/manifest.xml', manifestPart(chartEntry())],
        ['Object 1/content.xml', content],
        ['Object 1/styles.xml', styles],
    ]);
    return odfCharts({ part: (path) => parseXml(parts.get(path) ?? '') ?? undefined }, { data, work });
}

// That chart as a box of so many points per px shows it.
export function readObject(content: string, { ptPerPx = 0.75, ...options }: ReadOptions & { ptPerPx?: number } = {}) {
    return present(chartPackage(content, options).read('./Object 1', ptPerPx), 'the chart');
}

export type ChartParts = {
    kind?: string;
    // What the plot area holds, its axes and its series.
    plot?: string;
    // The chart:style element children: each part's style is named for it.
    styles?: string;
    title?: string;
    table?: string;
};

export const cell = (value: string | number | null, attributes = '') =>
    typeof value === 'string'
        ? `<table:table-cell office:value-type="string" ${attributes}><text:p>${value}</text:p></table:table-cell>`
        : `<table:table-cell office:value-type="float" office:value="${value ?? 'NaN'}" ${attributes}/>`;
export const row = (cells: string, attributes = '') => `<table:table-row ${attributes}>${cells}</table:table-row>`;
export const chartTable = (rows: string) => `<table:table table:name="local-table">${rows}</table:table>`;

// A style of the chart family with its chart and its graphic properties.
export const chartStyle = (name: string, chart = '', graphic = '') =>
    `<style:style style:name="${name}" style:family="chart"><style:chart-properties ${chart}/><style:graphic-properties ${graphic}/></style:style>`;

export const axis = (dimension: 'x' | 'y', inside = '', attributes = '') =>
    `<chart:axis chart:dimension="${dimension}" ${attributes}>${inside}</chart:axis>`;
export const series = (attributes = '', inside = '') => `<chart:series ${attributes}>${inside}</chart:series>`;

// Two series of two points under names and beside categories, as a chart keeps its numbers.
export const NUMBERS = chartTable(
    `<table:table-header-rows>${row(cell('') + cell('One') + cell('Two'))}</table:table-header-rows><table:table-rows>${row(cell('a') + cell(1) + cell(2))}${row(cell('b') + cell(3) + cell(4))}</table:table-rows>`,
);
const TWO_SERIES = [1, 2]
    .map((column) => {
        const name = 'BC'[column - 1];
        return series(
            `chart:values-cell-range-address="local-table.$${name}$2:.$${name}$3" chart:label-cell-address="local-table.$${name}$1"`,
        );
    })
    .join('');
const AXES =
    axis('x', '<chart:categories table:cell-range-address="local-table.$A$2:.$A$3"/>', 'chart:name="primary-x"') +
    axis('y', '<chart:grid chart:class="major"/>', 'chart:name="primary-y"');

export function chartContent({
    kind = 'chart:bar',
    plot = AXES + TWO_SERIES,
    styles = '',
    title = '',
    table = NUMBERS,
}: ChartParts = {}): string {
    return `<office:document-content${XMLNS}><office:automatic-styles>${styles}</office:automatic-styles><office:body><office:chart><chart:chart chart:class="${kind}" chart:style-name="chart">${title && `<chart:title><text:p>${title}</text:p></chart:title>`}<chart:legend chart:legend-position="end"/><chart:plot-area chart:style-name="plot">${plot}</chart:plot-area>${table}</chart:chart></office:chart></office:body></office:document-content>`;
}

// The sample of a Type menu row as a file gives it back: with the reader's ids, since no file keeps Eigen's, and with
// what the file states spelled out.
export function fileSample(preset: ChartPresetName): ChartSpec {
    const spec = sampleChartSpec(preset);
    if (spec.data.source !== 'inline') throw new Error('a sample holds its own numbers');
    const series = spec.data.series.map((item, i) => ({ ...item, id: `x-${i}` }));
    const styles = spec.data.series.map(({ id }, i) => [
        `x-${i}`,
        { ...DEFAULT_CHART_SERIES_STYLE, ...spec.series[id] },
    ]);
    // A blank in an area drops to zero, whatever a chart of areas alone says.
    const chart = { ...spec.chart, blanks: preset === 'area' ? 'zero' : spec.chart.blanks };
    const read = { ...spec, chart, data: { ...spec.data, series }, series: Object.fromEntries(styles), points: {} };
    return axesOf(present(parseChartSpec(JSON.stringify(read)), 'the parsed spec'));
}
