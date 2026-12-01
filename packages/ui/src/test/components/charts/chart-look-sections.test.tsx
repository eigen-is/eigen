// A chart's own look rows: its axes and gridlines and its label color, merged across the selected charts, with a
// Series section of its own for several charts. Each row writes its own field, and charts that disagree show '—'.
// The axes rows show only while a chart has axes, which a pie has not.
import { afterEach, describe, expect, mock, test } from 'bun:test';
import { FLAT_CHART_LOOK } from '@workspace/lib/charts';
import type { ChartLook } from '@workspace/lib/types/chart';
import { type } from '../../form-contract';
import { installHappyDom } from '../../happy-dom';

installHappyDom();

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { ChartLookSections } = await import('../../../components/charts');

let unmount = async () => {};
afterEach(() => unmount());

async function mount(charts: ChartLook[], hasAxes = true) {
    const onChange = mock((_patch: Partial<ChartLook>) => {});
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(createElement(ChartLookSections, { charts, hasAxes, onChange })));
    unmount = async () => {
        await act(async () => root.unmount());
        container.remove();
    };
    const sections = [...container.querySelectorAll('h4')].map((h) => h.textContent);
    return { container, sections, onChange };
}

// A section's row control, beside its label span.
function row(container: HTMLElement, section: string, label: string): HTMLElement {
    const heading = [...container.querySelectorAll('h4')].find((h) => h.textContent === section);
    const span = [...(heading?.parentElement?.querySelectorAll('span.w-14') ?? [])].find(
        (s) => s.textContent?.trim() === label,
    );
    const control = span?.nextElementSibling;
    if (!(control instanceof HTMLElement)) throw new Error(`no ${section} › ${label} row`);
    return control;
}

const rowsOf = (container: HTMLElement, section: string) => {
    const heading = [...container.querySelectorAll('h4')].find((h) => h.textContent === section);
    return [...(heading?.parentElement?.querySelectorAll('span.w-14') ?? [])].map((s) => s.textContent?.trim());
};

async function typeInRow(container: HTMLElement, section: string, label: string, value: string) {
    const input = row(container, section, label).querySelector('input');
    if (!input) throw new Error(`no field under ${section} › ${label}`);
    await act(async () => input.focus());
    await type(input, value);
}

async function openSelect(container: HTMLElement, section: string, label: string) {
    const trigger = row(container, section, label).querySelector('[data-slot="select-trigger"]');
    await act(async () => {
        trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        trigger?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const list = [...document.querySelectorAll('[data-slot="select-content"]')].at(-1);
    return [...(list?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
}

async function choose(container: HTMLElement, section: string, label: string, option: string) {
    const item = (await openSelect(container, section, label)).find((el) => el.textContent?.trim() === option);
    if (!item) throw new Error(`no "${option}" under ${section} › ${label}`);
    await act(async () => {
        item.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        item.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
}

async function pickSwatch(container: HTMLElement, section: string, label: string) {
    const trigger = row(container, section, label).querySelector('button');
    await act(async () => trigger?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    const swatch = document.querySelector<HTMLButtonElement>('[data-slot="popover-content"] button[title^="#"]');
    if (!swatch) throw new Error('the color popover has no swatch');
    await act(async () => swatch.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    return swatch.title;
}

describe('ChartLookSections', () => {
    // One chart's series rows sit in its editor's Series section instead.
    test('one chart: its axes and gridlines, then its labels', async () => {
        const { container, sections } = await mount([FLAT_CHART_LOOK]);
        expect(sections).toEqual(['Axes and gridlines', 'Labels']);
        expect(rowsOf(container, 'Axes and gridlines')).toEqual(['Color', 'Width', 'Style']);
        expect(rowsOf(container, 'Labels')).toEqual(['Color']);
    });

    test('a chart with no axes, such as a pie, has no axes and gridlines rows', async () => {
        expect((await mount([FLAT_CHART_LOOK], false)).sections).toEqual(['Labels']);
        await unmount();
        expect((await mount([FLAT_CHART_LOOK, FLAT_CHART_LOOK], false)).sections).toEqual(['Series', 'Labels']);
    });

    test('several charts get a Series section, its fill offering None and the four fill styles', async () => {
        const { container, sections } = await mount([FLAT_CHART_LOOK, FLAT_CHART_LOOK]);
        expect(sections).toEqual(['Axes and gridlines', 'Series', 'Labels']);
        expect(rowsOf(container, 'Series')).toEqual(['Fill', 'Width']);
        const options = await openSelect(container, 'Series', 'Fill');
        expect(options.map((el) => el.textContent?.trim())).toEqual([
            'None',
            'Solid',
            'Hachure',
            'Cross-hatch',
            'Zigzag',
        ]);
    });

    test('each row writes its own field', async () => {
        const labels = await mount([FLAT_CHART_LOOK]);
        const color = await pickSwatch(labels.container, 'Labels', 'Color');
        expect(labels.onChange.mock.calls).toEqual([[{ color }]]);
        await unmount();

        const { container, onChange } = await mount([FLAT_CHART_LOOK, FLAT_CHART_LOOK]);
        const axisColor = await pickSwatch(container, 'Axes and gridlines', 'Color');
        await typeInRow(container, 'Axes and gridlines', 'Width', '3');
        await choose(container, 'Axes and gridlines', 'Style', 'Dotted');
        await choose(container, 'Series', 'Fill', 'None');
        await typeInRow(container, 'Series', 'Width', '4');
        expect(onChange.mock.calls.map(([patch]) => patch)).toEqual([
            { axisColor },
            { axisWidth: 3 },
            { axisStyle: 'dotted' },
            { seriesFillStyle: 'none' },
            { seriesStrokeWidth: 4 },
        ]);
    });

    test('charts that disagree show a mixed value', async () => {
        const other: ChartLook = { ...FLAT_CHART_LOOK, axisWidth: 5, seriesFillStyle: 'zigzag', color: '#123456' };
        const { container } = await mount([FLAT_CHART_LOOK, other]);
        const width = row(container, 'Axes and gridlines', 'Width').querySelector('input');
        expect(width?.value).toBe('');
        expect(width?.placeholder).toBe('—');
        expect(row(container, 'Series', 'Fill').textContent).toBe('—');
        expect(row(container, 'Labels', 'Color').textContent).toBe('—');
        expect(row(container, 'Axes and gridlines', 'Style').textContent).toBe('Solid');
    });
});
