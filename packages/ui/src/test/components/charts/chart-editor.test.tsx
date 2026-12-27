// The chart editor of the properties panel: its types, stacking, font, titles, axes, legend, gridlines, series and
// slice colors, data labels and Edit data each write one change, and a typed title is one gesture until left or undone.
// A series picked in the Series select has rows of its own: its type, axis, width, color and data labels.
import { afterEach, describe, expect, test } from 'bun:test';
import {
    applyChartSpecChange,
    chartColor,
    chartReversed,
    DEFAULT_CHART_SERIES_STYLE,
    FLAT_CHART_LOOK,
    parseChartSpec,
    sampleChartSpec,
} from '@workspace/lib/charts';
import { EIGEN_FONT_NAMES } from '@workspace/lib/constants/fonts';
import type {
    ChartAxis,
    ChartLook,
    ChartSeriesStyle,
    ChartSpec,
    ChartSpecChange,
    ChartStacking,
    ChartType,
    StoredChartSpec,
} from '@workspace/lib/types/chart';
import { type } from '../../form-contract';
import { installHappyDom } from '../../happy-dom';

installHappyDom();

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { PropertyGestureContext, PropertyHistoryContext } = await import('../../../components/properties-panel');
const { ChartEditor } = await import('../../../components/charts');
const { detectPlatform } = await import('@tanstack/react-hotkeys');

const MOD = detectPlatform() === 'mac' ? { metaKey: true } : { ctrlKey: true };

let cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
    for (const cleanup of cleanups) await cleanup();
    cleanups = [];
});

// Mounts the editor over `spec`, applying every change onto what the host stores and feeding the spec that reads back
// in, as a host does; `host` is what a sheet passes for a range chart, or the Docs app's own Edit data. `changes`
// holds the specs read back.
async function mount(
    spec: ChartSpec,
    beginGesture?: () => () => void,
    host: {
        categories?: string[];
        seriesNames?: string[];
        onEditData?: () => void;
        look?: ChartLook;
        onLookChange?: (patch: Partial<ChartLook>) => void;
    } = {},
    history: { undo: () => void; redo: () => void } | null = null,
) {
    const changes: ChartSpec[] = [];
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    let current = spec;
    let stored: StoredChartSpec = JSON.parse(JSON.stringify(spec));
    const draw = async () => {
        const editor = createElement(ChartEditor, {
            spec: current,
            stored,
            look: FLAT_CHART_LOOK,
            onLookChange: () => {},
            ...host,
            onChange: (change: ChartSpecChange) => {
                stored = applyChartSpecChange(stored, change);
                const next = parseChartSpec(JSON.stringify(stored));
                if (!next) throw new Error('the change made a spec that does not read');
                changes.push(next);
                current = next;
                void draw();
            },
        });
        await act(async () => {
            const held = createElement(PropertyHistoryContext.Provider, { value: history }, editor);
            root.render(
                beginGesture ? createElement(PropertyGestureContext.Provider, { value: beginGesture }, held) : held,
            );
        });
    };
    await draw();
    cleanups.push(async () => {
        await act(async () => root.unmount());
        container.remove();
    });

    // A spec that arrives from elsewhere, such as a peer's.
    const show = async (next: ChartSpec) => {
        current = next;
        stored = JSON.parse(JSON.stringify(next));
        await draw();
    };
    const sectionTitles = () => [...container.querySelectorAll('h4')].map((h) => h.textContent);
    const rowLabels = () => [...container.querySelectorAll('span.w-14')].map((span) => span.textContent?.trim() ?? '');
    const rowsIn = (section: string) => {
        const heading = [...container.querySelectorAll('h4')].find((h) => h.textContent === section);
        return [...(heading?.parentElement?.querySelectorAll('span.w-14') ?? [])].map((s) => s.textContent?.trim());
    };
    // A box's label sits beside it, outside the row label column.
    const boxLabels = () =>
        [...container.querySelectorAll('label')]
            .filter((label) => label.querySelector('button[role="checkbox"]'))
            .map((label) => label.textContent?.trim() ?? '');
    const input = (placeholder: string) => {
        const found = container.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`);
        if (!found) throw new Error(`no "${placeholder}" field; saw ${rowLabels().join(', ')}`);
        return found;
    };
    const typeIn = async (placeholder: string, value: string) => {
        const field = input(placeholder);
        await act(async () => field.focus());
        await type(field, value);
    };
    // The keydown, returned so a test can see whether the browser's own handling of it was prevented.
    const press = async (placeholder: string, init: KeyboardEventInit) => {
        const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
        await act(async () => input(placeholder).dispatchEvent(event));
        return event;
    };
    const blur = async (placeholder: string) => {
        const field = input(placeholder);
        await act(async () => field.dispatchEvent(new Event('focusout', { bubbles: true })));
    };
    // A row's control sits beside its label span. `section` tells apart a label two sections share, such as Type.
    const row = (label: string, section?: string) => {
        const heading = [...container.querySelectorAll('h4')].find((h) => h.textContent === section);
        const scope = section === undefined ? container : heading?.parentElement;
        const span = [...(scope?.querySelectorAll('span.w-14') ?? [])].find((s) => s.textContent?.trim() === label);
        const control = span?.nextElementSibling;
        if (!control) throw new Error(`no "${label}" row; saw ${rowLabels().join(', ')}`);
        return control as HTMLElement;
    };
    const choose = async (label: string, option: string, section?: string) => {
        const trigger = row(label, section).querySelector('[data-slot="select-trigger"]');
        if (!trigger) throw new Error(`"${label}" is not a select`);
        await act(async () => {
            trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
            trigger.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
            trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        const list = [...document.querySelectorAll('[data-slot="select-content"]')].at(-1);
        const item = [...(list?.querySelectorAll('[role="option"]') ?? [])].find(
            (el) => el.textContent?.trim() === option,
        );
        if (!item) throw new Error(`no "${option}" option under "${label}"`);
        await act(async () => {
            item.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
            item.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
    };
    const options = async (label: string, section?: string) => {
        const trigger = row(label, section).querySelector('[data-slot="select-trigger"]');
        await act(async () => {
            trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
            trigger?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        const list = [...document.querySelectorAll('[data-slot="select-content"]')].at(-1);
        const texts = [...(list?.querySelectorAll('[role="option"]') ?? [])].map(
            (el) => `${el.textContent?.trim()}${el.hasAttribute('data-disabled') ? ' (disabled)' : ''}`,
        );
        await act(async () => {
            document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        });
        return texts;
    };
    // The Font row is the canvas text box's picker, a dropdown menu of the Eigen fonts.
    const fonts = async () => {
        await act(async () => {
            row('Font')
                .querySelector('button[aria-haspopup="menu"]')
                ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        });
        return [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')];
    };
    // The Automatic row of a color row's popover, absent while the color is automatic.
    const automatic = async (label: string) => {
        const trigger = row(label).querySelector('button');
        await act(async () => trigger?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
        const popover = [...document.querySelectorAll('[data-slot="popover-content"]')].at(-1);
        const found = [...(popover?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
            (button) => button.textContent === 'Automatic',
        );
        if (!found) {
            await act(async () => {
                document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            });
        }
        return found;
    };
    const button = (label: string) =>
        [...container.querySelectorAll<HTMLButtonElement>('button')].find((el) => el.textContent?.trim() === label);
    // A box by the label beside it, for a box whose label reads alone.
    const box = (label: string) => {
        const found = [...container.querySelectorAll('label')]
            .find((el) => el.textContent?.trim() === label)
            ?.querySelector<HTMLButtonElement>('button[role="checkbox"]');
        if (!found) throw new Error(`no "${label}" box; saw ${boxLabels().join(', ')}`);
        return found;
    };
    const click = async (name: string) => {
        const box = container.querySelector(`button[role="checkbox"][aria-label="${name}"]`);
        if (!box) throw new Error(`no "${name}" checkbox`);
        await act(async () => box.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    };
    const last = () => {
        const change = changes.at(-1);
        if (!change) throw new Error('the editor wrote nothing');
        return change;
    };
    return {
        changes,
        show,
        last,
        sectionTitles,
        rowLabels,
        rowsIn,
        boxLabels,
        input,
        type: typeIn,
        press,
        blur,
        row,
        choose,
        options,
        fonts,
        automatic,
        button,
        box,
        click,
    };
}

// A row of the Type menu: a type upright, or Bar, a column chart on its side.
type Row = ChartType | 'bar';

// The spec as the editor reads it back after a Type switch.
const ofType = (spec: ChartSpec, row: Row): ChartSpec => {
    const { type, orientation } = sampleChartSpec(row).chart;
    return { ...spec, chart: { ...spec.chart, type, orientation } };
};

function withAxis(spec: ChartSpec, id: 'x' | 'y', patch: Partial<ChartAxis>): ChartSpec {
    return { ...spec, axes: { ...spec.axes, [id]: { ...spec.axes[id], ...patch } } };
}

// The sample with its category axis's direction stored, Excel's maxMin as true.
function directed(row: Row, reversed: boolean | null): ChartSpec {
    const spec = sampleChartSpec(row);
    return withAxis(spec, 'x', { scale: { ...spec.axes.x.scale, reversed } });
}

// The sample with its own type's stacking and its value axis's bounds.
function bounded(row: Row, scale: Partial<ChartAxis['scale']>, stacking: ChartStacking = 'none'): ChartSpec {
    const spec = sampleChartSpec(row);
    const { y } = spec.axes;
    return {
        ...withAxis(spec, 'y', { scale: { ...y.scale, ...scale } }),
        plots: { ...spec.plots, column: { stacking } },
    };
}

describe('ChartEditor', () => {
    test("offers Google's types in its Insert order, the area after the line, and writes the one chosen", async () => {
        const editor = await mount(sampleChartSpec('column'));
        expect(await editor.options('Type')).toEqual(['Bar', 'Column', 'Line', 'Area', 'Combo', 'Pie']);
        expect(editor.row('Type').querySelector('svg.lucide-chart-column')).not.toBeNull();
        await editor.choose('Type', 'Area');
        expect(editor.last().chart.type).toBe('area');
        expect(editor.row('Type').querySelector('svg.lucide-chart-area')).not.toBeNull();
        await editor.choose('Type', 'Combo');
        expect(editor.row('Type').textContent).toBe('Combo');
        expect(Object.values(editor.last().series).map(({ type }) => type)).toEqual([null, null, 'line']);
    });

    test('a switch to pie leaves its slices on the palette', async () => {
        const editor = await mount(sampleChartSpec('column'));
        await editor.choose('Type', 'Pie');
        expect(editor.changes).toEqual([ofType(sampleChartSpec('column'), 'pie')]);
    });

    // The stored direction is Excel's, so a switch rewrites it to keep the order the user sees.
    test('a switch between bar and column keeps the category order the user sees', async () => {
        const reversed = await mount(directed('column', true));
        await reversed.choose('Type', 'Bar');
        expect(reversed.changes).toEqual([ofType(directed('column', false), 'bar')]);
        expect(chartReversed(reversed.last())).toBe(true);
        expect(reversed.box('Reverse axis order').getAttribute('aria-checked')).toBe('true');
        await reversed.choose('Type', 'Column');
        expect(reversed.last()).toEqual(directed('column', true));
        expect(reversed.box('Reverse axis order').getAttribute('aria-checked')).toBe('true');
        // A chart saved before null meant the chart's own way stores false on a column chart.
        for (const stored of [false, null]) {
            const column = await mount(directed('column', stored));
            await column.choose('Type', 'Bar');
            expect(column.changes).toEqual([ofType(directed('column', null), 'bar')]);
            expect(column.box('Reverse axis order').getAttribute('aria-checked')).toBe('false');
        }
    });

    test('Bar and Column turn one column chart, its stacking with it; a switch to area carries it, to line does not', async () => {
        const columnPercent = bounded('column', {}, 'percent');
        const column = await mount(columnPercent);
        await column.choose('Type', 'Bar');
        expect(column.changes).toEqual([ofType(columnPercent, 'bar')]);
        expect(column.row('Stacking').textContent).toBe('100%');
        const barStacked = bounded('bar', {}, 'stacked');
        const bar = await mount(barStacked);
        await bar.choose('Type', 'Column');
        expect(bar.changes).toEqual([ofType(barStacked, 'column')]);
        expect(bar.row('Type').textContent).toBe('Column');
        const line = await mount(columnPercent);
        await line.choose('Type', 'Line');
        expect(line.changes).toEqual([ofType(columnPercent, 'line')]);
        const area = await mount(columnPercent);
        await area.choose('Type', 'Area');
        expect(area.changes).toEqual([
            {
                ...ofType(columnPercent, 'area'),
                plots: { ...columnPercent.plots, area: { stacking: 'percent', fillOpacity: 30 } },
            },
        ]);
    });

    test('stacking shows for column, bar and area, writes the grouping, and is gone for line and pie', async () => {
        const column = await mount(sampleChartSpec('column'));
        expect(column.rowLabels()).toContain('Stacking');
        expect(await column.options('Stacking')).toEqual(['None', 'Standard', '100%']);
        await column.choose('Stacking', '100%');
        expect(column.last().plots.column.stacking).toBe('percent');
        await column.choose('Stacking', 'Standard');
        expect(column.last().plots.column.stacking).toBe('stacked');
        await column.choose('Stacking', 'None');
        expect(column.last().plots.column.stacking).toBe('none');

        expect((await mount(sampleChartSpec('bar'))).rowLabels()).toContain('Stacking');
        const area = await mount(sampleChartSpec('area'));
        await area.choose('Stacking', 'Standard');
        expect(area.last().plots.area).toEqual({ stacking: 'stacked', fillOpacity: 30 });
        expect((await mount(sampleChartSpec('line'))).rowLabels()).not.toContain('Stacking');
        expect((await mount(sampleChartSpec('pie'))).rowLabels()).not.toContain('Stacking');
    });

    test("the Font row shows the spec's font, offers the Eigen fonts and writes the one picked, once", async () => {
        const editor = await mount(sampleChartSpec('line', 'Excalifont'));
        expect(editor.row('Font').textContent).toBe('Excalifont');
        const items = await editor.fonts();
        expect(items.map((item) => item.textContent)).toEqual([...EIGEN_FONT_NAMES]);
        const mono = items.find((item) => item.textContent === 'JetBrains Mono');
        await act(async () => mono?.click());
        expect(editor.changes).toEqual([sampleChartSpec('line', 'JetBrains Mono')]);
    });

    test('the chart title writes the title', async () => {
        const editor = await mount(sampleChartSpec('column'));
        await editor.type('Chart title', 'Revenue');
        expect(editor.last().title.text).toBe('Revenue');
    });

    test('a column chart titles its category axis horizontally and its value axis vertically', async () => {
        const editor = await mount(sampleChartSpec('column'));
        expect(editor.sectionTitles()).toEqual(['Chart', 'Horizontal axis', 'Vertical axis', 'Series']);
        await editor.type('Horizontal axis title', 'Team');
        expect(editor.last().axes.x.title.text).toBe('Team');
        await editor.type('Vertical axis title', 'Points');
        expect(editor.last().axes.y.title.text).toBe('Points');
    });

    test('a bar chart turns the axes: its horizontal axis is the value axis', async () => {
        const editor = await mount(sampleChartSpec('bar'));
        await editor.type('Horizontal axis title', 'Points');
        expect(editor.last().axes.y.title.text).toBe('Points');
        expect(editor.last().axes.x.title.text).toBe('Wavelength (nm)');
        await editor.type('Vertical axis title', 'Team');
        expect(editor.last().axes.x.title.text).toBe('Team');
    });

    test('min and max sit with the value axis, and an emptied one is auto again', async () => {
        const column = await mount(sampleChartSpec('column'));
        // Vertical for a column chart, so the vertical section holds them.
        expect(column.rowLabels()).toEqual(expect.arrayContaining(['Min', 'Max']));
        expect(column.boxLabels()).toContain('Gridlines');
        await column.type('Auto', '10');
        expect(column.last().axes.y.scale.min).toBe(10);
        await column.type('Auto', '');
        expect(column.last().axes.y.scale.min).toBeNull();
    });

    // A 100% stack stores its min and max as fractions, Excel's c:min and c:max, and the editor shows percents.
    test('under a 100% stack, min and max read and write as percents', async () => {
        const editor = await mount(bounded('column', { max: 0.07 }, 'percent'));
        const [min, max] = [...document.querySelectorAll<HTMLInputElement>('input[placeholder="Auto"]')];
        expect(max.value).toBe('7');
        await act(async () => max.focus());
        await type(max, '100');
        expect(editor.last().axes.y.scale.max).toBe(1);
        await act(async () => min.focus());
        await type(min, '-20');
        expect(editor.last().axes.y.scale).toMatchObject({ min: -0.2, max: 1 });
        // 33.3 / 100 is 0.33299999999999996 in floating point.
        await type(max, '33.3');
        expect(editor.last().axes.y.scale.max).toBe(0.333);
    });

    // A raw max of 100 would be 10,000% under a 100% stack, and a share of 1 a raw 1 out of it.
    test('a switch to or from a 100% stack sets min and max back to auto, in the same change', async () => {
        const raw = await mount(bounded('column', { min: 0, max: 100 }));
        await raw.choose('Stacking', 'Standard');
        expect(raw.last().axes.y.scale).toMatchObject({ min: 0, max: 100 });
        await raw.choose('Stacking', '100%');
        expect(raw.changes).toHaveLength(2);
        expect(raw.last()).toMatchObject({
            plots: { column: { stacking: 'percent' } },
            axes: { y: { scale: { min: null, max: null } } },
        });

        const percent = await mount(bounded('column', { min: 0, max: 1 }, 'percent'));
        await percent.choose('Stacking', 'None');
        expect(percent.changes).toHaveLength(1);
        expect(percent.last()).toMatchObject({
            plots: { column: { stacking: 'none' } },
            axes: { y: { scale: { min: null, max: null } } },
        });
    });

    test('a Type switch into or out of a 100% stack sets min and max back to auto, in the same change', async () => {
        const percent = await mount(bounded('column', { min: 0, max: 1 }, 'percent'));
        await percent.choose('Type', 'Line');
        expect(percent.changes).toEqual([ofType(bounded('column', {}, 'percent'), 'line')]);
        // The column's 100% stacking stays stored under a line, so a switch back is into a 100% stack.
        const line = await mount(ofType(bounded('column', { max: 50 }, 'percent'), 'line'));
        await line.choose('Type', 'Column');
        expect(line.changes).toEqual([bounded('column', {}, 'percent')]);
        const kept = await mount(bounded('column', { min: 0, max: 1 }, 'percent'));
        await kept.choose('Type', 'Bar');
        expect(kept.last().axes.y.scale).toMatchObject({ min: 0, max: 1 });
    });

    test('a max at or below the min is not written', async () => {
        const editor = await mount(bounded('line', { min: 50 }));
        const max = [...document.querySelectorAll<HTMLInputElement>('input[placeholder="Auto"]')].at(-1);
        if (!max) throw new Error('no Max field');
        await act(async () => max.focus());
        await type(max, '40');
        expect(editor.changes).toEqual([]);
        await type(max, '400');
        expect(editor.last().axes.y.scale).toMatchObject({ min: 50, max: 400 });
    });

    test("legend positions follow Google, None hides it and Auto, last, goes back to the type's own", async () => {
        const editor = await mount(sampleChartSpec('column'));
        expect(await editor.options('Legend')).toEqual(['Top', 'Bottom', 'Left', 'Right', 'None', 'Auto']);
        await editor.choose('Legend', 'None');
        expect(editor.last().legend.position).toBe('none');
        expect(editor.row('Legend').textContent).toBe('None');
        await editor.choose('Legend', 'Auto');
        expect(editor.last().legend.position).toBeNull();
    });

    test('the legend reads Auto until one is picked, through a Type switch too', async () => {
        const pie = await mount(sampleChartSpec('pie'));
        expect(pie.row('Legend').textContent).toBe('Auto');
        await pie.choose('Type', 'Column');
        expect(pie.last().legend.position).toBeNull();
        expect(pie.row('Legend').textContent).toBe('Auto');
    });

    test('the gridlines box turns the value gridlines off, and back on is automatic again', async () => {
        const editor = await mount(sampleChartSpec('column'));
        await editor.click('Vertical axis: Gridlines');
        expect(editor.last().axes.y.gridlines.visible).toBe(false);
        await editor.click('Vertical axis: Gridlines');
        expect(editor.last().axes.y.gridlines.visible).toBeNull();
    });

    test('each axis section shows or hides its axis, one write a click', async () => {
        const column = await mount(sampleChartSpec('column'));
        await column.click('Horizontal axis: Show axis');
        expect(column.changes).toEqual([withAxis(sampleChartSpec('column'), 'x', { visible: false })]);
        await column.click('Vertical axis: Show axis');
        expect(column.last().axes.y.visible).toBe(false);
        expect(column.changes).toHaveLength(2);

        // A bar chart lies on its side, so its vertical section holds the category axis.
        const bar = await mount(sampleChartSpec('bar'));
        await bar.click('Vertical axis: Show axis');
        expect(bar.last().axes.x.visible).toBe(false);
        await bar.click('Horizontal axis: Show axis');
        expect(bar.last().axes.y.visible).toBe(false);
    });

    test("the category axis's section reverses its order, one write a click", async () => {
        const column = await mount(sampleChartSpec('column'));
        // Google's words, each beside its box, the category axis's section first.
        expect(column.boxLabels()).toEqual([
            'Show axis',
            'Reverse axis order',
            'Show axis',
            'Gridlines',
            'Data labels',
        ]);
        await column.click('Horizontal axis: Reverse axis order');
        expect(column.changes).toEqual([directed('column', true)]);
        await column.click('Horizontal axis: Reverse axis order');
        expect(column.last()).toEqual(sampleChartSpec('column'));
        // A bar chart runs down its side, so reversing it is Excel's minMax, up from the bottom.
        const bar = await mount(sampleChartSpec('bar'));
        await bar.click('Vertical axis: Reverse axis order');
        expect(bar.changes).toEqual([directed('bar', false)]);
        await bar.click('Vertical axis: Reverse axis order');
        expect(bar.last()).toEqual(sampleChartSpec('bar'));
        expect(bar.boxLabels().filter((label) => label === 'Reverse axis order')).toHaveLength(1);
    });

    test('a pie has no axes; it colors its slices by category instead of its series', async () => {
        const editor = await mount(sampleChartSpec('pie'));
        expect(editor.sectionTitles()).toEqual(['Chart', 'Slices']);
        expect(editor.rowLabels()).toEqual(
            expect.arrayContaining(['300–400', '400–500', '500–600', '600–700', '700–800', '800–900', '900–1000']),
        );
        expect(editor.rowLabels()).not.toContain('Sun');
    });

    test("inline data offers Edit data, whose Apply is one write; a host's own Edit data opens nothing here", async () => {
        const editor = await mount(sampleChartSpec('column'));
        const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
        const press = (target: HTMLElement | null | undefined) =>
            act(async () => target?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
        await press(editor.button('Edit data'));
        const save = [...(dialog()?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
            (el) => el.textContent?.trim() === 'Apply',
        );
        await press(save);
        expect(editor.changes).toHaveLength(1);
        expect(dialog()).toBeNull();

        let asked = 0;
        const docs = await mount(sampleChartSpec('column'), undefined, {
            onEditData: () => {
                asked += 1;
            },
        });
        await press(docs.button('Edit data'));
        expect(asked).toBe(1);
        expect(dialog()).toBeNull();
    });

    test('range data has no Edit data, as its grid is the sheet', async () => {
        const ref = { sheetId: 's1', row: [1, 3] as [number, number], column: [1, 1] as [number, number] };
        const series = { id: 's-1', name: 'Points', values: ref };
        const range: ChartSpec = {
            ...sampleChartSpec('column'),
            data: { source: 'range', categories: null, series: [series] },
        };
        expect((await mount(range)).button('Edit data')).toBeUndefined();
    });

    test("a range chart's slices take the categories its sheet resolved", async () => {
        const ref = { sheetId: 's1', row: [1, 3] as [number, number], column: [1, 1] as [number, number] };
        const series = { id: 's-1', name: 'Points', values: ref };
        const range: ChartSpec = {
            ...sampleChartSpec('column'),
            data: { source: 'range', categories: null, series: [series] },
        };
        const editor = await mount(range, undefined, { categories: ['Ajax', 'PSV', ''] });
        await editor.choose('Type', 'Pie');
        expect(editor.rowLabels()).toEqual(expect.arrayContaining(['Ajax', 'PSV', 'Slice 3']));
    });

    test('a range pie whose values were all deleted has no slice rows', async () => {
        const series = { id: 's-1', name: 'Points', values: null };
        const range: ChartSpec = {
            ...sampleChartSpec('pie'),
            data: { source: 'range', categories: null, series: [series] },
        };
        const editor = await mount(range, undefined, { categories: ['Ajax', 'PSV'] });
        expect(editor.sectionTitles()).toEqual(['Chart', 'Slices']);
        expect(editor.rowLabels()).not.toContain('Ajax');
    });

    test('a series color row is named for its series and writes that series alone', async () => {
        const editor = await mount(sampleChartSpec('column'));
        expect(editor.rowLabels()).toEqual(expect.arrayContaining(['Sun', 'Bulb (incandescent)', 'Hot star']));
        const trigger = editor.row('Bulb (incandescent)').querySelector('button');
        await act(async () => trigger?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
        const swatch = document.querySelector<HTMLButtonElement>('[data-slot="popover-content"] button[title^="#"]');
        if (!swatch) throw new Error('the color popover has no swatch');
        await act(async () => swatch.dispatchEvent(new MouseEvent('click', { bubbles: true })));
        const { series } = editor.last();
        expect(series['s-1'].color).toBeNull();
        expect(series['s-2'].color).toBe(swatch.title);
    });

    test('an automatic color shows its palette color and says Automatic; a picked one resets to it in one write', async () => {
        const picked = sampleChartSpec('column');
        const spec: ChartSpec = {
            ...picked,
            series: { ...picked.series, 's-2': { ...DEFAULT_CHART_SERIES_STYLE, color: '#123456' } },
        };
        const editor = await mount(spec);
        expect(editor.row('Sun').textContent).toBe('Automatic');
        expect(editor.row('Sun').querySelector<HTMLElement>('div')?.style.backgroundColor).toBeTruthy();
        expect(editor.row('Bulb (incandescent)').textContent).toBe('#123456');
        const reset = await editor.automatic('Bulb (incandescent)');
        if (!reset) throw new Error('a picked color offers no Automatic');
        await act(async () => reset.dispatchEvent(new MouseEvent('click', { bubbles: true })));
        expect(editor.changes).toEqual([picked]);
        expect(editor.row('Bulb (incandescent)').textContent).toBe('Automatic');
        expect(await editor.automatic('Sun')).toBeUndefined();
    });

    // Marked as the current color, the palette swatch an automatic color draws in would pin it unseen.
    test("an automatic color's popover marks no swatch as the current one", async () => {
        const editor = await mount(sampleChartSpec('column'));
        const trigger = editor.row('Sun').querySelector('button');
        await act(async () => trigger?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
        const popover = [...document.querySelectorAll('[data-slot="popover-content"]')].at(-1);
        const swatches = [...(popover?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
        expect(swatches.some((swatch) => swatch.style.backgroundColor !== '')).toBe(true);
        const marked = swatches.filter((swatch) => swatch.style.backgroundColor && swatch.querySelector('svg'));
        expect(marked.map((swatch) => swatch.title)).toEqual([]);
    });

    test('a picked slice color resets to the palette in one write', async () => {
        const editor = await mount({ ...sampleChartSpec('pie'), points: { 's-1': { 1: { color: '#123456' } } } });
        expect(editor.row('400–500').textContent).toBe('#123456');
        expect(editor.row('500–600').textContent).toBe('Automatic');
        const reset = await editor.automatic('400–500');
        await act(async () => reset?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
        expect(editor.changes.map((spec) => spec.points)).toEqual([{ 's-1': { 1: { color: null } } }]);
    });

    test("a range chart's series rows take the names its sheet resolved, and a deleted series has none", async () => {
        const ref = (column: number) => ({
            sheetId: 's1',
            row: [1, 4] as [number, number],
            column: [column, column] as [number, number],
        });
        const name = (column: number) => ({ ...ref(column), row: [0, 0] as [number, number] });
        const style = (i: number) => ({ ...DEFAULT_CHART_SERIES_STYLE, color: chartColor(i) });
        const range: ChartSpec = {
            ...sampleChartSpec('column'),
            series: { 's-1': style(0), 's-2': style(1), 's-3': style(2) },
            data: {
                source: 'range',
                categories: null,
                series: [
                    { id: 's-1', name: name(1), values: ref(1) },
                    { id: 's-2', name: '', values: null },
                    { id: 's-3', name: name(2), values: ref(2) },
                ],
            },
        };
        const editor = await mount(range, undefined, { seriesNames: ['North', '', 'East'] });
        const series = editor.rowLabels().slice(-2);
        expect(series).toEqual(['North', 'East']);
        const trigger = editor.row('East').querySelector('button');
        await act(async () => trigger?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
        const swatch = document.querySelector<HTMLButtonElement>('[data-slot="popover-content"] button[title^="#"]');
        if (!swatch) throw new Error('the color popover has no swatch');
        await act(async () => swatch.dispatchEvent(new MouseEvent('click', { bubbles: true })));
        const colors = ['s-1', 's-2', 's-3'].map((id) => editor.last().series[id].color);
        expect(colors).toEqual([chartColor(0), chartColor(1), swatch.title]);
    });

    test('the Data labels box is checked when every series shows labels, a minus when some do, and a click sets them all', async () => {
        const labelled = (spec: ChartSpec, ids: string[], visible = true): ChartSpec => ({
            ...spec,
            series: Object.fromEntries(
                Object.entries(spec.series).map(([id, style]) => [
                    id,
                    ids.includes(id) ? { ...style, labels: { visible } } : style,
                ]),
            ),
        });
        const all = ['s-1', 's-2', 's-3'];
        const none = await mount(sampleChartSpec('column'));
        expect(none.box('Data labels').dataset.state).toBe('unchecked');
        await act(async () => none.box('Data labels').dispatchEvent(new MouseEvent('click', { bubbles: true })));
        expect(none.changes).toEqual([labelled(sampleChartSpec('column'), all)]);
        expect(none.box('Data labels').dataset.state).toBe('checked');
        await act(async () => none.box('Data labels').dispatchEvent(new MouseEvent('click', { bubbles: true })));
        expect(none.last()).toEqual(labelled(sampleChartSpec('column'), all, false));

        const some = await mount(labelled(sampleChartSpec('line'), ['s-2']));
        expect(some.box('Data labels').dataset.state).toBe('indeterminate');
        expect(some.box('Data labels').querySelector('svg.lucide-minus')).not.toBeNull();
        await act(async () => some.box('Data labels').dispatchEvent(new MouseEvent('click', { bubbles: true })));
        expect(some.changes).toEqual([labelled(sampleChartSpec('line'), all)]);
    });

    test('the Data labels box skips a range series with no values, which draws nothing, and shows only with values', async () => {
        const ref = (column: number) => ({
            sheetId: 's1',
            row: [1, 4] as [number, number],
            column: [column, column] as [number, number],
        });
        const range: ChartSpec = {
            ...sampleChartSpec('column'),
            data: {
                source: 'range',
                categories: null,
                series: [
                    { id: 's-1', name: 'North', values: ref(1) },
                    { id: 's-2', name: 'Gone', values: null },
                    { id: 's-3', name: 'East', values: ref(2) },
                ],
            },
        };
        const labels = (visible: boolean[]): ChartSpec => ({
            ...range,
            series: Object.fromEntries(
                ['s-1', 's-2', 's-3'].map((id, i) => [
                    id,
                    { ...DEFAULT_CHART_SERIES_STYLE, labels: { visible: visible[i] } },
                ]),
            ),
        });
        const shown = (spec: ChartSpec) => ['s-1', 's-2', 's-3'].map((id) => spec.series[id].labels.visible);
        expect((await mount(labels([false, true, false]))).box('Data labels').dataset.state).toBe('unchecked');
        const editor = await mount(labels([true, true, true]));
        expect(editor.box('Data labels').dataset.state).toBe('checked');
        await act(async () => editor.box('Data labels').dispatchEvent(new MouseEvent('click', { bubbles: true })));
        expect(editor.changes.map(shown)).toEqual([[false, true, false]]);
        const gone: ChartSpec = {
            ...range,
            data: { source: 'range', categories: null, series: [{ id: 's-2', name: 'Gone', values: null }] },
        };
        expect((await mount(gone)).boxLabels()).not.toContain('Data labels');
    });

    test('a title typed letter by letter is one gesture, released when the field is left', async () => {
        let opened = 0;
        let released = 0;
        const editor = await mount(sampleChartSpec('column'), () => {
            opened += 1;
            return () => {
                released += 1;
            };
        });
        for (const typed of ['P', 'Po', 'Poi']) await editor.type('Chart title', typed);
        expect(editor.changes.map((spec) => spec.title.text)).toEqual(['P', 'Po', 'Poi']);
        expect([opened, released]).toEqual([1, 0]);
        await editor.blur('Chart title');
        expect([opened, released]).toEqual([1, 1]);
    });

    test("⌘Z in a typed title ends its gesture and runs the host's undo instead of the field's own", async () => {
        let released = 0;
        const undone: string[] = [];
        const editor = await mount(
            sampleChartSpec('column'),
            () => () => {
                released += 1;
            },
            {},
            { undo: () => undone.push('undo'), redo: () => undone.push('redo') },
        );
        for (const typed of ['P', 'Po', 'Poi']) await editor.type('Chart title', typed);
        expect((await editor.press('Chart title', { key: 'z', ...MOD })).defaultPrevented).toBe(true);
        expect((await editor.press('Chart title', { key: 'y', ...MOD })).defaultPrevented).toBe(true);
        expect(undone).toEqual(['undo', 'redo']);
        expect(released).toBe(1);
    });

    test("without a host history, the canvas's case, ⌘Z ends the gesture and is left to the page's undo hotkey", async () => {
        let released = 0;
        const editor = await mount(sampleChartSpec('column'), () => () => {
            released += 1;
        });
        for (const typed of ['P', 'Po', 'Poi']) await editor.type('Chart title', typed);
        expect((await editor.press('Chart title', { key: 'z', ...MOD })).defaultPrevented).toBe(false);
        expect(released).toBe(1);
        // A key that is no undo leaves the gesture alone.
        await editor.type('Chart title', 'Poin');
        await editor.press('Chart title', { key: 'a', ...MOD });
        expect(released).toBe(1);
    });

    test('the look rows lead the Series section under its select, and the Slices section, and write their fields', async () => {
        const writes: Partial<ChartLook>[] = [];
        const onLookChange = (patch: Partial<ChartLook>) => writes.push(patch);
        const column = await mount(sampleChartSpec('column'), undefined, { onLookChange });
        expect(column.rowsIn('Series').slice(0, 4)).toEqual(['Series', 'Axis', 'Fill', 'Width']);
        await column.choose('Fill', 'Hachure');
        const width = column.row('Width').querySelector('input');
        if (!width) throw new Error('no Width field');
        await act(async () => width.focus());
        await type(width, '3');

        const pie = await mount(sampleChartSpec('pie'), undefined, { onLookChange });
        expect(pie.rowsIn('Slices').slice(0, 3)).toEqual(['Fill', 'Width', '300–400']);
        await pie.choose('Fill', 'None');
        expect(writes).toEqual([{ seriesFillStyle: 'hachure' }, { seriesStrokeWidth: 3 }, { seriesFillStyle: 'none' }]);
    });
});

// The sample's hot star, its last series: a line in the combo, a column in the column chart.
const HOT_STAR = 'Hot star';

// The spec with the series' styles patched, by id.
function styled(spec: ChartSpec, patches: Record<string, Partial<ChartSeriesStyle>>): ChartSpec {
    const series = Object.entries(spec.series).map(([id, style]) => [id, { ...style, ...patches[id] }]);
    return { ...spec, series: Object.fromEntries(series) };
}

// The first `count` series of the sample.
function only(spec: ChartSpec, count: number): ChartSpec {
    if (spec.data.source !== 'inline') throw new Error('the sample is inline');
    const series = spec.data.series.slice(0, count);
    return {
        ...spec,
        data: { ...spec.data, series },
        series: Object.fromEntries(series.map(({ id }) => [id, spec.series[id]])),
    };
}

describe('a combo in the chart editor', () => {
    test('Combo is disabled under two drawn series', async () => {
        const editor = await mount(only(sampleChartSpec('column'), 1));
        expect(await editor.options('Type')).toEqual(['Bar', 'Column', 'Line', 'Area', 'Combo (disabled)', 'Pie']);
        expect(await (await mount(only(sampleChartSpec('column'), 2))).options('Type')).toContain('Combo');
    });

    test('Stacking shows while a column or an area draws, reads mixed when they differ, and a pick writes both', async () => {
        const combo = sampleChartSpec('combo');
        expect((await mount(combo)).row('Stacking').textContent).toBe('None');
        const mixed = styled(
            { ...combo, plots: { ...combo.plots, column: { stacking: 'stacked' } } },
            { 's-3': { type: 'area' } },
        );
        const editor = await mount(mixed);
        expect(editor.row('Stacking').textContent).toBe('—');
        await editor.choose('Stacking', '100%');
        expect(editor.changes).toHaveLength(1);
        expect([editor.last().plots.column.stacking, editor.last().plots.area.stacking]).toEqual([
            'percent',
            'percent',
        ]);
        expect(editor.row('Stacking').textContent).toBe('100%');
        // Stored a column chart, but its series all draw lines.
        const line = { type: 'line' as const };
        const lines = styled(sampleChartSpec('column'), { 's-1': line, 's-2': line, 's-3': line });
        expect((await mount(lines)).rowLabels()).not.toContain('Stacking');
    });

    test('the Series select lists All series and every series, and a picked one shows its own rows', async () => {
        const editor = await mount(sampleChartSpec('combo'));
        expect(await editor.options('Series')).toEqual(['All series', 'Sun', 'Bulb (incandescent)', HOT_STAR]);
        expect(editor.row('Series').textContent).toBe('All series');
        expect(editor.rowsIn('Series')).toEqual([
            'Series',
            'Axis',
            'Fill',
            'Width',
            'Sun',
            'Bulb (incandescent)',
            HOT_STAR,
        ]);
        await editor.choose('Series', HOT_STAR);
        expect(editor.rowsIn('Series')).toEqual(['Series', 'Type', 'Axis', 'Width', 'Color']);
        expect(editor.row('Type', 'Series').textContent).toBe('Line');
        expect(editor.row('Axis').textContent).toBe('Left axis');
        expect(editor.boxLabels()).toContain('Data labels');
        // A column draws no line, so it has no width of its own.
        await editor.choose('Series', 'Sun');
        expect(editor.rowsIn('Series')).toEqual(['Series', 'Type', 'Axis', 'Color']);
        expect(editor.changes).toEqual([]);
        await editor.choose('Series', 'All series');
        expect(editor.rowsIn('Series')).toContain('Fill');
    });

    test('one series and a pie have no Series select; a bar chart has one, without Type or Axis', async () => {
        const one = await mount(only(sampleChartSpec('column'), 1));
        expect(one.rowsIn('Series')).toEqual(['Type', 'Axis', 'Fill', 'Width', 'Sun']);
        const lone = await mount(only(sampleChartSpec('bar'), 1));
        expect(lone.rowsIn('Series')).toEqual(['Fill', 'Width', 'Sun']);
        const pie = await mount({
            ...sampleChartSpec('column'),
            chart: { ...sampleChartSpec('column').chart, type: 'pie' },
        });
        expect(pie.rowLabels()).not.toContain('Series');
        const bar = await mount(sampleChartSpec('bar'));
        expect(bar.rowsIn('Series').slice(0, 3)).toEqual(['Series', 'Fill', 'Width']);
        await bar.choose('Series', 'Sun');
        expect(bar.rowsIn('Series')).toEqual(['Series', 'Color']);
    });

    test("a picked series' Type is one write, and the chart's Type follows what draws", async () => {
        const editor = await mount(sampleChartSpec('column'));
        await editor.choose('Series', HOT_STAR);
        expect(await editor.options('Type', 'Series')).toEqual(['Column', 'Line', 'Area']);
        await editor.choose('Type', 'Line', 'Series');
        expect(editor.changes).toEqual([styled(sampleChartSpec('column'), { 's-3': { type: 'line' } })]);
        expect(editor.row('Type', 'Chart').textContent).toBe('Combo');
        expect(editor.row('Series').textContent).toBe(HOT_STAR);
        await editor.choose('Type', 'Column', 'Series');
        expect(editor.last()).toEqual(sampleChartSpec('column'));
        expect(editor.row('Type', 'Chart').textContent).toBe('Column');
    });

    test('a series moved to the right axis is one write and brings the Right vertical axis section', async () => {
        const editor = await mount(sampleChartSpec('combo'));
        expect(editor.sectionTitles()).toEqual(['Chart', 'Horizontal axis', 'Vertical axis', 'Series']);
        await editor.choose('Series', HOT_STAR);
        expect(await editor.options('Axis')).toEqual(['Left axis', 'Right axis']);
        await editor.choose('Axis', 'Right axis');
        expect(editor.changes).toEqual([styled(sampleChartSpec('combo'), { 's-3': { yAxis: 'y2' } })]);
        expect(editor.sectionTitles()).toEqual([
            'Chart',
            'Horizontal axis',
            'Vertical axis',
            'Right vertical axis',
            'Series',
        ]);
        expect(editor.rowsIn('Right vertical axis')).toEqual(editor.rowsIn('Vertical axis'));
    });

    test('the right axis section edits the second axis alone, its gridlines off until asked for', async () => {
        const editor = await mount(styled(sampleChartSpec('combo'), { 's-3': { yAxis: 'y2' } }));
        const before = editor.row('Min', 'Vertical axis').querySelector('input')?.value;
        await editor.type('Right vertical axis title', 'Degrees');
        const max = editor.row('Max', 'Right vertical axis').querySelector('input');
        if (!max) throw new Error('no Max field');
        await act(async () => max.focus());
        await type(max, '40');
        await editor.click('Right vertical axis: Gridlines');
        const { y, y2 } = editor.last().axes;
        expect(y).toEqual(sampleChartSpec('combo').axes.y);
        expect(y2).toMatchObject({
            title: { text: 'Degrees' },
            scale: { min: null, max: 40 },
            gridlines: { visible: true },
        });
        expect(editor.row('Min', 'Vertical axis').querySelector('input')?.value).toBe(before);
        await editor.click('Right vertical axis: Gridlines');
        expect(editor.last().axes.y2.gridlines.visible).toBeNull();
        await editor.click('Right vertical axis: Show axis');
        expect([editor.last().axes.y.visible, editor.last().axes.y2.visible]).toEqual([true, false]);
    });

    test('only the axis of a 100% stack reads its bounds as percents', async () => {
        const combo = styled(sampleChartSpec('combo'), { 's-3': { yAxis: 'y2' } });
        const { y, y2 } = combo.axes;
        const editor = await mount({
            ...combo,
            plots: { ...combo.plots, column: { stacking: 'percent' } },
            axes: {
                ...combo.axes,
                y: { ...y, scale: { ...y.scale, max: 0.5 } },
                y2: { ...y2, scale: { ...y2.scale, max: 0.5 } },
            },
        });
        expect(editor.row('Max', 'Vertical axis').querySelector('input')?.value).toBe('50');
        expect(editor.row('Max', 'Right vertical axis').querySelector('input')?.value).toBe('0.5');
    });

    test('with every series on the right axis the Vertical axis section is gone', async () => {
        const right = { yAxis: 'y2' as const };
        const editor = await mount(styled(sampleChartSpec('column'), { 's-1': right, 's-2': right, 's-3': right }));
        expect(editor.sectionTitles()).toEqual(['Chart', 'Horizontal axis', 'Right vertical axis', 'Series']);
        expect(editor.box('Gridlines').dataset.state).toBe('checked');
    });

    test.each(['line', 'area'] as const)(
        "a picked %s's Width is its own, and the chart's width again when it is typed back",
        async (seriesType) => {
            const spec = styled(sampleChartSpec('combo'), { 's-3': { type: seriesType } });
            const editor = await mount(spec, undefined, { look: { ...FLAT_CHART_LOOK, seriesStrokeWidth: 2 } });
            await editor.choose('Series', HOT_STAR);
            const width = editor.row('Width').querySelector('input');
            if (!width) throw new Error('no Width field');
            expect(width.value).toBe('2');
            await act(async () => width.focus());
            await type(width, '6');
            expect(editor.changes).toEqual([styled(spec, { 's-3': { line: { smooth: false, widthPx: 6 } } })]);
            await type(width, '2');
            expect(editor.last()).toEqual(spec);
        },
    );

    test('Data labels and Color write the picked series alone', async () => {
        const editor = await mount(sampleChartSpec('combo'));
        await editor.choose('Series', HOT_STAR);
        await act(async () => editor.box('Data labels').dispatchEvent(new MouseEvent('click', { bubbles: true })));
        expect(editor.changes).toEqual([styled(sampleChartSpec('combo'), { 's-3': { labels: { visible: true } } })]);
        expect(editor.box('Data labels').dataset.state).toBe('checked');
        expect(editor.row('Color').textContent).toBe('Automatic');
        await act(async () =>
            editor
                .row('Color')
                .querySelector('button')
                ?.dispatchEvent(new MouseEvent('click', { bubbles: true })),
        );
        const swatch = document.querySelector<HTMLButtonElement>('[data-slot="popover-content"] button[title^="#"]');
        if (!swatch) throw new Error('the color popover has no swatch');
        await act(async () => swatch.dispatchEvent(new MouseEvent('click', { bubbles: true })));
        expect(Object.values(editor.last().series).map(({ color }) => color)).toEqual([null, null, swatch.title]);
        await editor.choose('Series', 'All series');
        expect(editor.box('Data labels').dataset.state).toBe('indeterminate');
    });

    test('the pick falls back to All series when its series is gone', async () => {
        const editor = await mount(sampleChartSpec('combo'));
        await editor.choose('Series', HOT_STAR);
        await editor.show(only(sampleChartSpec('combo'), 2));
        expect(editor.row('Series').textContent).toBe('All series');
        expect(editor.rowsIn('Series')).toEqual(['Series', 'Axis', 'Fill', 'Width', 'Sun', 'Bulb (incandescent)']);
        // One left: no select, and the rows of all.
        await editor.choose('Series', 'Sun');
        await editor.show(only(sampleChartSpec('combo'), 1));
        expect(editor.rowsIn('Series')).toEqual(['Type', 'Axis', 'Fill', 'Width', 'Sun']);
    });

    test('Axis under All series is mixed when the axes differ, and a pick moves every series in one write', async () => {
        const right = { yAxis: 'y2' } as const;
        const editor = await mount(styled(sampleChartSpec('combo'), { 's-3': right }));
        expect(editor.row('Axis').textContent).toBe('—');
        await editor.choose('Axis', 'Right axis');
        expect(editor.changes).toEqual([
            styled(sampleChartSpec('combo'), { 's-1': right, 's-2': right, 's-3': right }),
        ]);
        expect(editor.sectionTitles()).toEqual(['Chart', 'Horizontal axis', 'Right vertical axis', 'Series']);
        await editor.choose('Axis', 'Left axis');
        expect(editor.last()).toEqual(sampleChartSpec('combo'));
    });

    test('Points and Smooth show for lines only, and under All series set every line', async () => {
        const click = (box: HTMLElement) =>
            act(async () => box.dispatchEvent(new MouseEvent('click', { bubbles: true })));
        const points = { marker: { visible: true } };
        const smooth = { line: { smooth: true, widthPx: null } };
        const combo = styled(sampleChartSpec('combo'), { 's-2': { type: 'line' } });
        const editor = await mount(combo);
        await editor.choose('Series', HOT_STAR);
        await click(editor.box('Points'));
        expect(editor.changes).toEqual([styled(combo, { 's-3': points })]);
        await editor.choose('Series', 'All series');
        expect(editor.box('Points').dataset.state).toBe('indeterminate');
        await click(editor.box('Points'));
        expect(editor.last()).toEqual(styled(combo, { 's-2': points, 's-3': points }));
        // Off is what a line does by itself, so it is stored as automatic.
        await click(editor.box('Points'));
        expect(editor.last()).toEqual(combo);
        await click(editor.box('Smooth'));
        expect(editor.last()).toEqual(styled(combo, { 's-2': smooth, 's-3': smooth }));
        await click(editor.box('Smooth'));
        expect(editor.last()).toEqual(combo);

        await editor.choose('Series', 'Sun');
        expect(editor.boxLabels()).toContain('Data labels');
        expect(editor.boxLabels()).not.toContain('Points');
        expect(editor.boxLabels()).not.toContain('Smooth');
        const lone = await mount(only(sampleChartSpec('line'), 1));
        await click(lone.box('Points'));
        expect(lone.last().series['s-1'].marker.visible).toBe(true);
        for (const type of ['column', 'area', 'bar', 'pie'] as const) {
            expect((await mount(sampleChartSpec(type))).boxLabels()).not.toContain('Points');
        }
    });

    test('a lone series on the right axis can go back, and its Type writes the chart', async () => {
        const spec = only(sampleChartSpec('column'), 1);
        const editor = await mount(styled(spec, { 's-1': { yAxis: 'y2' } }));
        expect(editor.row('Axis').textContent).toBe('Right axis');
        await editor.choose('Axis', 'Left axis');
        expect(editor.changes).toEqual([spec]);
        await editor.choose('Type', 'Line', 'Series');
        expect(editor.last().chart.type).toBe('line');
        expect(editor.row('Type', 'Chart').textContent).toBe('Line');
    });

    test('Width under All series is mixed when a line has its own, and an edit sets every line', async () => {
        const looks: Partial<ChartLook>[] = [];
        const onLookChange = (patch: Partial<ChartLook>) => looks.push(patch);
        const line = { smooth: false, widthPx: 6 };
        const own = styled(sampleChartSpec('combo'), { 's-3': { line } });
        const editor = await mount(own, undefined, { onLookChange });
        const width = () => {
            const input = editor.row('Width').querySelector('input');
            if (!input) throw new Error('no Width field');
            return input;
        };
        expect([width().value, width().placeholder]).toEqual(['', '—']);
        await act(async () => width().focus());
        await type(width(), '4');
        expect(looks).toEqual([{ seriesStrokeWidth: 4 }]);
        expect(editor.changes).toEqual([sampleChartSpec('combo')]);
        await type(width(), '5');
        expect(looks).toEqual([{ seriesStrokeWidth: 4 }, { seriesStrokeWidth: 5 }]);
        expect(editor.changes).toHaveLength(1);

        // The width a column kept from when it was a line draws nothing.
        const column = await mount(styled(sampleChartSpec('column'), { 's-3': { line } }));
        expect(column.row('Width').querySelector('input')?.value).toBe('2');
        const lone = await mount(styled(only(sampleChartSpec('line'), 1), { 's-1': { line } }));
        expect(lone.rowsIn('Series')).toEqual(['Type', 'Axis', 'Fill', 'Width', 'Sun']);
        expect(lone.row('Width').querySelector('input')?.value).toBe('6');
    });

    test('every row two sections or series share has a name of its own', async () => {
        const editor = await mount(styled(sampleChartSpec('combo'), { 's-3': { yAxis: 'y2' } }));
        const nameOf = (label: string, section: string) =>
            editor.row(label, section).querySelector('[aria-label]')?.getAttribute('aria-label');
        expect(nameOf('Title', 'Chart')).toBe('Chart title');
        expect(nameOf('Title', 'Right vertical axis')).toBe('Right vertical axis: Title');
        expect(nameOf('Min', 'Vertical axis')).toBe('Vertical axis: Min');
        expect(nameOf('Max', 'Right vertical axis')).toBe('Right vertical axis: Max');
        expect(nameOf('Width', 'Series')).toBe('Series width');
        expect(nameOf(HOT_STAR, 'Series')).toBe(`${HOT_STAR}: Color`);
        // The name hides the button's text, so the color itself is the description.
        expect(editor.row(HOT_STAR).querySelector('button')?.getAttribute('aria-description')).toBe('Automatic');
        await editor.choose('Series', HOT_STAR);
        expect([nameOf('Type', 'Chart'), nameOf('Type', 'Series')]).toEqual(['Type', 'Series type']);
        expect(nameOf('Width', 'Series')).toBe(`${HOT_STAR}: Width`);
        expect(nameOf('Color', 'Series')).toBe(`${HOT_STAR}: Color`);
        const pie = await mount(sampleChartSpec('pie'));
        expect(pie.row('300–400').querySelector('button')?.getAttribute('aria-label')).toBe('300–400: Color');
    });
});
