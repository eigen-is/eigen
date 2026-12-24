// The selected chart's sections over a mounted Workbook, wired the way the Sheets app wires its panel: a click
// selects the chart and shows them, the data range reads the chart's block back from its refs, and a field typed key
// by key is one undo step through the workbook's gesture.
import { afterEach, expect, test } from 'bun:test';
import {
    DEFAULT_CHART_SERIES_STYLE,
    MAX_SKETCH_POINTS,
    newChartSpecParts,
    readChartSpec,
    sampleChartSpec,
} from '@workspace/lib/charts';
import type { ChartRecord } from '@workspace/lib/sheets/ops';
import type { CellRangeRef } from '@workspace/lib/types/chart';
import { type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import type { SheetSpec } from '../../book';
import { stored } from '../../document';

installHappyDom();

const { act, createElement, createRef, useState } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Workbook } = await import('../../../components/Workbook');
const { ChartPanelSections } = await import('../../../components/ChartPanelSections');
const { PropertyGestureContext, PropertyHistoryContext } = await import('@workspace/ui/components/properties-panel');
type ChartPanelState = import('../../../state').ChartPanelState;
type WorkbookInstance = import('../../../components/Workbook').WorkbookInstance;
type RefObject<T> = import('react').RefObject<T>;

const ref = (row: [number, number], column: [number, number], sheetId = 's1'): CellRangeRef => ({
    sheetId,
    row,
    column,
});

const rangeChart = (): ChartRecord => ({
    index: 'a0',
    x: 300,
    y: 10,
    width: 400,
    height: 300,
    ...newChartSpecParts({
        ...sampleChartSpec('column'),
        title: { text: 'Scores' },
        series: { 's-1': { ...DEFAULT_CHART_SERIES_STYLE, color: '#000000' } },
        data: {
            source: 'range',
            categories: ref([1, 3], [0, 0]),
            series: [{ id: 's-1', name: ref([0, 0], [1, 1]), values: ref([1, 3], [1, 1]) }],
        },
    }),
});

const inlineChart = (): ChartRecord => ({
    ...rangeChart(),
    ...newChartSpecParts(sampleChartSpec('column')),
});

const cells = { A1: 'Team', B1: 'Points', A2: 'Ajax', B2: 42, A3: 'PSV', B3: 65, A4: 'AZ', B4: 30 };

function Host({ data, workbook }: { data: ReturnType<typeof stored>; workbook: RefObject<WorkbookInstance | null> }) {
    const [panel, setPanel] = useState<ChartPanelState | null>(null);
    return createElement(
        'div',
        null,
        createElement(Workbook, {
            ref: workbook,
            ...data,
            hooks: { onChartPanelChange: setPanel },
        }),
        panel &&
            createElement(
                PropertyGestureContext.Provider,
                { value: () => workbook.current?.beginGesture() ?? (() => {}) },
                createElement(
                    PropertyHistoryContext.Provider,
                    { value: { undo: () => workbook.current?.undo(), redo: () => workbook.current?.redo() } },
                    createElement(ChartPanelSections, { key: panel.id, panel, workbook }),
                ),
            ),
    );
}

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

async function mount(chart: ChartRecord) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const workbook = createRef<WorkbookInstance>();
    const data: SheetSpec[] = [
        { id: 's1', name: 'One', cells, records: { chart: { c1: chart } } },
        { id: 's2', name: 'Two', cells },
    ];
    await act(async () => root.render(createElement(Host, { data: stored(...data), workbook })));
    cleanup = async () => {
        await act(async () => root.unmount());
        container.remove();
    };

    const box = container.querySelector('[data-floating-id="c1"] > *');
    if (!box) throw new Error('no chart');
    // One click: the sections show for a selected chart, with no editor to open.
    await act(async () => box.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })));
    await act(async () => document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 })));

    const field = (selector: string) => {
        const found = container.querySelector<HTMLInputElement>(selector);
        if (!found) throw new Error(`no ${selector}`);
        return found;
    };
    const toggle = (label: string) => {
        const found = [...container.querySelectorAll('label')].find((el) => el.textContent?.trim() === label);
        if (!found)
            throw new Error(
                `no "${label}"; saw ${[...container.querySelectorAll('label')].map((el) => el.textContent).join(', ')}`,
            );
        return found.querySelector<HTMLButtonElement>('button[role="checkbox"]');
    };
    const record = () => workbook.current?.book().sheet('s1')?.records('chart').get('c1');
    const title = () => readChartSpec(record() ?? {}).spec?.title;
    const press = (redo: boolean) => act(async () => (redo ? workbook.current?.redo() : workbook.current?.undo()));
    return { container, field, toggle, record, title, press };
}

test('a title typed key by key undoes and redoes as one step, and the next field typed is a step of its own', async () => {
    const { field, title, press } = await mount(rangeChart());
    const input = field('input[placeholder="Chart title"]');
    await act(async () => input.focus());
    for (const text of ['G', 'Go', 'Goals']) await type(input, text);
    await act(async () => input.blur());
    await act(async () => input.focus());
    await type(input, 'Goals!');
    await act(async () => input.blur());
    expect(title()?.text).toBe('Goals!');
    await press(false);
    expect(title()?.text).toBe('Goals');
    await press(false);
    expect(title()?.text).toBe('Scores');
    await press(true);
    expect(title()?.text).toBe('Goals');
});

test('Width under All series and the line widths it clears are one undo step', async () => {
    const combo = sampleChartSpec('combo');
    const line = { smooth: false, widthPx: 6 };
    const series = { ...combo.series, 's-3': { ...combo.series['s-3'], line } };
    const { field, record, press } = await mount({ ...rangeChart(), ...newChartSpecParts({ ...combo, series }) });
    const widths = () => [record()?.seriesStrokeWidth, readChartSpec(record() ?? {}).spec?.series['s-3'].line.widthPx];
    const before = widths();
    expect(before[1]).toBe(6);
    const input = field('input[aria-label="Series width"]');
    await act(async () => input.focus());
    for (const text of ['1', '12']) await type(input, text);
    await act(async () => input.blur());
    expect(widths()).toEqual([12, null]);
    await press(false);
    expect(widths()).toEqual(before);
});

test('a selected chart shows the shared sections, its data range rows inside the Chart section', async () => {
    const { container, field } = await mount(rangeChart());
    const headings = [...container.querySelectorAll('h4')].map((h) => h.textContent);
    expect(headings).toEqual([
        'Chart',
        'Horizontal axis',
        'Vertical axis',
        'Series',
        'Axes and gridlines',
        'Labels',
        'Background',
        'Border',
        'Shape',
        'Sketch',
    ]);
    const section = field('input[aria-label="Data range"]').closest('.app-section');
    expect(section?.querySelector('h4')?.textContent).toBe('Chart');
});

test('a pie has no axes, so it shows no axes and gridlines rows', async () => {
    const { container } = await mount({
        ...rangeChart(),
        ...newChartSpecParts(sampleChartSpec('pie')),
    });
    const headings = [...container.querySelectorAll('h4')].map((h) => h.textContent);
    expect(headings).toEqual(['Chart', 'Slices', 'Labels', 'Background', 'Border', 'Shape', 'Sketch']);
});

test('the data range shows the chart’s block and how it reads', async () => {
    const { field, toggle } = await mount(rangeChart());
    expect(field('input[aria-label="Data range"]').value).toBe('A1:B4');
    expect(toggle('Switch rows/columns')?.getAttribute('aria-checked')).toBe('false');
    expect(toggle('Use row 1 as headers')?.getAttribute('aria-checked')).toBe('true');
    expect(toggle('Use column A as labels')?.getAttribute('aria-checked')).toBe('true');
});

test('Esc puts the data range back, and leaving the field then writes nothing', async () => {
    const { field, record } = await mount(rangeChart());
    const before = record();
    const input = field('input[aria-label="Data range"]');
    await act(async () => input.focus());
    await type(input, 'A1:B3');
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(input.value).toBe('A1:B4');
    await act(async () => input.blur());
    expect(record()).toEqual(before);
    // The chart is still selected, so its panel still shows.
    expect(field('input[aria-label="Data range"]').value).toBe('A1:B4');
});

test('leaving the data range writes a typed range, and nothing when it was left as it was', async () => {
    const { field, record, press } = await mount(rangeChart());
    const before = record();
    const input = field('input[aria-label="Data range"]');
    await act(async () => input.focus());
    await type(input, 'A1:B3');
    await act(async () => input.blur());
    expect(record()).not.toEqual(before);

    // The range changes under a field nobody typed in, and under one typed back to what it was.
    await act(async () => input.focus());
    await press(false);
    expect(input.value).toBe('A1:B4');
    await act(async () => input.blur());
    expect(record()).toEqual(before);
    await press(true);
    await act(async () => input.focus());
    await type(input, 'A1:B');
    await type(input, 'A1:B3');
    await press(false);
    await act(async () => input.blur());
    expect(record()).toEqual(before);
});

test('⌘Z in the data range undoes the range Enter wrote', async () => {
    const { field, record } = await mount(rangeChart());
    const before = record();
    const input = field('input[aria-label="Data range"]');
    const key = (init: KeyboardEventInit) =>
        act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true })));
    await act(async () => input.focus());
    await type(input, 'A1:B3');
    await key({ key: 'Enter' });
    expect(record()).not.toEqual(before);
    await key({ key: 'z', metaKey: true });
    expect(record()).toEqual(before);
    expect(input.value).toBe('A1:B4');
});

test('the message of a refused data range describes the field until Esc drops the range', async () => {
    const { field } = await mount(rangeChart());
    const input = field('input[aria-label="Data range"]');
    const description = () => document.getElementById(input.getAttribute('aria-describedby') ?? '')?.textContent;
    await act(async () => input.focus());
    await type(input, 'nowhere');
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(description()).toBe('Enter a range such as A1:D10');
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(input.getAttribute('aria-invalid')).toBe('false');
    expect(description()).toBeUndefined();
});

test('a series row is named by its name cell, as the chart’s legend is', async () => {
    const { container } = await mount(rangeChart());
    const labels = [...container.querySelectorAll('span.w-14')].map((span) => span.textContent?.trim());
    expect(labels).toContain('Points');
    expect(labels).not.toContain('Series 1');
});

test('an inline chart edits its data in the grid dialog instead of a data range', async () => {
    const { container } = await mount(inlineChart());
    expect(container.querySelector('input[aria-label="Data range"]')).toBeNull();
    expect([...container.querySelectorAll('button')].some((button) => button.textContent?.includes('Edit data'))).toBe(
        true,
    );
});

test('a range chart past the sketch cap says so under Sketch', async () => {
    const chart = rangeChart();
    const { spec } = readChartSpec(chart);
    if (!spec) throw new Error('no spec');
    const many = newChartSpecParts({
        ...spec,
        data: {
            source: 'range',
            categories: null,
            series: [{ id: 's-1', name: 'Points', values: ref([1, MAX_SKETCH_POINTS + 1], [1, 1]) }],
        },
    });
    const capped = await mount({ ...chart, ...many });
    expect(capped.container.textContent).toContain(`Past ${MAX_SKETCH_POINTS} points`);
    await cleanup?.();
    cleanup = undefined;
    const small = await mount(rangeChart());
    expect(small.container.textContent).not.toContain(`Past ${MAX_SKETCH_POINTS} points`);
});
