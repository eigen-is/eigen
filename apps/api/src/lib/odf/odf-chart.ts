// Reads an OpenDocument chart, an object with a content.xml of its own in an odt, an ods or an odp, as a ChartSpec and
// the look the chart writer maps onto it. Each format's importer opens a file's charts with odfCharts and asks for the
// one each frame shows. A chart the spec can't draw as the file draws it is never read as a different chart: it is no
// spec, with its title and kind for the caller to show instead. The writer shares this module's tables of names.

import { numberDisplay } from '@workspace/formula/format';
import { parseA1Range } from '@workspace/formula/text';
import {
    chartLabel,
    DEFAULT_CHART_FONT,
    FLAT_CHART_LOOK,
    MAX_CHART_POINTS,
    MAX_CHART_SERIES,
    newChartSpecParts,
} from '@workspace/lib/charts';
import type {
    CellRangeRef,
    ChartBlanks,
    ChartLook,
    ChartSpec,
    ChartStacking,
    ChartType,
    ChartValueAxisId,
    LegendPosition,
} from '@workspace/lib/types/chart';
import { solidFill, TRANSPARENT_COLOR } from '@workspace/lib/vector';
import type { ChartPartRead, ChartRead, FileChart, FileSeries, FileValueAxis } from '../charts/file-chart';
import { seriesWidths, specOf } from '../charts/file-chart';
import type { Budget } from '../core/budget';
import { budget } from '../core/budget';
import type { XmlElement } from '../core/xml';
import { xmlElements } from '../core/xml';
import type { XmlPackage } from '../core/xml-package';
import { optional } from '../core/xml-package';
import { numberFormats } from './data-styles';
import type { OdfStroke } from './drawing';
import { readFill, readStroke } from './drawing';
import type { OdfName } from './odf';
import { elementWork, odfAttr, odfChild, odfChildren, odfName, readCount, readLength } from './odf';
import { packagePath } from './package';
import type { OdfStyles, StyleChain } from './styles';
import { odfStyles } from './styles';
import { readText, readTextColor, readTextProperties } from './text';

// Where a chart's data comes from: the table it keeps itself, or the file's own sheets by id. A range the reader can't
// follow, such as one over two sheets, brings in the table's numbers inline: those show, but follow no cell.
type ChartSource = 'table' | { ranges: (sheetName: string) => string | undefined };

// What every chart of a file is read with. A chart spends its cost from `work` before it is read.
type ChartReadOptions = { data: ChartSource; work: Pick<Budget, 'spend'> };

// ── Tables the writer shares ────────────────────────────────────────────────────────────────────────────────────

export const CHART_MEDIA_TYPE = 'application/vnd.oasis.opendocument.chart';

// The table a chart keeps its numbers in, as every program names it.
export const LOCAL_TABLE = 'local-table';

export const TYPE_BY_CLASS: ReadonlyMap<string, ChartType> = new Map<string, ChartType>([
    ['bar', 'column'],
    ['line', 'line'],
    ['circle', 'pie'],
    ['area', 'area'],
]);

export const LEGEND_BY_POSITION: ReadonlyMap<string, LegendPosition> = new Map<string, LegendPosition>([
    ['top', 'top'],
    ['bottom', 'bottom'],
    ['start', 'left'],
    ['end', 'right'],
]);

export const BLANKS_BY_NAME: ReadonlyMap<string, ChartBlanks> = new Map<string, ChartBlanks>([
    ['leave-gap', 'gap'],
    ['use-zero', 'zero'],
    ['ignore', 'span'],
]);

// ── Finding and weighing a chart ────────────────────────────────────────────────────────────────────────────────

// Its title and its kind, for one Eigen can't draw.
type Refused = Extract<ChartRead, { unsupported: unknown }>;

export type OdfCharts = {
    // Whether the object a draw:object links is a chart, which only the manifest says.
    isChart(href: string | undefined): boolean;
    // The chart a link names, in a box of so many points per px. None when it is missing or damaged, or costs more than
    // the reader has left. It is read once however many frames show it, so a line's own width is the one the first
    // frame gives it, and only the look follows each frame's size.
    read(
        href: string | undefined,
        ptPerPx: number,
    ): (ChartPartRead & { look: ReturnType<LookAt> }) | Refused | undefined;
};

export function odfCharts(pkg: Pick<XmlPackage, 'part'>, options: ChartReadOptions): OdfCharts {
    const manifest = optional(() => pkg.part('META-INF/manifest.xml'));
    const folders = new Set(
        (manifest ? odfChildren(manifest, 'manifest:file-entry') : [])
            .filter((entry) => odfAttr(entry, 'manifest:media-type') === CHART_MEDIA_TYPE)
            .map((entry) => folderOf(odfAttr(entry, 'manifest:full-path'))),
    );
    const charts = new Map<string, ReturnType<typeof openChart>>();
    const isChart = (href: string | undefined) => {
        const folder = folderOf(href);
        return folder !== undefined && folders.has(folder);
    };
    return {
        isChart,
        read: (href, ptPerPx) => {
            const folder = folderOf(href);
            if (folder === undefined || !isChart(href)) return undefined;
            if (!charts.has(folder)) charts.set(folder, openChart(pkg, folder, ptPerPx, options));
            const chart = charts.get(folder);
            if (!chart || 'unsupported' in chart) return chart;
            const { lookAt, ...read } = chart;
            return { ...read, look: lookAt(ptPerPx) };
        },
    };
}

function folderOf(href: string | undefined): string | undefined {
    return packagePath(href)?.replace(/\/$/, '');
}

// The look in the px of a box, from its points per px.
type LookAt = (ptPerPx: number) => Omit<ChartLook, 'seed'>;

function openChart(
    pkg: Pick<XmlPackage, 'part'>,
    folder: string,
    ptPerPx: number,
    { data, work }: ChartReadOptions,
): (ChartPartRead & { lookAt: LookAt }) | Refused | undefined {
    const content = optional(() => pkg.part(`${folder}/content.xml`));
    const body = content && odfChild(content, 'office:body');
    const holder = body && odfChild(body, 'office:chart');
    const root = holder && odfChild(holder, 'chart:chart');
    if (!root) return undefined;
    const common = optional(() => pkg.part(`${folder}/styles.xml`));
    if (!work.spend(chartCost(root, common ? [content, common] : [content]))) return undefined;
    const parts = partsOf(root, odfStyles(content, common));
    const read = readChart(parts, data, ptPerPx);
    if (!('spec' in read)) return read;
    return {
        parts: newChartSpecParts(read.spec),
        simplified: read.simplified,
        lookAt: readChartPartLook(parts),
    };
}

// A chart's own table is read this far: the names or the categories, and the most points or series a chart has. A
// series may stand past it by the columns a program skips.
const MAX_TABLE_ROWS = MAX_CHART_POINTS + 1;
const MAX_TABLE_COLUMNS = 2 * MAX_CHART_SERIES + 1;

// The work of the object's elements and characters, its styles' too, the cells its table's repeats make, the points its
// repeats color, and for every series and the categories as many cells as one may name, since a range spans columns too.
function chartCost(root: XmlElement, objectParts: XmlElement[]): number {
    let work = 0;
    let series = 0;
    let points = 0;
    const open = [...objectParts];
    for (let element = open.pop(); element; element = open.pop()) {
        const name = odfName(element);
        work += elementWork(element);
        if (name === 'chart:series') series++;
        if (name === 'chart:data-point') points += repeatsOf(element, 'chart:repeated', MAX_CHART_POINTS);
        if (name === 'text:s') work += readCount(odfAttr(element, 'text:c'));
        for (const child of element.children)
            if (typeof child === 'string') work += child.length;
            else if ('attributes' in child) open.push(child);
    }
    let rows = 0;
    let cells = 0;
    const table = odfChild(root, 'table:table');
    for (const row of table ? tableRows(table) : []) {
        const repeats = repeatsOf(row, 'table:number-rows-repeated', MAX_TABLE_ROWS - rows);
        if (repeats === 0) break;
        rows += repeats;
        let width = 0;
        for (const cell of xmlElements(row))
            width += repeatsOf(cell, 'table:number-columns-repeated', MAX_TABLE_COLUMNS - width);
        cells += repeats * (width + 1);
    }
    return work + points + cells + (Math.min(series, MAX_CHART_SERIES) + 1) * Math.min(cells, MAX_CHART_POINTS);
}

function repeatsOf(element: XmlElement, name: OdfName, most: number): number {
    return Math.min(readCount(odfAttr(element, name)), most);
}

// ── The spec ────────────────────────────────────────────────────────────────────────────────────────────────────

const UNSUPPORTED = new Error('unsupported chart');
// A chart past the spec's caps on points or series. Eigen draws its kind, so it is told apart from one it can't draw.
const TOO_LARGE = new Error('chart too large');

function unsupported(): never {
    throw UNSUPPORTED;
}

function tooLarge(): never {
    throw TOO_LARGE;
}

// Reads the chart as a spec, or as unsupported. Range data that can't be followed is read again from the chart's table.
function readChart(parts: Parts, data: ChartSource, ptPerPx: number): ChartRead {
    const title = titleOf(parts.root, parts.styles);
    try {
        const spec = specOf({ ...fileChart(parts, data, ptPerPx), title });
        // The spec is built within the caps on what each part holds, so a spec that doesn't parse holds too much.
        return spec ? { spec, simplified: overlapsColumns(parts) } : tooLarge();
    } catch (error) {
        if (error !== UNSUPPORTED && error !== TOO_LARGE) throw error;
        if (data !== 'table') return readChart(parts, 'table', ptPerPx);
        // A chart refused for its size names no kind, so its line doesn't read as a kind Eigen can't draw.
        return { unsupported: { title, name: error === TOO_LARGE ? '' : chartName(parts) } };
    }
}

// The chart's facts but its title, or a refusal where the spec can't draw them.
function fileChart(parts: Parts, data: ChartSource, ptPerPx: number): Omit<FileChart, 'title'> {
    const { root, axes, series, plot } = parts;
    if (series.length > MAX_CHART_SERIES) tooLarge();
    const type = typeOf(parts);
    refusePlot(parts, type);
    const pie = type === 'pie';
    const stacking: ChartStacking = isOn(plot('chart:percentage'))
        ? 'percent'
        : isOn(plot('chart:stacked'))
          ? 'stacked'
          : 'none';
    const values = (id: ChartValueAxisId): FileValueAxis => {
        const axis = axes[id];
        const grids = axis ? odfChildren(axis.element, 'chart:grid') : [];
        return {
            title: titleOf(axis?.element, parts.styles),
            // One without an element isn't drawn. One nothing draws on, as a pie's, keeps a new chart's.
            visible: pie || isShown(axis) || !series.some((item) => item.axis === id),
            gridlines:
                pie || !axis ? undefined : grids.some((grid) => (odfAttr(grid, 'chart:class') ?? 'major') === 'major'),
            format: valuesFormat(parts, id, stacking, data),
            min: numberOf(axis?.look('chart:minimum')),
            max: numberOf(axis?.look('chart:maximum')),
        };
    };
    const legend = odfChild(root, 'chart:legend');
    // Where the file doesn't say, LibreOffice draws lines and areas from edge to edge, unless a column stands beside them.
    const hasColumns = series.some((item) => item.type === 'column') || type === 'column';
    const origin = numberOf(axes.x?.look('loext:major-origin')) ?? (hasColumns ? 0.5 : 0);
    return {
        type,
        horizontal: type === 'column' && isOn(plot('chart:vertical')),
        blanks: BLANKS_BY_NAME.get(plot('chart:treat-empty-cells') ?? '') ?? 'gap',
        fontFamily: chartFont(parts),
        legend: legend ? (LEGEND_BY_POSITION.get(odfAttr(legend, 'chart:legend-position') ?? '') ?? 'right') : 'none',
        x: {
            title: titleOf(axes.x?.element, parts.styles),
            visible: pie || isShown(axes.x),
            reversed: !pie && runsBack(axes.x),
        },
        placement: pie ? undefined : origin === 0 ? 'onTicks' : 'between',
        values: { y: values('y'), y2: values('y2') },
        stackings: new Map([type, ...series.flatMap((item) => item.type ?? [])].map((drawn) => [drawn, stacking])),
        series: series.map((item, i) => fileSeries(parts, item, i, ptPerPx)),
        slices: pie && series.length > 0 ? slicesOf(parts, series[0]) : new Map(),
        data: data === 'table' ? tableData(parts) : rangeData(parts, data.ranges),
    };
}

// ── The plot's axes and series ──────────────────────────────────────────────────────────────────────────────────

// A chart property, asked of a style.
type Look = (name: OdfName) => string | undefined;

type Axis = { element: XmlElement; chain: StyleChain; look: Look };

type Series = {
    element: XmlElement;
    chain: StyleChain;
    // Undefined for a kind Eigen has none of.
    type: ChartType | undefined;
    axis: ChartValueAxisId;
};

type Parts = {
    root: XmlElement;
    styles: OdfStyles;
    codeOf: ReturnType<typeof numberFormats>;
    chain: StyleChain;
    // The kind the file gives the chart, such as bar or ring, and those of its series, which may each state their own.
    kind: string;
    kinds: string[];
    axes: { x: Axis | undefined; y: Axis | undefined; y2: Axis | undefined; otherX: Axis | undefined };
    series: Series[];
    // LibreOffice keeps what the whole plot shares with the plot area, and Office with the chart.
    plot: Look;
};

const chartLook =
    (chain: StyleChain): Look =>
    (name) =>
        chain.property('style:chart-properties', name);

function partsOf(root: XmlElement, styles: OdfStyles): Parts {
    const chainOf = (element: XmlElement) => styles.chain('chart', odfAttr(element, 'chart:style-name'));
    const chain = chainOf(root);
    const plotArea = odfChild(root, 'chart:plot-area');
    const area = chartLook(plotArea ? chainOf(plotArea) : chain);
    const axes = (plotArea ? odfChildren(plotArea, 'chart:axis') : []).map((element) => {
        const own = chainOf(element);
        return { element, chain: own, look: chartLook(own) };
    });
    // Its name says which it is, in whatever case. Office gives one that is alone none.
    const axis = (dimension: string, second: boolean) =>
        axes.find(
            ({ element }) =>
                odfAttr(element, 'chart:dimension') === dimension &&
                /^secondary/i.test(odfAttr(element, 'chart:name') ?? '') === second,
        );
    const kind = kindOf(root) ?? 'bar';
    const elements = plotArea ? odfChildren(plotArea, 'chart:series') : [];
    const series = elements.map((element): Series => {
        const second = odfAttr(element, 'chart:attached-axis') === 'secondary-y';
        return {
            element,
            chain: chainOf(element),
            type: TYPE_BY_CLASS.get(kindOf(element) ?? kind),
            axis: second ? 'y2' : 'y',
        };
    });
    return {
        root,
        styles,
        codeOf: numberFormats(styles.dataStyle),
        chain,
        kind,
        kinds: [...new Set(elements.map((element) => kindOf(element) ?? kind))],
        axes: { x: axis('x', false), y: axis('y', false), y2: axis('y', true), otherX: axis('x', true) },
        series,
        plot: (name) => area(name) ?? chartLook(chain)(name),
    };
}

// The name behind the prefix, such as bar in chart:bar. LibreOffice names the kinds of its own beside the standard's
// nearest one.
function kindOf(element: XmlElement): string | undefined {
    if (odfAttr(element, 'loext:sub-bar') === 'true') return 'bar-of-pie';
    if (odfAttr(element, 'loext:sub-pie') === 'true') return 'pie-of-pie';
    return (odfAttr(element, 'loext:class') ?? odfAttr(element, 'chart:class'))?.replace(/^[^:]*:/, '');
}

// The type of the chart, which one without series draws, or a refusal of a kind Eigen has none of.
function typeOf({ kind, series }: Parts): ChartType {
    const own = TYPE_BY_CLASS.get(kind) ?? unsupported();
    return series.length > 0 ? (series[0].type ?? unsupported()) : own;
}

// Refuses what the spec can't draw as the file does: a pie beside another type, bars on their side with anything but
// bars or on two axes, stacked lines without a column or an area, a value axis that is logarithmic or runs back, and a
// second category axis that shows or runs the other way. A chart with depth is drawn flat, as Office's are.
function refusePlot({ axes, series, plot }: Parts, type: ChartType): void {
    const types = new Set(series.map((item) => item.type));
    if (types.has(undefined) || (types.size > 1 && types.has('pie'))) unsupported();
    if (type === 'pie') return;
    const second = series.some(({ axis }) => axis === 'y2');
    if (isOn(plot('chart:vertical')) && (type !== 'column' || types.size > 1 || second)) unsupported();
    const stacked = isOn(plot('chart:stacked')) || isOn(plot('chart:percentage'));
    if (stacked && types.size === 1 && types.has('line')) unsupported();
    const values = [axes.y, second ? axes.y2 : undefined];
    if (values.some((axis) => runsBack(axis) || isOn(axis?.look('chart:logarithmic')))) unsupported();
    const { x, otherX } = axes;
    if (otherX && (isShown(otherX) || runsBack(otherX) !== runsBack(x))) unsupported();
}

function isOn(value: string | undefined): boolean {
    return value === 'true';
}

function runsBack(axis: Axis | undefined): boolean {
    return isOn(axis?.look('chart:reverse-direction'));
}

// Whether the axis shows its labels.
function isShown(axis: Axis | undefined): boolean {
    return axis !== undefined && axis.look('chart:visible') !== 'false' && axis.look('chart:display-label') !== 'false';
}

// Whether the file draws columns on two axes over each other, which Eigen draws side by side.
function overlapsColumns({ series, plot }: Parts): boolean {
    const axes = new Set(series.flatMap(({ type, axis }) => (type === 'column' ? axis : [])));
    return axes.size > 1 && plot('chart:group-bars-per-axis') !== 'false';
}

const LABELED = new Set(['value', 'value-and-percentage']);

function fileSeries(parts: Parts, item: Series, index: number, ptPerPx: number): FileSeries {
    const { styles, plot } = parts;
    const { chain, axis } = item;
    const type = item.type ?? unsupported();
    const own = chartLook(chain);
    const look: Look = (name) => own(name) ?? plot(name);
    const line = type === 'line';
    const { kind, color } = readFill((...names) => chain.property(GRAPHIC, ...names), styles);
    const stroke = readStroke(chain, styles, 'solid');
    const width = seriesWidth(chain, type, styles);
    const drawn = chain.property(GRAPHIC, 'svg:stroke-color') === undefined ? undefined : stroke?.color;
    return {
        id: seriesId(index),
        type,
        axis,
        // A line's is its own, or that of its markers when it is hidden. An unfilled mark shows its outline's.
        color: (line && stroke) || kind === 'none' ? drawn : color,
        widthPx: width && pxOf(width, ptPerPx),
        unfilled: kind === 'none',
        smooth: line && /spline/.test(look('chart:interpolation') ?? ''),
        marked: line && (look('chart:symbol-type') ?? 'none') !== 'none',
        // A pie keeps the labels it always draws.
        labeled: type !== 'pie' && LABELED.has(look('chart:data-label-number') ?? ''),
    };
}

// A pie's slices are its first series' points. One the file gives no color takes the palette's.
function slicesOf({ styles }: Parts, { element }: Series): Map<number, string> {
    const colors = new Map<number, string>();
    let next = 0;
    for (const point of odfChildren(element, 'chart:data-point')) {
        const first = next;
        next += repeatsOf(point, 'chart:repeated', MAX_CHART_POINTS - first);
        const chain = styles.chain('chart', odfAttr(point, 'chart:style-name'));
        const { kind, color } = readFill((...names) => chain.property(GRAPHIC, ...names), styles);
        const own = kind === 'none' ? readStroke(chain, styles, 'solid')?.color : color;
        if (own) for (let i = first; i < next; i++) colors.set(i, own);
    }
    return colors;
}

// ── The data ────────────────────────────────────────────────────────────────────────────────────────────────────

// The values' own format on an axis, which their labels show. An axis of shares never gives one, so its first series
// does. One linked to its cells is the cells' own in a sheet, and in a table, which has no formats, the one the file
// saved.
function valuesFormat(
    parts: Parts,
    id: ChartValueAxisId,
    stacking: ChartStacking,
    data: ChartSource,
): string | undefined {
    const { axes, series } = parts;
    const onAxis = series.filter((item) => item.axis === id);
    const shares = stacking === 'percent' && onAxis.some(({ type }) => type !== 'line');
    const holder = shares ? onAxis[0] : axes[id];
    if (!holder) return undefined;
    const linked = isOn(chartLook(holder.chain)('chart:link-data-style-to-source'));
    return linked && data !== 'table' ? undefined : formatOf(holder.element, parts);
}

function formatOf(element: XmlElement, { styles, codeOf }: Parts): string | undefined {
    // The style's name sits on the style and not among its properties.
    const [style] = styles.chain('chart', odfAttr(element, 'chart:style-name')).styles;
    const format = style && styles.dataStyle(odfAttr(style.element, 'style:data-style-name'));
    return format && codeOf(format);
}

// A cell of a chart's own table.
type Cell = { element: XmlElement | undefined; value: number | null };

const BLANK: Cell = { element: undefined, value: null };

// The cells of a chart's own table by row and column, the first row its series' names and the first column its
// categories.
function readTable(root: XmlElement): Cell[][] {
    const table = odfChild(root, 'table:table');
    const rows: Cell[][] = [];
    for (const row of table ? tableRows(table) : []) {
        if (rows.length === MAX_TABLE_ROWS) break;
        const cells: Cell[] = [];
        for (const element of xmlElements(row)) {
            const cell = { element, value: numberOf(odfAttr(element, 'office:value')) };
            const repeats = repeatsOf(element, 'table:number-columns-repeated', MAX_TABLE_COLUMNS - cells.length);
            for (let i = 0; i < repeats; i++) cells.push(cell);
        }
        const repeats = repeatsOf(row, 'table:number-rows-repeated', MAX_TABLE_ROWS - rows.length);
        for (let i = 0; i < repeats; i++) rows.push(cells);
    }
    return rows;
}

function tableRows(table: XmlElement): XmlElement[] {
    return xmlElements(table).flatMap((child) => {
        const name = odfName(child);
        if (name === 'table:table-row') return [child];
        return name === 'table:table-header-rows' || name === 'table:table-rows'
            ? odfChildren(child, 'table:table-row')
            : [];
    });
}

// The numbers the chart keeps itself. An address in its table says which cells a series has. LibreOffice leaves the
// addresses of the sheet a chart was copied from, and lays the table out by the order of the series, as a chart that
// states none has it too.
function tableData(parts: Parts): ChartSpec['data'] {
    const { root, series } = parts;
    const table = readTable(root);
    if (table.length === 0 && series.length > 0) unsupported();
    const last = table.length - 1;
    const cellsAt = (address: string | undefined, own: Cells): Cell[] => {
        const found = address === undefined ? undefined : parseAddress(address);
        if (found === null) return [];
        const { row, column } = found?.sheet === LOCAL_TABLE ? found : own;
        // A table may be named longer than it is, but one read to its end here holds more than a chart does.
        if (column[1] >= MAX_TABLE_COLUMNS || (row[1] > last && table.length === MAX_TABLE_ROWS)) tooLarge();
        const cells = table
            .slice(row[0], row[1] + 1)
            .flatMap((cells) =>
                Array.from({ length: column[1] - column[0] + 1 }, (_, i) => cells[column[0] + i] ?? BLANK),
            );
        return cells.length > MAX_CHART_POINTS ? tooLarge() : cells;
    };
    const below = (column: number): Cells => ({ row: [1, last], column: [column, column] });
    const axis = parts.axes.x;
    const format = (axis && formatOf(axis.element, parts)) ?? 'General';
    // A cell its table repeats is read once.
    const labels = new Map<Cell, CellLabel>();
    const labelOf = (cell: Cell): CellLabel => {
        const label = labels.get(cell) ?? cellLabel(cell, format, parts.styles);
        labels.set(cell, label);
        return label;
    };
    const positioned = !series.some((item) => valuesOf(item) !== undefined);
    const values = series.map((item, i) => {
        const address = valuesOf(item);
        if (address === undefined && !positioned) return [];
        return cellsAt(address, below(i + 1)).map(({ value }) => value);
    });
    const categories = categoriesOf(parts);
    const points = values.reduce((most, row) => Math.max(most, row.length), 0);
    return {
        source: 'inline',
        categories:
            categories === undefined && !positioned
                ? Array.from({ length: points }, (_, i) => String(i + 1))
                : cellsAt(categories, below(0)).map((cell) => labelOf(cell).innermost),
        series: series.map(({ element }, i) => {
            const address = odfAttr(element, 'chart:label-cell-address');
            const named = address !== undefined || positioned;
            const cells = named ? cellsAt(address, { row: [0, 0], column: [i + 1, i + 1] }) : [];
            const name =
                ownName(element) ??
                cells
                    .map((cell) => labelOf(cell).whole)
                    .filter(Boolean)
                    .join(' ');
            return { id: seriesId(i), name: chartLabel(name || seriesName(i)), values: values[i] };
        }),
    };
}

function rangeData(parts: Parts, sheetId: SheetId): ChartSpec['data'] {
    const { series } = parts;
    // An old Symphony states the cells of the whole plot alone, but keeps a table.
    if (series.length > 0 && !series.some((item) => valuesOf(item) !== undefined)) unsupported();
    const values = series.map((item) => {
        const cells = refOf(valuesOf(item), sheetId);
        return cells && cells.row[0] !== cells.row[1] && cells.column[0] !== cells.column[1] ? unsupported() : cells;
    });
    const [first] = values;
    const across = !!first && first.column[0] !== first.column[1];
    const levels = refOf(categoriesOf(parts), sheetId);
    return {
        source: 'range',
        // Labels in levels span a column for each, or a row where the values run across, the innermost last.
        categories:
            levels &&
            (across
                ? { ...levels, row: [levels.row[1], levels.row[1]] }
                : { ...levels, column: [levels.column[1], levels.column[1]] }),
        series: series.map(({ element }, i) => {
            const stated = ownName(element);
            const cells = stated === undefined ? refOf(odfAttr(element, 'chart:label-cell-address'), sheetId) : null;
            return { id: seriesId(i), name: cells ?? chartLabel(stated ?? seriesName(i)), values: values[i] };
        }),
    };
}

const valuesOf = ({ element }: Series) => odfAttr(element, 'chart:values-cell-range-address');

function categoriesOf({ axes }: Parts): string | undefined {
    // Any axis may hold them.
    const holders = [axes.x, axes.otherX].flatMap((axis) => (axis && odfChild(axis.element, 'chart:categories')) ?? []);
    return holders[0] && odfAttr(holders[0], 'table:cell-range-address');
}

// A name no cell holds, which LibreOffice writes as a formula writes a text, in quotes, or as it is.
function ownName(element: XmlElement): string | undefined {
    const name = odfAttr(element, 'loext:label-string');
    return name && /^".*"$/s.test(name) ? name.slice(1, -1).replaceAll('""', '"') : name;
}

const seriesId = (index: number) => `x-${index}`;
// As every program names a series without a name.
const seriesName = (index: number) => `Series${index + 1}`;

// ── Addresses ───────────────────────────────────────────────────────────────────────────────────────────────────

type SheetId = (sheetName: string) => string | undefined;

// Rows and columns as indexes from 0, first and last.
type Cells = Pick<CellRangeRef, 'row' | 'column'>;

// Such as 'My Sheet'.$A$2:.$A$9, where the second corner may name the sheet again.
const SHEET = String.raw`\$?('(?:[^']|'')*'|[^$'.:\s][^'.:\s]*)`;
const CELL = String.raw`\.(\$?[A-Z]+\$?\d+)`;
const ADDRESS = new RegExp(`^${SHEET}${CELL}(?::(?:${SHEET})?${CELL})?$`);

// An address' cells, null for those of a deleted sheet, and undefined for anything else, such as a list of ranges, one
// over two sheets or one in another file.
function parseAddress(address: string): (Cells & { sheet: string }) | null | undefined {
    if (address.includes('#REF!')) return null;
    const [, sheet, from, otherSheet = sheet, to = from] = address.match(ADDRESS) ?? [];
    const range = sheet !== undefined && otherSheet === sheet ? parseA1Range(`${from}:${to}`) : null;
    if (!range) return undefined;
    const name = sheet.startsWith("'") ? sheet.slice(1, -1).replaceAll("''", "'") : sheet;
    // LibreOffice ends a table without rows above its start.
    const isEmpty = from.endsWith('$2') && to.endsWith('$1');
    return isEmpty
        ? null
        : { sheet: name, row: [range.start.row, range.end.row], column: [range.start.column, range.end.column] };
}

// The cells of an address in a sheet, or a refusal of what can't be followed. None for a series without any.
function refOf(address: string | undefined, sheetId: SheetId): CellRangeRef | null {
    if (address === undefined || address === '') return null;
    const found = parseAddress(address);
    if (!found) return found === null ? null : unsupported();
    const id = sheetId(found.sheet) ?? unsupported();
    return { sheetId: id, row: found.row, column: found.column };
}

// ── Texts ───────────────────────────────────────────────────────────────────────────────────────────────────────

// A chart's cost holds its texts, so reading them charges nothing more.
const PAID = budget(Number.POSITIVE_INFINITY, '');

// A cell's label. One in levels holds them all as its text and lists them too, the innermost last. A series goes by the
// whole and a category by the innermost, as in the file LibreOffice makes for Office.
type CellLabel = { whole: string; innermost: string };

function cellLabel({ element, value }: Cell, format: string, styles: OdfStyles): CellLabel {
    const whole = chartLabel(value === null ? textOf(element, styles) : numberDisplay(value, format));
    const list = value === null && element && odfChild(element, 'text:list');
    const innermost = list && odfChildren(list, 'text:list-item').at(-1);
    return { whole, innermost: innermost ? chartLabel(textOf(innermost, styles)) : whole };
}

// The text of a title or a label on one line.
function textOf(holder: XmlElement | undefined, styles: OdfStyles): string {
    if (!holder) return '';
    return odfChildren(holder, 'text:p')
        .map((paragraph) =>
            readText(paragraph, styles, PAID)
                .map((piece) => (piece.kind === 'text' ? piece.text : ' '))
                .join(''),
        )
        .join(' ');
}

function titleOf(owner: XmlElement | undefined, styles: OdfStyles): string {
    return chartLabel(textOf(owner && odfChild(owner, 'chart:title'), styles).trim());
}

// The first of the chart's and its parts' styles to state a font or a color, as Eigen has one of each for the chart.
function textChains({ root, styles, chain, axes }: Parts): StyleChain[] {
    const legend = odfChild(root, 'chart:legend');
    return [
        chain,
        axes.x?.chain,
        axes.y?.chain,
        legend && styles.chain('chart', odfAttr(legend, 'chart:style-name')),
    ].filter((found) => found !== undefined);
}

function chartFont(parts: Parts): string {
    for (const chain of textChains(parts)) {
        const { font } = readTextProperties(chain);
        if (font) return parts.styles.bundledFont(font) ?? DEFAULT_CHART_FONT;
    }
    return DEFAULT_CHART_FONT;
}

// ── A chart the spec cannot draw ────────────────────────────────────────────────────────────────────────────────

// The names people know the kinds by, for those Eigen has none of.
const NAME_BY_KIND = new Map([
    ['scatter', 'Scatter'],
    ['ring', 'Doughnut'],
    ['radar', 'Radar'],
    ['filled-radar', 'Filled Radar'],
    ['bubble', 'Bubble'],
    ['stock', 'Stock'],
    ['surface', 'Surface'],
    ['bar-of-pie', 'Bar of Pie'],
    ['pie-of-pie', 'Pie of Pie'],
    ['histogram', 'Histogram'],
]);

function chartName({ kind, kinds, plot }: Parts): string {
    if (kind === 'stock') return 'Stock';
    if (kinds.length > 1) return 'Combo';
    const [own = kind] = kinds;
    const names = new Map([
        ['bar', isOn(plot('chart:vertical')) ? 'Bar' : 'Column'],
        ['line', 'Line'],
        ['area', 'Area'],
    ]);
    const name = names.get(own);
    if (!name) return own === 'circle' ? 'Pie' : (NAME_BY_KIND.get(own) ?? '');
    const depth = isOn(plot('chart:three-dimensional')) ? '3-D ' : '';
    const stacks = isOn(plot('chart:percentage')) ? '100% Stacked ' : isOn(plot('chart:stacked')) ? 'Stacked ' : '';
    return `${depth}${stacks || (own === 'bar' && !depth ? 'Clustered ' : '')}${name}`;
}

// ── The look ────────────────────────────────────────────────────────────────────────────────────────────────────

// What LibreOffice paints a chart on where its style doesn't say.
const AUTOMATIC_FILL = '#ffffff';

// The look writeChart maps onto the object, read back from where the writer puts it, and flat where no object can say,
// such as a sketch. Its widths are in the px of each box that shows the chart.
function readChartPartLook(parts: Parts): LookAt {
    const { styles, chain, axes, series, kind } = parts;
    const lineOf = (owner: StyleChain, fallback: 'solid' | 'none' = 'solid') => {
        const stroke = readStroke(owner, styles, fallback);
        return { color: stroke?.color ?? TRANSPARENT_COLOR, width: lineWidth(owner, stroke) ?? 0 };
    };
    const background = readFill((...names) => chain.property(GRAPHIC, ...names), styles);
    const fill = solidFill(background.kind === 'none' ? TRANSPARENT_COLOR : (background.color ?? AUTOMATIC_FILL));
    const border = lineOf(chain, 'none');
    // A pie draws no axes, so theirs say nothing.
    const x = kind === 'circle' ? undefined : axes.x;
    const grid = axes.y && odfChild(axes.y.element, 'chart:grid');
    let axis = x && lineOf(x.chain);
    if (axis?.color === TRANSPARENT_COLOR && grid)
        axis = lineOf(styles.chain('chart', odfAttr(grid, 'chart:style-name')));
    const [color] = textChains(parts).flatMap((owner) => readTextColor(owner) ?? []);
    // A line series is its line, so its fill says nothing about that of bars.
    const filled = series.find(({ type }) => type !== 'line');
    const unfilled =
        filled?.chain.property(GRAPHIC, 'draw:fill') === 'none' && lineOf(filled.chain).color !== TRANSPARENT_COLOR;
    const drawn = series.map(({ type, chain: own }) => ({ type, width: seriesWidth(own, type, styles) }));
    return (ptPerPx) => {
        const axisWidth = axis ? pxOf(axis.width, ptPerPx) : FLAT_CHART_LOOK.axisWidth;
        const widths = seriesWidths(drawn.map(({ type, width }) => ({ type, widthPx: width && pxOf(width, ptPerPx) })));
        return {
            fill,
            strokeColor: border.color,
            strokeWidth: pxOf(border.width, ptPerPx),
            strokeStyle: FLAT_CHART_LOOK.strokeStyle,
            corners: FLAT_CHART_LOOK.corners,
            roughness: FLAT_CHART_LOOK.roughness,
            color: color?.toLowerCase() ?? FLAT_CHART_LOOK.color,
            axisColor: axis?.color ?? FLAT_CHART_LOOK.axisColor,
            axisWidth,
            axisStyle: FLAT_CHART_LOOK.axisStyle,
            seriesFillStyle: unfilled ? 'none' : 'solid',
            seriesStrokeWidth: widths.look ?? axisWidth,
        };
    };
}

// ── Elements ────────────────────────────────────────────────────────────────────────────────────────────────────

const GRAPHIC = 'style:graphic-properties';

// A line's width in points. LibreOffice draws one of no width as a hairline.
type LineWidth = number | 'hairline';

function lineWidth(chain: StyleChain, stroke: OdfStroke | undefined): LineWidth | undefined {
    const width = stroke ? stroke.widthPt : readLength(chain.property(GRAPHIC, 'svg:stroke-width'));
    return stroke && width === 0 ? 'hairline' : width;
}

// A line's width, 0 for a hidden one, or the outline's of anything else.
function seriesWidth(chain: StyleChain, type: ChartType | undefined, styles: OdfStyles): LineWidth | undefined {
    const stroke = readStroke(chain, styles, 'solid');
    return type === 'line' && !stroke ? 0 : lineWidth(chain, stroke);
}

// In the px of the chart's box, to a hundredth.
function pxOf(width: LineWidth, ptPerPx: number): number {
    return width === 'hairline' ? 1 : Math.round((width / ptPerPx) * 100) / 100;
}

// NaN and INF, which a schema's double may be, are no number.
function numberOf(value: string | undefined): number | null {
    const number = value?.trim() ? Number(value) : Number.NaN;
    return Number.isFinite(number) ? number : null;
}
