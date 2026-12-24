// The Chart panel edits the selected chart's spec and frame through the doc's own undo manager: each change one undo
// step, a typed title too, and Edit data's Apply one write.
import { afterEach, describe, expect, test } from 'bun:test';
import { type as typeInto } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const Y = await import('yjs');
const { act, createElement, useState } = await import('react');
const { Editor, EditorContent } = await import('@tiptap/react');
const { detectPlatform } = await import('@tanstack/react-hotkeys');
const { AttrStep } = await import('@tiptap/pm/transform');
const { default: Collaboration } = await import('@tiptap/extension-collaboration');
const { chartSeriesStyle, readChartSpec, sampleChartSpec } = await import('@workspace/lib/charts');
const { CHART_SPEC_PART_KEY, CHART_SPEC_PARTS } = await import('@workspace/lib/types/chart');
const { getFontFamily } = await import('@workspace/lib/constants/fonts');
const { getDocExtensions, mmToPx } = await import('@workspace/lib/docs/eigendoc');
const { Chart } = await import('../../../components/docs/extensions/chart');
const { PositionedFigures } = await import('../../../components/docs/extensions/positioned-figure');
const { createDocUndoManager } = await import('../../../components/docs/page-setup');
const { PropertyHistoryContext } = await import('@workspace/ui/components/properties-panel');
const { ChartDataEditor, ChartPropertiesPanel } = await import('../../../components/docs/chart-properties-panel');

const MOD = detectPlatform() === 'mac' ? { metaKey: true } : { ctrlKey: true };

let unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
    for (const unmount of unmounts) await unmount();
    unmounts = [];
});

// A collab editor over `doc` holding one chart, selected, its panel and its Edit data dialog mounted as the editor
// mounts them: the inserted one, or the one a peer's doc already holds. Every write past the insert would be its own
// undo step but for a hold, as captureTimeout is 0.
async function mount(doc = new Y.Doc()) {
    const undoManager = createDocUndoManager(doc);
    const editor = new Editor({
        extensions: [
            ...getDocExtensions({ exclude: ['chart'] }),
            Chart,
            PositionedFigures,
            Collaboration.configure({ document: doc, yUndoOptions: { undoManager } }),
        ],
    });
    if (editor.state.doc.nodeAt(1)?.type.name === 'chart') editor.commands.setNodeSelection(1);
    else editor.commands.insertChart('column');
    undoManager.stopCapturing();
    undoManager.captureTimeout = 0;
    function Host() {
        const [open, setOpen] = useState(false);
        return createElement(
            'div',
            null,
            createElement('div', { 'data-document': '' }, createElement(EditorContent, { editor })),
            createElement(
                PropertyHistoryContext.Provider,
                { value: undoManager },
                createElement(ChartPropertiesPanel, { editor, undoManager, onEditData: () => setOpen(true) }),
            ),
            open && createElement(ChartDataEditor, { editor, undoManager, onClose: () => setOpen(false) }),
        );
    }
    const rendered = await renderInDocument(createElement(Host));
    const page = rendered.container.querySelector('[data-document]');
    if (page) Object.defineProperty(page, 'clientWidth', { value: 600 });
    unmounts.push(async () => {
        await rendered.unmount();
        editor.destroy();
    });
    const attrs = () => editor.state.doc.nodeAt(1)?.attrs ?? {};
    const stored = () => readChartSpec(attrs()).stored;
    const spec = () => readChartSpec(attrs()).spec;
    // Another tab's write of the node's parts, as the panel and the dialog see it arrive.
    const store = (raw: Record<string, unknown>) =>
        act(
            async () =>
                void editor.commands.updateChart(
                    Object.fromEntries(
                        CHART_SPEC_PARTS.map((part) => [CHART_SPEC_PART_KEY[part], JSON.stringify(raw[part])]),
                    ),
                ),
        );
    return { doc, editor, undoManager, container: rendered.container, attrs, spec, stored, store };
}

type Spec = ReturnType<typeof readChartSpec>['spec'];
const colorsOf = (spec: Spec) => spec?.data.series.map(({ id }) => chartSeriesStyle(spec, id).color);

const dialog = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1);
const button = (scope: ParentNode | undefined, label: string) => {
    const found = [...(scope?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
        (el) => el.textContent?.trim() === label,
    );
    if (!found) throw new Error(`no ${label} button`);
    return found;
};
const click = (target: HTMLElement) =>
    act(async () => {
        target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
// A row's control sits beside its label span.
const row = (label: string) => {
    const span = [...document.querySelectorAll('span.w-14')].find((s) => s.textContent?.trim() === label);
    const control = span?.nextElementSibling;
    if (!(control instanceof HTMLElement)) throw new Error(`no "${label}" row`);
    return control;
};
const choose = async (label: string, option: string) => {
    const trigger = row(label).querySelector('[data-slot="select-trigger"]');
    await act(async () => {
        trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        trigger?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const list = [...document.querySelectorAll('[data-slot="select-content"]')].at(-1);
    const item = [...(list?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])].find(
        (el) => el.textContent?.trim() === option,
    );
    if (!item) throw new Error(`no "${option}" option under "${label}"`);
    await act(async () => {
        item.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        item.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
};
// The grid opens on A1, as a sheet does, so B2 is selected before it is typed in.
const typeInB2 = async (value: string) => {
    const b2 = dialog()?.querySelector('[role="row"][aria-rowindex="3"] > [aria-colindex="3"]');
    await act(async () => {
        b2?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    });
    await type(dialog()?.querySelector<HTMLInputElement>('input[data-cell-editor]'), value);
};
const type = async (input: HTMLInputElement | null | undefined, value: string) => {
    if (!input) throw new Error('no field to type in');
    await act(async () => input.focus());
    await typeInto(input, value);
};
// A keydown on the field, returned so the test can see whether the browser's own handling of it was prevented.
const press = async (input: HTMLInputElement | null, init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    await act(async () => {
        input?.dispatchEvent(event);
    });
    return event;
};

test('a title typed into the panel is one undo step, and the chart stays selected', async () => {
    const { editor, undoManager, spec } = await mount();
    const input = document.querySelector<HTMLInputElement>('input[placeholder="Chart title"]');
    for (const typed of ['G', 'Go', 'Goa', 'Goal']) await type(input, typed);
    await act(async () => {
        input?.dispatchEvent(new Event('focusout', { bubbles: true }));
    });
    expect(spec()?.title.text).toBe('Goal');
    expect(editor.state.selection.toJSON()).toEqual({ type: 'node', anchor: 1 });

    undoManager.undo();
    expect(spec()?.title.text).toBe("Where a star's light goes");
});

// The field still holds the caret after typing, so ⌘Z reaches the field, not the editor's keymap. The browser's own
// field undo would walk the text back a character at a time, writing each one.
const fieldTitle = {
    'Chart title': (spec: Spec) => spec?.title.text,
    'Horizontal axis title': (spec: Spec) => spec?.axes.x.title.text,
    'Vertical axis title': (spec: Spec) => spec?.axes.y.title.text,
};
for (const [placeholder, read] of Object.entries(fieldTitle)) {
    test(`⌘Z in the ${placeholder} field takes the typed text back as one step, and ⇧⌘Z puts it back`, async () => {
        const { spec } = await mount();
        const input = document.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`);
        const before = read(spec());
        for (const typed of ['G', 'Go', 'Goa', 'Goal']) await type(input, typed);
        expect(read(spec())).toBe('Goal');

        const undo = await press(input, { key: 'z', ...MOD });
        expect(undo.defaultPrevented).toBe(true);
        expect(read(spec())).toBe(before);
        expect(input?.value).toBe(before ?? '');

        const redo = await press(input, { key: 'z', shiftKey: true, ...MOD });
        expect(redo.defaultPrevented).toBe(true);
        expect(read(spec())).toBe('Goal');
        expect(input?.value).toBe('Goal');
    });
}

test('Width under All series and the line widths it clears are one undo step', async () => {
    const { undoManager, attrs, spec, store } = await mount();
    const combo = sampleChartSpec('combo');
    const line = { smooth: false, widthPx: 6 };
    await store({ ...combo, series: { ...combo.series, 's-3': { ...combo.series['s-3'], line } } });
    const widths = () => [attrs().seriesStrokeWidth, spec()?.series['s-3'].line.widthPx];
    const before = widths();
    expect(before[1]).toBe(6);
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Series width"]');
    for (const typed of ['1', '12']) await type(input, typed);
    await press(input, { key: 'Enter' });
    expect(widths()).toEqual([12, null]);
    undoManager.undo();
    expect(widths()).toEqual(before);
});

test("a font picked in the Font row is one undo step, and the chart's labels draw in it", async () => {
    const { undoManager, spec } = await mount();
    expect(spec()?.chart.fontFamily).toBe('Inter');
    const label = [...document.querySelectorAll('span.w-14')].find((span) => span.textContent?.trim() === 'Font');
    const trigger = label?.nextElementSibling?.querySelector('button[aria-haspopup="menu"]');
    await act(async () => {
        trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    });
    const serif = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (item) => item.textContent === 'Source Serif 4',
    );
    if (!serif) throw new Error('no Source Serif 4 in the Font menu');
    await click(serif);
    expect(spec()?.chart.fontFamily).toBe('Source Serif 4');
    const fonts = new Set(
        [...document.querySelectorAll('[data-document] svg text')].map((t) => t.getAttribute('font-family')),
    );
    expect(fonts).toEqual(new Set([getFontFamily('Source Serif 4')]));

    undoManager.undo();
    expect(spec()?.chart.fontFamily).toBe('Inter');
});

// The panel's geometry comes first, as on a slide: its size, then its place on the page, then the chart's own rows.
test('Size and Layout lead the panel, and a chart starts unlocked', async () => {
    await mount();
    const titles = [...document.querySelectorAll('h4')].map((h) => h.textContent);
    expect(titles.slice(0, 2)).toEqual(['Size', 'Layout']);
    expect(document.querySelector('[role="checkbox"]')?.getAttribute('aria-checked')).toBe('false');
});

const sizeField = (index: number) => document.querySelectorAll<HTMLInputElement>('input[type="number"]')[index] ?? null;
const commitSize = async (index: number, value: string) => {
    await type(sizeField(index), value);
    await press(sizeField(index), { key: 'Enter' });
};

// 10 cm is 377.95 px, stored as typed, and a side Keep aspect ratio derives is exact too. The sample is 600 x 371 px.
test('a W edit of an unlocked chart writes the width alone, in one undo step', async () => {
    const { editor, undoManager } = await mount();
    expect([sizeField(0)?.value, sizeField(1)?.value]).toEqual(['15.88', '9.82']);
    await commitSize(0, '10');
    expect(editor.state.doc.nodeAt(1)?.attrs).toMatchObject({ width: mmToPx(100), height: 371 });
    expect(editor.state.selection.toJSON()).toEqual({ type: 'node', anchor: 1 });

    undoManager.undo();
    expect(editor.state.doc.nodeAt(1)?.attrs).toMatchObject({ width: 600, height: 371 });
});

test('with Keep aspect ratio checked, a W edit writes both sides in one undo step', async () => {
    const { editor, undoManager } = await mount();
    const box = document.querySelector<HTMLElement>('[role="checkbox"]');
    if (!box) throw new Error('no Keep aspect ratio box');
    await click(box);
    await commitSize(0, '10');
    expect(editor.state.doc.nodeAt(1)?.attrs).toMatchObject({ width: mmToPx(100), height: mmToPx(100) / (600 / 371) });

    undoManager.undo();
    expect(editor.state.doc.nodeAt(1)?.attrs).toMatchObject({ width: 600, height: 371 });
});

// A chart keeps its 100 px floor, as its grips do: 1 cm is 37.8 px.
test('an H edit of a chart keeps its height to 100 px', async () => {
    const { editor } = await mount();
    await commitSize(1, '1');
    expect(editor.state.doc.nodeAt(1)?.attrs).toMatchObject({ width: 600, height: 100 });
});

test("a Style toggle wraps the chart in one undo step and lights it, the spec's rows untouched", async () => {
    const { editor, undoManager, spec } = await mount();
    const before = spec();
    // The Style toggles, own line, wrap left and wrap right, are the panel's first.
    const wrapLeft = document.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')[1];
    expect(wrapLeft.getAttribute('aria-pressed')).toBe('false');
    await click(wrapLeft);
    // Half the 600 px column at most, its shape kept, or nothing wraps beside it.
    expect(editor.state.doc.nodeAt(1)?.attrs).toMatchObject({ layout: 'wrap-left', width: 300, height: 186 });
    expect(wrapLeft.getAttribute('aria-pressed')).toBe('true');
    expect(spec()).toEqual(before);

    undoManager.undo();
    expect(editor.state.doc.nodeAt(1)?.attrs).toMatchObject({ layout: 'block', width: 600, height: 371 });
});

test('In front of text places the chart in one undo step, keeps it selected and drops its caption row', async () => {
    const { editor, undoManager } = await mount();
    expect(document.querySelector('input[placeholder="Caption"]')).not.toBeNull();
    const front = document.querySelector<HTMLButtonElement>('button[aria-label="In front of text"]');
    if (!front) throw new Error('no In front of text toggle');
    await click(front);
    expect(editor.state.doc.nodeAt(1)?.attrs).toMatchObject({ layout: 'front', offsetX: 0, offsetY: 0 });
    expect(editor.state.selection.toJSON()).toEqual({ type: 'node', anchor: 1 });
    expect(document.querySelector('input[placeholder="Caption"]')).toBeNull();

    undoManager.undo();
    expect(editor.state.doc.nodeAt(1)?.attrs['layout']).toBe('block');
});

// The paper caps the width as the chart leaves the column, and the height follows, or the chart changes shape.
test('a chart wider than the paper keeps its shape as it goes in front of the text', async () => {
    const { editor } = await mount();
    await act(async () => void editor.commands.updateChart({ width: 2000, height: 1000 }));
    const front = document.querySelector<HTMLButtonElement>('button[aria-label="In front of text"]');
    if (!front) throw new Error('no In front of text toggle');
    await click(front);
    const { width, height } = editor.state.doc.nodeAt(1)?.attrs ?? {};
    expect(width).toBeLessThan(2000);
    expect(height).toBe(Math.round(width / 2));
});

test("the sample's colors are Automatic, and a picked color and a Stacking pick are one undo step each", async () => {
    const { undoManager, spec } = await mount();
    expect(row('Sun').textContent).toBe('Automatic');
    expect(row('Bulb (incandescent)').textContent).toBe('Automatic');

    await click(row('Bulb (incandescent)').querySelector('button') ?? document.body);
    const swatch = document.querySelector<HTMLButtonElement>('[data-slot="popover-content"] button[title^="#"]');
    if (!swatch) throw new Error('the color popover has no swatch');
    await click(swatch);
    const picked = spec();
    expect(colorsOf(picked)).toEqual([null, swatch.title, null]);
    undoManager.undo();
    expect(colorsOf(spec())).toEqual([null, null, null]);

    await choose('Stacking', '100%');
    expect(spec()?.plots.column.stacking).toBe('percent');
    undoManager.undo();
    expect(spec()?.plots.column.stacking).toBe('none');
});

// A node has no id, and both charts start from the sample, so their series share their ids.
test("the picked series stays through an edit around its chart and a peer's, and another chart starts at All series", async () => {
    const { doc, editor, spec } = await mount();
    await choose('Series', 'Hot star');
    await choose('Axis', 'Right axis');
    expect(spec()?.series['s-3'].yAxis).toBe('y2');
    expect(row('Series').textContent).toBe('Hot star');
    await act(async () => {
        editor.view.dispatch(editor.state.tr.insert(0, editor.schema.nodes['paragraph'].create()));
    });
    expect(row('Series').textContent).toBe('Hot star');

    const peerDoc = new Y.Doc();
    Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(doc));
    peerDoc.getXmlFragment('default').insert(0, [new Y.XmlElement('paragraph')]);
    const before = editor.state.selection.from;
    await act(async () => Y.applyUpdate(doc, Y.encodeStateAsUpdate(peerDoc), 'remote'));
    expect(editor.state.selection.from).toBe(before + 2);
    expect(row('Series').textContent).toBe('Hot star');

    await act(async () => {
        editor.commands.setTextSelection(1);
        editor.commands.insertChart('column');
    });
    expect(editor.state.selection.from).toBe(1);
    expect(row('Series').textContent).toBe('All series');
});

test('Edit data saves the grid as one undo step', async () => {
    const { undoManager, spec } = await mount();
    await click(button(document.body, 'Edit data'));
    await typeInB2('7');
    await click(button(dialog(), 'Apply'));
    const saved = spec();
    expect(saved?.data.source === 'inline' && saved.data.series[0].values[0]).toBe(7);
    expect(dialog()).toBeUndefined();

    undoManager.undo();
    const undone = spec();
    expect(undone?.data.source === 'inline' && undone.data.series[0].values[0]).toBe(13.1);
});

// y-tiptap skips an attribute whose text didn't change, so the writes are read off the editor's own steps.
test('a title typed into the panel writes only the title part', async () => {
    const { editor } = await mount();
    const written = new Set<string>();
    editor.on('transaction', ({ transaction }) => {
        for (const step of transaction.steps) if (step instanceof AttrStep) written.add(step.attr);
    });
    await type(document.querySelector<HTMLInputElement>('input[placeholder="Chart title"]'), 'Goals');
    expect([...written]).toEqual(['specTitle']);
});

test("a title typed into the panel keeps what this build doesn't know: a key on a part, on an axis, a legend", async () => {
    const { stored, store } = await mount();
    const sample = sampleChartSpec('column');
    const raw = {
        ...sample,
        chart: { ...sample.chart, future: 1 },
        legend: { position: 'inside' },
        axes: { ...sample.axes, y: { ...sample.axes.y, logBase: 10 } },
    };
    await store(raw);
    await type(document.querySelector<HTMLInputElement>('input[placeholder="Chart title"]'), 'Goals');
    expect(stored()).toEqual({ ...raw, title: { text: 'Goals' } });
});

test("Edit data's Apply applies onto the node as it is then, so a peer's colours and title while it was open stay", async () => {
    const { spec, store } = await mount();
    await click(button(document.body, 'Edit data'));
    const sample = sampleChartSpec('column');
    const series = { ...sample.series, 's-2': { ...sample.series['s-2'], color: '#00ff00' } };
    const points = { 's-1': { 1: { color: '#000002' } } };
    await store({ ...sample, title: { text: 'Peer title' }, series, points });
    await typeInB2('7');
    await click(button(dialog(), 'Apply'));
    const saved = spec();
    expect(saved?.title.text).toBe('Peer title');
    expect(saved?.points).toEqual(points);
    expect(colorsOf(saved)).toEqual([null, '#00ff00', null]);
    expect(saved?.data.source === 'inline' && saved.data.series[0].values[0]).toBe(7);
});

describe('two editors on one chart, each through its own panel', () => {
    const REMOTE = 'remote';

    // Two docs that start in step, each with an editor and its panel over the chart; neither hears the other until
    // sync, so both edit the chart as it was.
    const peers = async () => {
        const a = await mount();
        const docB = new Y.Doc();
        Y.applyUpdate(docB, Y.encodeStateAsUpdate(a.doc), REMOTE);
        const b = await mount(docB);
        const sync = () =>
            act(async () => {
                Y.applyUpdate(docB, Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(docB)), REMOTE);
                Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(docB, Y.encodeStateVector(a.doc)), REMOTE);
            });
        return { a, b, sync };
    };

    const setTitle = async (panel: HTMLElement, value: string) => {
        const input = panel.querySelector<HTMLInputElement>('input[placeholder="Chart title"]');
        await type(input, value);
        await act(async () => {
            input?.dispatchEvent(new Event('focusout', { bubbles: true }));
        });
    };
    // The first palette swatch, which the sample's automatic colour never is.
    const recolor = async (panel: HTMLElement, series: string) => {
        const span = [...panel.querySelectorAll('span.w-14')].find((el) => el.textContent?.trim() === series);
        await click(span?.nextElementSibling?.querySelector('button') ?? document.body);
        const swatch = document.querySelector<HTMLButtonElement>('[data-slot="popover-content"] button[title^="#"]');
        if (!swatch) throw new Error('the color popover has no swatch');
        await click(swatch);
        return swatch.title;
    };

    test('a title on one and a series colour on the other: both kept on both', async () => {
        const { a, b, sync } = await peers();
        await setTitle(a.container, 'Goals');
        const color = await recolor(b.container, 'Bulb (incandescent)');
        await sync();
        for (const peer of [a, b]) {
            expect(peer.spec()?.title.text).toBe('Goals');
            expect(colorsOf(peer.spec())).toEqual([null, color, null]);
        }
    });

    // The colour lands after the title, on the node the title is on, so one attribute would hold both and ⌘Z couldn't
    // take the title back without the colour.
    test('undo of the title leaves the colour a peer set after it', async () => {
        const { a, b, sync } = await peers();
        await setTitle(a.container, 'Goals');
        await sync();
        const color = await recolor(b.container, 'Bulb (incandescent)');
        await sync();
        await act(async () => void a.undoManager.undo());
        await sync();
        for (const peer of [a, b]) {
            expect(peer.spec()?.title.text).toBe(sampleChartSpec('column').title.text);
            expect(colorsOf(peer.spec())).toEqual([null, color, null]);
        }
    });

    // y-tiptap writes the attributes of a node it edits, and deletes those its schema doesn't declare: a tab of another build
    // drops a part this build adds on its next edit of the chart.
    test('an editor whose schema lacks a part deletes it on its next edit of the chart', async () => {
        const a = await mount();
        const docB = new Y.Doc();
        Y.applyUpdate(docB, Y.encodeStateAsUpdate(a.doc), REMOTE);
        const Older = Chart.extend({
            addAttributes() {
                return Object.fromEntries(
                    Object.entries(this.parent?.() ?? {}).filter(([name]) => name !== 'specPoints'),
                );
            },
        });
        const b = new Editor({
            extensions: [
                ...getDocExtensions({ exclude: ['chart'] }),
                Older,
                Collaboration.configure({ document: docB }),
            ],
        });
        unmounts.push(async () => b.destroy());
        // The part on the chart's Y element, in its paragraph.
        const points = () => {
            const paragraph = a.doc.getXmlFragment('default').get(0);
            const chart = paragraph instanceof Y.XmlElement ? paragraph.get(0) : undefined;
            return chart instanceof Y.XmlElement ? chart.getAttribute('specPoints') : undefined;
        };
        expect(points()).toBe(a.attrs()['specPoints']);

        b.commands.setNodeSelection(1);
        b.commands.updateChart({ caption: 'Older' });
        await act(async () => {
            Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(docB, Y.encodeStateVector(a.doc)), REMOTE);
        });
        expect(a.attrs()['caption']).toBe('Older');
        expect(points()).toBeUndefined();
        expect(a.attrs()['specPoints']).toBeNull();
    });

    test("Edit data's Apply on one and a recolour on the other: both kept on both", async () => {
        const { a, b, sync } = await peers();
        await click(button(a.container, 'Edit data'));
        await typeInB2('7');
        await click(button(dialog(), 'Apply'));
        const color = await recolor(b.container, 'Bulb (incandescent)');
        await sync();
        for (const peer of [a, b]) {
            const spec = peer.spec();
            expect(spec?.data.source === 'inline' && spec.data.series[0].values[0]).toBe(7);
            expect(colorsOf(spec)).toEqual([null, color, null]);
        }
    });
});

// A section's row control, beside its label span: the panel has several Style rows.
const sectionRow = (section: string, label: string) => {
    const heading = [...document.querySelectorAll('h4')].find((h) => h.textContent === section);
    const span = [...(heading?.parentElement?.querySelectorAll('span.w-14') ?? [])].find(
        (s) => s.textContent?.trim() === label,
    );
    const control = span?.nextElementSibling;
    if (!(control instanceof HTMLElement)) throw new Error(`no ${section} › ${label} row`);
    return control;
};
const chooseIn = async (section: string, label: string, option: string) => {
    const trigger = sectionRow(section, label).querySelector('[data-slot="select-trigger"]');
    await act(async () => {
        trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        trigger?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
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

test("the look rows write the chart's own attributes, each one undo step, and the chart draws them", async () => {
    const { editor, undoManager, spec } = await mount();
    const attrs = () => editor.state.doc.nodeAt(1)?.attrs ?? {};
    const sections = [...document.querySelectorAll('h4')].map((h) => h.textContent);
    expect(sections.slice(sections.indexOf('Series'))).toEqual([
        'Series',
        'Axes and gridlines',
        'Labels',
        'Background',
        'Border',
        'Shape',
        'Sketch',
    ]);
    // Opacity is a canvas layer's.
    expect(sections).not.toContain('Appearance');
    const before = spec();
    const drawn = () => document.querySelector('[data-document] svg')?.innerHTML;
    const flat = drawn();

    await chooseIn('Sketch', 'Style', 'Cartoonist');
    expect(attrs().roughness).toBe(2);
    expect(drawn()).not.toBe(flat);
    await chooseIn('Series', 'Fill', 'Cross-hatch');
    expect(attrs().seriesFillStyle).toBe('cross-hatch');
    await chooseIn('Border', 'Style', 'Dashed');
    expect(attrs().strokeStyle).toBe('dashed');
    expect(spec()).toEqual(before);

    undoManager.undo();
    expect(attrs().strokeStyle).not.toBe('dashed');
    expect(attrs().seriesFillStyle).toBe('cross-hatch');
    await act(async () => {
        undoManager.undo();
        undoManager.undo();
    });
    expect(attrs().roughness).toBeNull();
    expect(drawn()).toBe(flat);
});
