// The selected chart's sections over a mounted Workbook, wired the way the Sheets app wires its panel: a click
// selects the chart and shows them, the data range reads the chart's block back from its refs and rewrites them,
// the Customise rows write the spec, each change one undo step.
import { afterEach, expect, test } from 'bun:test';
import {
    DEFAULT_CHART_SERIES_STYLE,
    MAX_SKETCH_POINTS,
    newChartSpecParts,
    readChartSpec,
    sampleChartSpec,
} from '@workspace/lib/charts';
import type { SheetChart } from '@workspace/lib/sheets';
import type { CellRangeRef, ChartSpec } from '@workspace/lib/types/chart';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { stored } from '../../state/factories/stored';

installHappyDom();

const { act, createElement, createRef, useState } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Workbook } = await import('../../../components/Workbook');
const { PropertyGestureContext } = await import('@workspace/ui/components/properties-panel');
const { ChartPanelSections } = await import('../../../components/ChartPanelSections');
type Sheet = import('../../../state').Sheet;
type ChartPanelState = import('../../../state').ChartPanelState;
type WorkbookInstance = import('../../../components/Workbook').WorkbookInstance;
type RefObject<T> = import('react').RefObject<T>;

const ref = (row: [number, number], column: [number, number], sheetId = 's1'): CellRangeRef => ({
    sheetId,
    row,
    column,
});

const rangeChart = (): SheetChart => ({
    id: 'c1',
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

const inlineChart = (): SheetChart => ({ ...rangeChart(), ...newChartSpecParts(sampleChartSpec('column')) });

const cell = (r: number, c: number, v: string | number) => ({ r, c, v: { v, m: String(v) } });
const table = [cell(0, 0, 'Team'), cell(0, 1, 'Points'), cell(1, 0, 'Ajax'), cell(1, 1, 42)];
const rows = [cell(2, 0, 'PSV'), cell(2, 1, 65), cell(3, 0, 'AZ'), cell(3, 1, 30)];

// React reads an input's value off its own tracker, so the native setter is what a keystroke looks like.
const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;

function Host({ data, workbook }: { data: Sheet[]; workbook: RefObject<WorkbookInstance | null> }) {
    const [panel, setPanel] = useState<ChartPanelState | null>(null);
    return createElement(
        'div',
        null,
        createElement(Workbook, {
            ref: workbook,
            ...stored(data),
            hooks: { onChartPanelChange: setPanel },
        }),
        panel &&
            createElement(
                PropertyGestureContext.Provider,
                { value: () => workbook.current?.beginGesture() ?? (() => {}) },
                createElement(ChartPanelSections, { key: panel.id, panel, workbook }),
            ),
    );
}

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

async function mount(chart: SheetChart) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const workbook = createRef<WorkbookInstance>();
    const data: Sheet[] = [
        {
            id: 's1',
            name: 'One',
            order: 0,
            row: 20,
            column: 10,
            celldata: [...table, ...rows],
            config: {},
            charts: { c1: chart },
        },
        { id: 's2', name: 'Two', order: 1, row: 20, column: 10, celldata: [...table, ...rows], config: {} },
    ];
    await act(async () => root.render(createElement(Host, { data, workbook })));
    cleanup = async () => {
        await act(async () => root.unmount());
        container.remove();
    };

    const box = container.querySelector('[data-floating-id="c1"] > *');
    if (!box) throw new Error('no chart');
    // One click: the sections show for a selected chart, with no editor to open.
    await act(async () => box.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })));
    await act(async () => document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 })));

    const spec = (): ChartSpec | null => {
        const chart = workbook.current?.getAllSheets()[0].charts?.c1;
        return chart ? readChartSpec(chart).spec : null;
    };
    const field = (selector: string) => {
        const found = container.querySelector<HTMLInputElement>(selector);
        if (!found) throw new Error(`no ${selector}`);
        return found;
    };
    const type = async (selector: string, value: string, end: 'Enter' | 'blur') => {
        const input = field(selector);
        await act(async () => {
            input.focus();
            input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
            setValue?.call(input, value);
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => {
            if (end === 'Enter') input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            else input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
        });
    };
    const toggle = (label: string) => {
        const found = [...container.querySelectorAll('label')].find((el) => el.textContent?.trim() === label);
        if (!found)
            throw new Error(
                `no "${label}"; saw ${[...container.querySelectorAll('label')].map((el) => el.textContent).join(', ')}`,
            );
        return found.querySelector<HTMLButtonElement>('button[role="checkbox"]');
    };
    const undo = () => act(async () => workbook.current?.undo());
    const stored = () => workbook.current?.getAllSheets()[0].charts?.c1;
    const drawn = () => container.querySelector('[data-floating-id="c1"] svg')?.innerHTML;
    // A section's select, beside its label.
    const choose = async (section: string, label: string, option: string) => {
        const heading = [...container.querySelectorAll('h4')].find((h) => h.textContent === section);
        const span = [...(heading?.parentElement?.querySelectorAll('span.w-14') ?? [])].find(
            (el) => el.textContent?.trim() === label,
        );
        const trigger = span?.nextElementSibling?.querySelector('[data-slot="select-trigger"]');
        if (!trigger) throw new Error(`no ${section} › ${label} row`);
        await act(async () => {
            trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
            trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        const list = [...document.querySelectorAll('[data-slot="select-content"]')].at(-1);
        const item = [...(list?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])].find(
            (el) => el.textContent?.trim() === option,
        );
        if (!item) throw new Error(`no "${option}" under ${section} › ${label}`);
        await act(async () => {
            item.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
            item.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
    };
    return { container, workbook, spec, field, type, toggle, undo, stored, drawn, choose };
}

test('a selected chart shows the shared sections, its data range rows inside the Chart section', async () => {
    const { container, field } = await mount(rangeChart());
    const headings = [...container.querySelectorAll('h4')].map((h) => h.textContent);
    expect(headings).toEqual([
        'Chart',
        'Horizontal axis',
        'Vertical axis',
        'Series',
        'Labels',
        'Fill',
        'Stroke',
        'Sketch',
    ]);
    const section = field('input[aria-label="Data range"]').closest('.border-b');
    expect(section?.querySelector('h4')?.textContent).toBe('Chart');
});

test('the data range shows the chart’s block and how it reads', async () => {
    const { field, toggle } = await mount(rangeChart());
    expect(field('input[aria-label="Data range"]').value).toBe('A1:B4');
    expect(toggle('Switch rows/columns')?.getAttribute('aria-checked')).toBe('false');
    expect(toggle('Use row 1 as headers')?.getAttribute('aria-checked')).toBe('true');
    expect(toggle('Use column A as labels')?.getAttribute('aria-checked')).toBe('true');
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
