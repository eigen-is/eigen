// The canvas properties panel shows the rows each selection can edit: the text rows of an element that holds text, a
// path's and a chart's sections in their order, a text box's size and spacing in pt on a deck and px in a drawing,
// and the stroke width. A screen reader hears a name for each field.
import { afterEach, describe, expect, test } from 'bun:test';
import { MAX_SKETCH_POINTS, newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import type {
    VectorChartElement,
    VectorElement,
    VectorImageElement,
    VectorPathElement,
    VectorRectangleElement,
} from '@workspace/lib/vector';
import {
    DEFAULT_ELEMENT_PROPS,
    ELEMENT_KINDS,
    SLIDES_STYLE_DEFAULTS,
    serializeFill,
    solidFill,
    textBoxDefaults,
    VECTOR_STYLE_DEFAULTS,
} from '@workspace/lib/vector';
import { type } from '../../form-contract';
import { installHappyDom } from '../../happy-dom';

installHappyDom();

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { CanvasPropertiesPanel } = await import('../../../components/vector/canvas-properties-panel');

function path(over: Partial<VectorPathElement> = {}): VectorPathElement {
    return {
        ...DEFAULT_ELEMENT_PROPS,
        ...ELEMENT_KINDS.path.defaults(VECTOR_STYLE_DEFAULTS),
        id: 'p',
        type: 'path',
        x: 0,
        y: 0,
        width: 200,
        height: 100,
        angle: 0,
        index: 'a0',
        path: 'M 0 1 C 0 0 1 0 1 1 Z',
        closed: true,
        fill: solidFill('#ff0000'),
        ...over,
    };
}

function textBox(id: string, over: Partial<VectorRectangleElement> = {}): VectorRectangleElement {
    return {
        ...textBoxDefaults(SLIDES_STYLE_DEFAULTS),
        ...DEFAULT_ELEMENT_PROPS,
        id,
        type: 'rectangle',
        x: 0,
        y: 0,
        width: 400,
        height: 100,
        angle: 0,
        index: 'a0',
        html: '<p>x</p>',
        ...over,
    };
}

let cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
    for (const cleanup of cleanups) await cleanup();
    cleanups = [];
});

function chart(over: Partial<VectorChartElement> = {}): VectorChartElement {
    return {
        ...DEFAULT_ELEMENT_PROPS,
        ...ELEMENT_KINDS.chart.defaults(VECTOR_STYLE_DEFAULTS),
        id: 'c',
        type: 'chart',
        x: 0,
        y: 0,
        width: 640,
        height: 400,
        angle: 0,
        index: 'a1',
        ...over,
    };
}

// `slideWidth` is a deck's, which Slides passes; a drawing passes none.
async function renderPanel(el: VectorElement | VectorElement[], slideWidth?: number) {
    const selected = Array.isArray(el) ? el : [el];
    const writes: { id: string; fields: Record<string, unknown> }[][] = [];
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () =>
        root.render(
            createElement(CanvasPropertiesPanel, {
                elements: selected,
                selectedElements: selected,
                slideWidth,
                updateElements: (patches) => writes.push(patches),
                reorderElements: () => {},
                replaceElement: () => [],
                setSelectedIds: () => {},
                undoManager: null,
                aspectLocked: false,
                croppingId: null,
                setCroppingId: () => {},
                onAspectLockChange: () => {},
            }),
        ),
    );
    cleanups.push(async () => {
        await act(async () => root.unmount());
        container.remove();
    });
    const sections = [...container.querySelectorAll('h4')].map((h) => h.textContent);
    return { container, sections, writes };
}

function rectangle(id: string): VectorElement {
    return {
        ...DEFAULT_ELEMENT_PROPS,
        ...ELEMENT_KINDS.rectangle.defaults(VECTOR_STYLE_DEFAULTS),
        id,
        type: 'rectangle',
        x: 0,
        y: 0,
        width: 100,
        height: 60,
        angle: 0,
        index: 'a0',
    };
}

const TEXT_SECTIONS = ['Text', 'Spacing'];

describe('the text rows for an element that holds text', () => {
    test('a rectangle with no text yet shows Text and Spacing between Transform and Fill', async () => {
        const { sections } = await renderPanel(rectangle('r'));
        expect(sections.slice(0, 4)).toEqual(['Transform', ...TEXT_SECTIONS, 'Fill']);
    });

    test('a closed path shows them, an open path does not', async () => {
        expect((await renderPanel(path())).sections).toContain('Text');
        expect((await renderPanel(path({ path: 'M 0 1 C 0 0 1 0 1 1', closed: false }))).sections).not.toContain(
            'Text',
        );
    });

    test('a line shows none', async () => {
        const line: VectorElement = {
            ...DEFAULT_ELEMENT_PROPS,
            ...ELEMENT_KINDS.line.defaults(VECTOR_STYLE_DEFAULTS),
            id: 'l',
            type: 'line',
            x: 0,
            y: 0,
            width: 100,
            height: 0,
            angle: 0,
            index: 'a0',
        };
        expect((await renderPanel(line)).sections).not.toContain('Text');
    });

    test('a rectangle with a text box shows one merged set, each write reaching both', async () => {
        const { container, sections, writes } = await renderPanel([rectangle('r'), textBox('t', { fontSize: 88 })]);
        expect(sections.filter((section) => section === 'Text')).toHaveLength(1);
        await focusAndType(rowInput(container, 'Padding'), '7');
        expect(writes).toEqual([
            [
                { id: 'r', fields: { padding: 7 } },
                { id: 't', fields: { padding: 7 } },
            ],
        ]);
    });

    test('a rectangle with an open path shows none', async () => {
        const open = path({ path: 'M 0 1 C 0 0 1 0 1 1', closed: false });
        expect((await renderPanel([rectangle('r'), open])).sections).not.toContain('Text');
    });
});

// What a screen reader hears for each number or text field, slider and font menu, top to bottom.
const fieldNames = (container: HTMLElement) =>
    [...container.querySelectorAll('input, [role="slider"], button[aria-haspopup="menu"]')].map((field) =>
        field.getAttribute('aria-label'),
    );

describe('the names a screen reader hears', () => {
    test.each([
        ['a drawing', undefined],
        ['a deck', 960],
    ])("a text box's fields on %s say what they set", async (_, slideWidth) => {
        const { container } = await renderPanel(textBox('t', { fontFamily: 'Inter' }), slideWidth);
        expect(fieldNames(container)).toEqual([
            'X',
            'Y',
            'Width',
            'Height',
            'Angle',
            'Font: Inter',
            'Font size',
            'Letter spacing',
            'Line height',
            'Padding',
            'Stroke: Width',
            // The slider and the number beside it.
            'Opacity',
            'Opacity',
        ]);
    });

    test.each([
        ['one color', solidFill('#ff0000'), ['Fill: Color']],
        [
            'a gradient',
            serializeFill({ type: 'gradient', from: '#ff0000', to: '#0000ff', angle: 180, style: 'solid' }),
            ['Fill: From', 'Fill: To'],
        ],
    ])('the colors of a text box filled with %s say what they paint', async (_, fill, fillNames) => {
        const { container } = await renderPanel(textBox('t', { fill }));
        const names = [...container.querySelectorAll('button[aria-description]')].map((button) =>
            button.getAttribute('aria-label'),
        );
        expect(names).toEqual(['Text color', ...fillNames, 'Stroke: Color']);
    });

    // Its border and its axes both have a line, and each of its parts a color.
    test("no two of a chart's fields, colors and selects share a name", async () => {
        const { container } = await renderPanel(
            chart({ ...newChartSpecParts(sampleChartSpec('column', 'Inter')), fill: solidFill('#ff0000') }),
        );
        const names = [
            ...container.querySelectorAll('input, button[aria-description], [data-slot="select-trigger"]'),
        ].map((field) => field.getAttribute('aria-label'));
        expect(names.filter((name, i) => !name || names.indexOf(name) !== i)).toEqual([]);
        expect(names).toEqual(
            expect.arrayContaining([
                'Width',
                'Chart title',
                'Horizontal axis: Title',
                'Vertical axis: Min',
                'Series width',
                'Axes and gridlines: Color',
                'Axes and gridlines: Width',
                'Axes and gridlines: Style',
                'Label color',
                'Background: Color',
                'Background: Style',
                'Border: Color',
                'Border: Width',
                'Border: Style',
                'Sketch style',
            ]),
        );
    });
});

describe("an image's Fit", () => {
    const image = (id: string, over: Partial<VectorImageElement> = {}): VectorImageElement => ({
        ...DEFAULT_ELEMENT_PROPS,
        ...ELEMENT_KINDS.image.defaults(VECTOR_STYLE_DEFAULTS),
        id,
        type: 'image',
        x: 0,
        y: 0,
        width: 200,
        height: 100,
        angle: 0,
        index: 'a0',
        mediaName: 'a.png',
        ...over,
    });
    const crop = '0.1 0 0.25 0';
    const shown = (container: HTMLElement) =>
        container.querySelector('[data-slot="select-trigger"][aria-label="Fit"]')?.textContent;

    test.each([
        ['uncropped', [image('a')], 'Fit'],
        ['cropped', [image('a', { crop, objectFit: 'fill' })], 'Cropped'],
        ['cropped, each its own way', [image('a', { crop }), image('b', { crop: '0 0.5 0 0' })], 'Cropped'],
        ['cropped and not', [image('a', { crop }), image('b')], '—'],
    ])('of pictures %s', async (_, images, text) => {
        expect(shown((await renderPanel(images)).container)).toBe(text);
    });

    test('a picked fit takes the crop off in the same write', async () => {
        const { container, writes } = await renderPanel([
            image('a', { crop, objectFit: 'fill' }),
            image('b', { crop }),
        ]);
        await choose(container, 'Fit', 'Stretch');
        const fields = { objectFit: 'fill', crop: '' };
        expect(writes).toEqual([
            [
                { id: 'a', fields },
                { id: 'b', fields },
            ],
        ]);
    });

    test('Cropped itself is no fit to pick', async () => {
        const { container, writes } = await renderPanel(image('a', { crop }));
        await choose(container, 'Fit', 'Cropped');
        expect(writes).toEqual([]);
    });
});

describe('the panel for a path', () => {
    test('a closed path edits its transform, fill and hatch, stroke, sketch and opacity, with no corners', async () => {
        const { container, sections } = await renderPanel(path());
        const text = container.textContent ?? '';
        expect(text).toContain('Freeform');
        expect(sections).toEqual(['Transform', 'Text', 'Spacing', 'Fill', 'Stroke', 'Sketch', 'Appearance', 'Arrange']);
        // Fill's hatch, Stroke's dash, the Sketch style and the text's Style row
        expect(text.match(/Style/g)).toHaveLength(4);
        expect(text).not.toContain('Corners');
        expect(text).not.toContain('Edges');
        expect(text).not.toContain('Convert to shapes');
    });

    test('an open path has no fill to edit', async () => {
        const { sections } = await renderPanel(path({ path: 'M 0 1 C 0 0 1 0 1 1', closed: false }));
        expect(sections).toEqual(['Transform', 'Stroke', 'Sketch', 'Appearance', 'Arrange']);
    });

    test('a typed width resizes the box and leaves the stored path alone', async () => {
        const { container, writes } = await renderPanel(path());
        const width = container.querySelector<HTMLInputElement>('input[aria-label="Width"]');
        if (!width) throw new Error('no Width field');
        await focusAndType(width, '300');
        expect(writes).toEqual([[{ id: 'p', fields: { width: 300 } }]]);
    });
});

// The field of the row a label names.
function rowInput(container: HTMLElement, label: string): HTMLInputElement {
    const name = [...container.querySelectorAll('span')].find((span) => span.textContent === label);
    const input = name?.nextElementSibling?.querySelector('input');
    if (!input) throw new Error(`no ${label} row`);
    return input;
}

async function focusAndType(input: HTMLInputElement, value: string) {
    await act(async () => input.focus());
    await type(input, value);
}

// Picks an option of the select in the row a label names.
async function choose(container: HTMLElement, label: string, option: string) {
    const name = [...container.querySelectorAll('span')].find((span) => span.textContent === label);
    const trigger = name?.nextElementSibling?.querySelector('[data-slot="select-trigger"]');
    await act(async () => {
        trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        trigger?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const list = [...document.querySelectorAll('[data-slot="select-content"]')].at(-1);
    const item = [...(list?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])].find(
        (el) => el.textContent?.trim() === option,
    );
    if (!item) throw new Error(`no "${option}" under ${label}`);
    await act(async () => {
        item.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        item.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
}

describe("a text box's rows", () => {
    test("a deck shows its size in pt at the deck's width, a drawing in px", async () => {
        const deck = await renderPanel(textBox('a', { fontSize: 88 }), 960);
        expect(rowInput(deck.container, 'Size').value).toBe('44');
        const drawing = await renderPanel(textBox('a', { fontSize: 88 }));
        expect(rowInput(drawing.container, 'Size').value).toBe('88');
    });

    test("a step writes each box's own next size", async () => {
        const { container, writes } = await renderPanel(
            [textBox('a', { fontSize: 88 }), textBox('b', { fontSize: 48 })],
            960,
        );
        const increase = [...container.querySelectorAll('button')].find(
            (button) => button.getAttribute('aria-label') === 'Increase font size',
        );
        if (!increase) throw new Error('no stepper');
        await act(async () => increase.click());
        expect(writes).toEqual([
            [
                { id: 'a', fields: { fontSize: 90 } },
                { id: 'b', fields: { fontSize: 50 } },
            ],
        ]);
    });

    test('a deck shows letter spacing in pt and writes the px it stores, a drawing px', async () => {
        const deck = await renderPanel(textBox('a', { letterSpacing: 3 }), 960);
        const letter = rowInput(deck.container, 'Letter');
        expect(letter.value).toBe('1.5');
        await focusAndType(letter, '2');
        expect(deck.writes).toEqual([[{ id: 'a', fields: { letterSpacing: 4 } }]]);
        const drawing = await renderPanel(textBox('b', { letterSpacing: 3 }));
        expect(rowInput(drawing.container, 'Letter').value).toBe('3.0');
    });

    // A pptx's 0.1 pt tracking on a 10 in deck stores 0.2667 px.
    test('letter spacing shows to the hundredth, and showing it writes nothing', async () => {
        const { container, writes } = await renderPanel(textBox('a', { letterSpacing: 0.26666666666666666 }), 720);
        const letter = rowInput(container, 'Letter');
        expect(letter.value).toBe('0.1');
        await act(async () => {
            letter.focus();
            letter.blur();
        });
        expect(writes).toEqual([]);
    });
});

describe('the stroke width', () => {
    // A pptx's 1 pt line on a 10 in deck.
    test('shows an imported width to the hundredth and takes any typed one', async () => {
        const { container, writes } = await renderPanel(path({ strokeWidth: 2.6666666666666665 }), 720);
        const width = rowInput(container, 'Width');
        expect(width.value).toBe('2.67');
        await focusAndType(width, '1.5');
        expect(writes).toEqual([[{ id: 'p', fields: { strokeWidth: 1.5 } }]]);
    });

    test('a selection of unlike widths shows none', async () => {
        const { container } = await renderPanel([path({ strokeWidth: 2 }), path({ id: 'q', strokeWidth: 4 })]);
        expect(rowInput(container, 'Width').value).toBe('');
    });
});

describe('the panel for a chart', () => {
    const sectionOf = (container: HTMLElement, section: string) => {
        const heading = [...container.querySelectorAll('h4')].find((h) => h.textContent === section);
        if (!heading?.parentElement) throw new Error(`no ${section} section`);
        return heading.parentElement;
    };
    const rowsOf = (container: HTMLElement, section: string) =>
        [...sectionOf(container, section).querySelectorAll('span.w-14')].map((s) => s.textContent?.trim());

    // Its fill and stroke paint its chart area, so they read as its background and border.
    test('edits its chart, axes, labels, background, border, corners and sketch, in that order', async () => {
        const { container, sections } = await renderPanel(chart());
        expect(sections.slice(sections.indexOf('Chart'))).toEqual([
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
            'Appearance',
            'Arrange',
        ]);
        expect(rowsOf(container, 'Shape')).toEqual(['Corners']);
        expect(rowsOf(container, 'Axes and gridlines')).toEqual(['Color', 'Width', 'Style']);
        expect(rowsOf(container, 'Series').slice(0, 3)).toEqual(['Series', 'Axis', 'Fill']);
        expect(rowsOf(container, 'Labels')).toEqual(['Color']);
        expect(container.textContent).not.toContain(`${MAX_SKETCH_POINTS} points`);
    });

    test('a chart beside a shape shows only the rows they share, as Fill and Stroke', async () => {
        const { sections } = await renderPanel([chart(), path()]);
        expect(sections).toContain('Fill');
        expect(sections).toContain('Stroke');
        for (const own of ['Background', 'Border', 'Axes and gridlines', 'Series', 'Labels'])
            expect(sections).not.toContain(own);
    });

    test('a chart beside a rectangle shares Fill, Stroke, Corners and Sketch; Corners writes both', async () => {
        const { container, sections, writes } = await renderPanel([chart(), rectangle('r')]);
        expect(sections.slice(sections.indexOf('Fill'))).toEqual([
            'Fill',
            'Stroke',
            'Shape',
            'Sketch',
            'Appearance',
            'Arrange',
            'Align',
        ]);
        expect(rowsOf(container, 'Shape')).toEqual(['Corners']);
        await choose(container, 'Corners', 'Round');
        expect(writes).toEqual([
            [
                { id: 'c', fields: { corners: 'round' } },
                { id: 'r', fields: { corners: 'round' } },
            ],
        ]);
    });

    test('two charts share a Series section, and a row writes both in one step', async () => {
        const { container, sections, writes } = await renderPanel([chart(), chart({ id: 'd', axisWidth: 7 })]);
        expect(sections.slice(sections.indexOf('Axes and gridlines'))).toEqual([
            'Axes and gridlines',
            'Series',
            'Labels',
            'Background',
            'Border',
            'Shape',
            'Sketch',
            'Appearance',
            'Arrange',
            'Align',
        ]);
        expect(rowsOf(container, 'Series')).toEqual(['Fill', 'Width']);
        await focusAndType(rowInput(sectionOf(container, 'Series'), 'Width'), '5');
        expect(writes).toEqual([
            [
                { id: 'c', fields: { seriesStrokeWidth: 5 } },
                { id: 'd', fields: { seriesStrokeWidth: 5 } },
            ],
        ]);
    });

    test('says when its data draws without the sketch', async () => {
        const spec = sampleChartSpec('pie');
        const categories = Array.from({ length: MAX_SKETCH_POINTS + 1 }, (_, i) => `C${i}`);
        const values = categories.map(() => 1);
        const data = { source: 'inline' as const, categories, series: [{ id: 's-1', name: 'S', values }] };
        const { container } = await renderPanel(chart(newChartSpecParts({ ...spec, data })));
        expect(container.textContent).toContain(`${MAX_SKETCH_POINTS} points`);
    });
});
