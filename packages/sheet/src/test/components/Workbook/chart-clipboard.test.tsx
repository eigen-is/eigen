// A selected chart on the clipboard: ⌘C writes one chart item with its ranges read into inline data and the look it
// stores, and marks no cells copied. A chart showing #REF! copies nothing, and a text field keeps its own ⌘C. ⌘X
// deletes the chart it copied, and ⌘V pastes a chart item as a new chart, which keeps its ranges when this workbook
// copied it.
import { afterEach, expect, spyOn, test } from 'bun:test';
import {
    FLAT_CHART_LOOK,
    newChartSpecParts,
    readChartLook,
    readChartSpec,
    sampleChartSpec,
} from '@workspace/lib/charts';
import { buildChartClipboardItem, readEigenClipboard, writeEigenClipboard } from '@workspace/lib/clipboard';
import type { ChartRecord } from '@workspace/lib/sheets/ops';
import type { CellRangeRef, ChartLook, ChartSpec } from '@workspace/lib/types/chart';
import { serializeFill } from '@workspace/lib/vector';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { stored } from '../../document';

installHappyDom();

const { act, createElement, createRef } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Workbook } = await import('../../../components/Workbook');
type WorkbookInstance = import('../../../components/Workbook').WorkbookInstance;
const copyModule = await import('../../../state/events/copy');
const clipboardModule = await import('../../../state/modules/clipboard');

const ref = (row: [number, number], column: [number, number]): CellRangeRef => ({ sheetId: 's1', row, column });

const rangeSpec = (values: CellRangeRef): ChartSpec => ({
    ...sampleChartSpec({ type: 'column', orientation: 'vertical' }),
    title: { text: 'Scores' },
    data: {
        source: 'range',
        categories: ref([1, 2], [0, 0]),
        series: [{ id: 's-1', name: ref([0, 0], [1, 1]), values }],
    },
});

const chart: ChartRecord = {
    index: 'a0',
    x: 300,
    y: 10,
    width: 400,
    height: 300,
    ...newChartSpecParts(rangeSpec(ref([1, 2], [1, 1]))),
};

let cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
    for (const cleanup of cleanups) await cleanup();
    cleanups = [];
});

// A rough, hatched look as Vector stores it on a chart element.
const ROUGH: ChartLook = {
    fill: serializeFill({ type: 'solid', color: '#ffeeaa', style: 'cross-hatch' }),
    strokeColor: '#556677',
    strokeWidth: 3,
    strokeStyle: 'dashed',
    corners: 'curved',
    roughness: 2,
    seed: 4242,
    color: '#334455',
    axisColor: '#667788',
    axisWidth: 4,
    axisStyle: 'dotted',
    seriesFillStyle: 'cross-hatch',
    seriesStrokeWidth: 3,
};

async function mount({
    spec = rangeSpec(ref([1, 2], [1, 1])),
    look = {} as Partial<ChartLook>,
    allowEdit = true,
} = {}) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const data = stored({
        id: 's1',
        name: 'One',
        cells: { A1: 'Team', B1: 'Points', A2: 'Ajax', B2: 42, A3: 'PSV', B3: 65 },
        records: { chart: { c1: { ...chart, ...newChartSpecParts(spec), ...look } } },
    });
    const workbook = createRef<WorkbookInstance>();
    await act(async () => {
        root.render(createElement(Workbook, { ...data, ref: workbook, allowEdit }));
    });
    cleanups.push(async () => {
        await act(async () => root.unmount());
        container.remove();
    });
    const select = async () => {
        const box = container.querySelector<HTMLElement>('[data-floating-id="c1"] > *');
        if (!box) throw new Error('no chart');
        await act(async () => {
            box.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
            box.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        });
        return box;
    };
    const charts = () => [...(workbook.current?.book().sheet('s1')?.records('chart') ?? [])];
    // The one chart the test did not begin with.
    const pasted = () => charts().find(([id]) => id !== 'c1')?.[1] ?? {};
    const undo = () => act(async () => workbook.current?.undo());
    return { select, charts, pasted, undo };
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

// A chart item as another app, such as Docs or a canvas, writes one.
function written(parts: Record<string, string>, look: Partial<ChartLook> = {}) {
    const item = buildChartClipboardItem({ chart: parts, box: { width: 320.5, height: 200 }, look });
    if (!item) throw new Error('no item');
    const clipboardData = new DataTransfer();
    writeEigenClipboard(new ClipboardEvent('copy', { clipboardData }), { version: 1, items: [item] });
    return clipboardData;
}

// ⌘C as the workbook sees it, then the native copy event the browser fires after it.
async function copyShortcut() {
    const target = document.activeElement ?? document.body;
    const clipboardData = new DataTransfer();
    const event = new ClipboardEvent('copy', { clipboardData, bubbles: true, cancelable: true });
    await act(async () => {
        target.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyC', key: 'c', metaKey: true, bubbles: true }));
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
        const { event, clipboardData } = await copyShortcut();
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
    const { event, clipboardData } = await copyShortcut();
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
    const { clipboardData } = await copyShortcut();
    expect(readEigenClipboard(clipboardData)?.items[0]).toMatchObject({ type: 'chart', look: ROUGH });
    await cleanups.shift()?.();

    const flat = await mount();
    await flat.select();
    const copied = await copyShortcut();
    expect(readEigenClipboard(copied.clipboardData)?.items[0]).toMatchObject({ look: FLAT_CHART_LOOK });
});

test('⌘X copies the chart and deletes it as one undo step; a viewer’s only copies', async () => {
    const { select, charts, undo } = await mount();
    await select();
    const { clipboardData } = await shortcut('KeyX');
    expect(readEigenClipboard(clipboardData)?.items).toHaveLength(1);
    expect(charts()).toEqual([]);
    await undo();
    expect(charts().map(([id]) => id)).toEqual(['c1']);

    const viewer = await mount({ allowEdit: false });
    await viewer.select();
    const cut = await shortcut('KeyX');
    expect(readEigenClipboard(cut.clipboardData)?.items).toHaveLength(1);
    expect(viewer.charts().map(([id]) => id)).toEqual(['c1']);
});

test('⌘V of this workbook’s own copy pastes a chart linked to the same cells, one undo step', async () => {
    const { select, charts, pasted, undo } = await mount();
    await select();
    const { clipboardData } = await shortcut('KeyC');
    const { event } = await shortcut('KeyV', clipboardData);
    expect(event.defaultPrevented).toBe(true);
    expect(pasted()).toMatchObject({ width: 400, height: 300 });
    expect(readChartSpec(pasted()).stored).toEqual(readChartSpec(chart).stored);
    expect(readChartSpec(pasted()).spec?.data.source).toBe('range');
    await undo();
    expect(charts()).toHaveLength(1);
});

test('⌘X then ⌘V in the same workbook moves the chart and keeps its ranges', async () => {
    const { select, charts } = await mount();
    await select();
    const before = charts()[0][1];
    const { clipboardData } = await shortcut('KeyX');
    expect(charts()).toEqual([]);
    // The cut chart's focus went with it; the cell input takes the paste.
    (document.querySelector<HTMLElement>('#sheet-rich-text-editor') ?? document.body).focus();
    const { event } = await shortcut('KeyV', clipboardData);
    expect(event.defaultPrevented).toBe(true);
    expect(charts().map(([, chart]) => readChartSpec(chart).stored)).toEqual([readChartSpec(before).stored]);
});

test('⌘V in another workbook pastes the inline chart', async () => {
    const source = await mount();
    await source.select();
    const { clipboardData } = await shortcut('KeyC');
    const inline = readEigenClipboard(clipboardData)?.items[0];
    await cleanups.shift()?.();

    const target = await mount();
    await target.select();
    await shortcut('KeyV', clipboardData);
    expect(readChartSpec(target.pasted()).stored).toEqual(
        inline?.type === 'chart' ? readChartSpec(inline.parts).stored : {},
    );
});

test('a chart item another app wrote pastes as an inline chart at its size, with its look', async () => {
    const parts = newChartSpecParts(sampleChartSpec({ type: 'pie', orientation: 'vertical' }));
    const { select, pasted } = await mount();
    await select();
    await shortcut('KeyV', written(parts, ROUGH));
    expect(pasted()).toMatchObject({ ...parts, width: 320.5, height: 200 });
    expect(readChartLook(pasted())).toEqual(ROUGH);
    const back = await shortcut('KeyC');
    expect(readEigenClipboard(back.clipboardData)?.items[0]).toMatchObject({ type: 'chart', parts, look: ROUGH });
});
