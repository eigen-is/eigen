// A selected chart on the clipboard: ⌘C writes one chart item with its ranges read into inline data and marks no
// cells copied, ⌘X deletes it too, and ⌘V with a chart focused pastes one, linked to its cells in the workbook it
// was copied from and inline anywhere else.
import { afterEach, expect, spyOn, test } from 'bun:test';
import { FLAT_CHART_LOOK, newChartSpecParts, readChartSpec, sampleChartSpec } from '@workspace/lib/charts';
import { readEigenClipboard } from '@workspace/lib/clipboard';
import type { SheetChart } from '@workspace/lib/sheets';
import type { CellRangeRef, ChartLook, ChartSpec } from '@workspace/lib/types/chart';
import { serializeFill } from '@workspace/lib/vector';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { stored } from '../../state/factories/stored';

installHappyDom();

const { act, createElement, createRef } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Workbook } = await import('../../../components/Workbook');
const copyModule = await import('../../../state/events/copy');
const clipboardModule = await import('../../../state/modules/clipboard');
type Sheet = import('../../../state').Sheet;
type WorkbookInstance = import('../../../components/Workbook').WorkbookInstance;

const ref = (row: [number, number], column: [number, number]): CellRangeRef => ({ sheetId: 's1', row, column });

const rangeSpec = (values: CellRangeRef): ChartSpec => ({
    ...sampleChartSpec('column'),
    title: { text: 'Scores' },
    data: {
        source: 'range',
        categories: ref([1, 2], [0, 0]),
        series: [{ id: 's-1', name: ref([0, 0], [1, 1]), values }],
    },
});

const chart: SheetChart = {
    id: 'c1',
    index: 'a0',
    x: 300,
    y: 10,
    width: 400,
    height: 300,
    ...newChartSpecParts(rangeSpec(ref([1, 2], [1, 1]))),
};

const cell = (r: number, c: number, v: string | number) => ({ r, c, v: { v, m: String(v) } });

let cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
    for (const cleanup of cleanups) await cleanup();
    cleanups = [];
});

// A rough, hatched look as Vector stores it on a chart element.
const ROUGH: ChartLook = {
    fill: serializeFill({ type: 'solid', color: '#ffeeaa', style: 'cross-hatch' }),
    color: '#334455',
    strokeColor: '#556677',
    strokeWidth: 3,
    strokeStyle: 'dashed',
    roughness: 2,
    seed: 4242,
};

async function mount({
    allowEdit = true,
    spec = rangeSpec(ref([1, 2], [1, 1])),
    look = {} as Partial<ChartLook>,
    forged = {} as Record<string, string>,
} = {}) {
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
            celldata: [
                cell(0, 0, 'Team'),
                cell(0, 1, 'Points'),
                cell(1, 0, 'Ajax'),
                cell(1, 1, 42),
                cell(2, 0, 'PSV'),
                cell(2, 1, 65),
            ],
            config: {},
            charts: { c1: { ...chart, ...newChartSpecParts(spec), ...look, ...forged } },
        },
    ];
    await act(async () => {
        root.render(createElement(Workbook, { ref: workbook, ...stored(data), allowEdit }));
    });
    cleanups.push(async () => {
        await act(async () => root.unmount());
        container.remove();
    });
    const charts = () => Object.values(workbook.current?.getAllSheets()[0].charts ?? {});
    const select = async () => {
        const box = container.querySelector<HTMLElement>('[data-floating-id="c1"] > *');
        if (!box) throw new Error('no chart');
        await act(async () => {
            box.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
            box.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        });
        return box;
    };
    const undo = () => act(async () => workbook.current?.undo());
    return { charts, select, undo };
}

// The key as the workbook sees it, then the native event the browser fires after it.
async function shortcut(code: 'KeyC' | 'KeyX' | 'KeyV', clipboardData = new DataTransfer()) {
    const target = document.activeElement ?? document.body;
    const type = { KeyC: 'copy', KeyX: 'cut', KeyV: 'paste' }[code];
    const event = new ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true });
    await act(async () => {
        target.dispatchEvent(
            new KeyboardEvent('keydown', { code, key: code.at(-1)?.toLowerCase(), metaKey: true, bubbles: true }),
        );
        target.dispatchEvent(event);
    });
    return { event, clipboardData };
}

test('⌘C on a selected chart writes the chart with its cells as inline data, and marks no cells copied', async () => {
    const copied = spyOn(copyModule, 'handleCopy');
    try {
        const { select } = await mount();
        await select();
        // The pending copy is one per process, and an earlier file's cell copy can still sit in it.
        clipboardModule.consumePendingCopy();
        const { event, clipboardData } = await shortcut('KeyC');
        expect(event.defaultPrevented).toBe(true);
        expect(copied).not.toHaveBeenCalled();
        expect(clipboardModule.consumePendingCopy()).toBeNull();
        expect(clipboardData.getData('text/plain')).toBe('');
        const [item, ...rest] = readEigenClipboard(clipboardData)?.items ?? [];
        expect(rest).toEqual([]);
        expect(item).toMatchObject({ type: 'chart', width: 400, height: 300 });
        expect(item?.type === 'chart' && readChartSpec(item.parts).spec?.data).toEqual({
            source: 'inline',
            categories: ['Ajax', 'PSV'],
            series: [{ id: 's-1', name: 'Points', values: [42, 65] }],
        });
    } finally {
        copied.mockRestore();
    }
});

test('a chart showing #REF! copies nothing', async () => {
    const { select } = await mount({ spec: rangeSpec(ref([1, 2], [0, 1])) });
    await select();
    const { event, clipboardData } = await shortcut('KeyC');
    expect(event.defaultPrevented).toBe(false);
    expect(readEigenClipboard(clipboardData)).toBeNull();
});

test('⌘C in a text field while a chart is selected leaves the copy to the field', async () => {
    const { select } = await mount();
    await select();
    const field = document.body.appendChild(document.createElement('input'));
    field.focus();
    const event = new ClipboardEvent('copy', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
    await act(async () => field.dispatchEvent(event));
    field.remove();
    expect(event.defaultPrevented).toBe(false);
});

test('⌘C carries the look the chart stores, and a chart storing none copies flat', async () => {
    const rough = await mount({ look: ROUGH });
    await rough.select();
    const { clipboardData } = await shortcut('KeyC');
    expect(readEigenClipboard(clipboardData)?.items[0]).toMatchObject({ type: 'chart', look: ROUGH });
    await cleanups.shift()?.();

    const flat = await mount();
    await flat.select();
    const copied = await shortcut('KeyC');
    expect(readEigenClipboard(copied.clipboardData)?.items[0]).toMatchObject({ look: FLAT_CHART_LOOK });
});
