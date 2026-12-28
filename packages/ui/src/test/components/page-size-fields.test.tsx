// The page size fields of a Page setup dialog, such as Docs': a preset or a Custom size in centimeters, either way
// round. The size goes out in mm, and what the user didn't type keeps its exact stored value.
import { afterEach, describe, expect, mock, test } from 'bun:test';
import { installHappyDom } from '../happy-dom';
import { pickOption, pressTrigger } from '../pointer-press';
import { renderInDocument } from '../render-in-document';

installHappyDom();

const { act, useState } = await import('react');
const { isPageSizeInRange, PageSizeFields } = await import('../../components/page-size-fields');
const { field, type } = await import('../form-contract');

type Size = { width: number; height: number };

const LETTER = { name: 'Letter', width: 215.9, height: 279.4 };
const A4 = { name: 'A4', width: 210, height: 297 };
const WIDESCREEN = { name: 'Widescreen 16:9', width: 338.67, height: 190.5 };
const PRESETS = [WIDESCREEN, LETTER, A4];
const MIN = 25.4;
const MAX = 1422.4;

let unmount = async () => {};
afterEach(() => unmount());

const onSizeChange = mock((_size: Size) => {});

function Host({ initial, disabled }: { initial: Size; disabled?: boolean }) {
    const [size, setSize] = useState(initial);
    return (
        <PageSizeFields
            label="Slide size"
            size={size}
            onSizeChange={(next) => {
                onSizeChange(next);
                setSize(next);
            }}
            presets={PRESETS}
            min={MIN}
            max={MAX}
            disabled={disabled}
        />
    );
}

async function render(initial: Size, disabled?: boolean) {
    onSizeChange.mockClear();
    ({ unmount } = await renderInDocument(<Host initial={initial} disabled={disabled} />));
}

const click = (element: HTMLElement) => act(async () => element.click());
const pick = (label: string) => pickOption(field('Slide size'), label);

const leave = (label: string) =>
    act(async () => field(label).dispatchEvent(new FocusEvent('focusout', { bubbles: true })));

const shown = () => field('Slide size').textContent;
const orientation = () =>
    ['Portrait', 'Landscape'].find((label) => field(label).getAttribute('aria-checked') === 'true');
const inputs = () => [...document.querySelectorAll('input[type="number"]')];
const typed = () => inputs().map((input) => (input instanceof HTMLInputElement ? input.value : null));
const message = () => document.querySelector('[role="alert"]')?.textContent;
const lastSize = () => onSizeChange.mock.lastCall?.[0];

test('each preset reads in its own order, and Custom comes last', async () => {
    await render({ width: 210, height: 297 });
    await pressTrigger(field('Slide size'));
    expect([...document.querySelectorAll('[role="option"]')].map((option) => option.textContent)).toEqual([
        'Widescreen 16:9 (33.9 cm × 19.1 cm)',
        'Letter (21.6 cm × 27.9 cm)',
        'A4 (21.0 cm × 29.7 cm)',
        'Custom',
    ]);
});

test.each([
    ['its exact size', 210, 297, 'A4 (21.0 cm × 29.7 cm)', 'Portrait'],
    ['a turned page', 297, 210, 'A4 (21.0 cm × 29.7 cm)', 'Landscape'],
    // Word stores A4 as 11906 × 16838 twips.
    ['a size a rounding off', 210.02, 297.04, 'A4 (21.0 cm × 29.7 cm)', 'Portrait'],
    ['a size 0.9 mm off', 216.8, 278.5, 'Letter (21.6 cm × 27.9 cm)', 'Portrait'],
    ['a size 1.1 mm off', 211.1, 297, 'Custom', 'Portrait'],
    ['a size of its own', 148, 105, 'Custom', 'Landscape'],
    ['a screen upright', 190.5, 338.67, 'Widescreen 16:9 (33.9 cm × 19.1 cm)', 'Portrait'],
])('%s shows as its preset', async (_, width, height, name, side) => {
    await render({ width, height });
    expect(shown()).toBe(name);
    expect(orientation()).toBe(side);
    expect(inputs().length).toBe(name === 'Custom' ? 2 : 0);
});

test('a turn swaps the sides, and a paper picked then keeps the orientation', async () => {
    await render({ width: 210, height: 297 });
    await click(field('Landscape'));
    expect(lastSize()).toEqual({ width: 297, height: 210 });
    await pick('Letter (21.6 cm × 27.9 cm)');
    expect(lastSize()).toEqual({ width: 279.4, height: 215.9 });
    await click(field('Portrait'));
    await pick('A4 (21.0 cm × 29.7 cm)');
    expect(lastSize()).toEqual({ width: 210, height: 297 });
});

test('a screen picked on a portrait page is landscape, and a turn sets it upright', async () => {
    await render({ width: 210, height: 297 });
    await pick('Widescreen 16:9 (33.9 cm × 19.1 cm)');
    expect(lastSize()).toEqual({ width: 338.67, height: 190.5 });
    expect(orientation()).toBe('Landscape');
    await click(field('Portrait'));
    expect(lastSize()).toEqual({ width: 190.5, height: 338.67 });
    expect(shown()).toBe('Widescreen 16:9 (33.9 cm × 19.1 cm)');
});

test("Custom keeps the page's size and stays while a paper's exact size is typed, until a preset is picked", async () => {
    await render({ width: 210, height: 297 });
    await pick('Custom');
    expect(onSizeChange).not.toHaveBeenCalled();
    expect(shown()).toBe('Custom');
    expect(typed()).toEqual(['21.00', '29.70']);

    await type('Width', '21.59');
    await type('Height', '27.94');
    expect(lastSize()).toEqual({ width: 215.9, height: 279.4 });
    expect(shown()).toBe('Custom');

    await click(field('Landscape'));
    expect(shown()).toBe('Custom');
    await pick('A4 (21.0 cm × 29.7 cm)');
    expect(shown()).toBe('A4 (21.0 cm × 29.7 cm)');
    expect(inputs().length).toBe(0);
});

test("a custom page typed into a paper's exact size stays Custom", async () => {
    await render({ width: 210, height: 100 });
    await type('Height', '29.7');
    expect(lastSize()).toEqual({ width: 210, height: 297 });
    expect(shown()).toBe('Custom');
    expect(typed()).toEqual(['21.00', '29.7']);
});

test('a side nobody typed in keeps its exact size, though its field rounds it', async () => {
    await render({ width: 100.12345, height: 200.98765 });
    expect(typed()).toEqual(['10.01', '20.10']);
    await type('Width', '12.5');
    expect(lastSize()).toEqual({ width: 125, height: 200.98765 });
});

test('a turn drops what was typed, so the fields show the turned size', async () => {
    await render({ width: 100, height: 200 });
    await type('Width', '12.5');
    await leave('Width');
    await click(field('Landscape'));
    expect(lastSize()).toEqual({ width: 200, height: 125 });
    expect(typed()).toEqual(['20.00', '12.50']);
});

test.each([
    ['too small', '2.53'],
    ['too large', '142.25'],
    ['empty', ''],
])('a side that is %s is marked, and the message names the range', async (_, value) => {
    await render({ width: 100, height: 200 });
    expect(message()).toBeUndefined();
    await type('Height', value);
    expect(message()).toBe('Width and height must be 2.54 to 142.24 cm.');
    expect(field('Height').getAttribute('aria-invalid')).toBe('true');
    expect(field('Width').getAttribute('aria-invalid')).toBeNull();
    await leave('Height');
    expect(typed()).toEqual(['10.00', value]);
    expect(message()).toBe('Width and height must be 2.54 to 142.24 cm.');
    await type('Height', '142.24');
    expect(message()).toBeUndefined();
});

test('an emptied side stays an empty field when the page is turned', async () => {
    await render({ width: 100, height: 200 });
    await type('Height', '');
    await leave('Height');
    await click(field('Landscape'));
    expect(typed()).toEqual(['', '10.00']);
});

test('a landscape page stays landscape while a side is empty', async () => {
    await render({ width: 338.67, height: 190.5 });
    await pick('Custom');
    await type('Width', '');
    expect(orientation()).toBe('Landscape');
    await pick('A4 (21.0 cm × 29.7 cm)');
    expect(lastSize()).toEqual({ width: 297, height: 210 });
});

test('a square page takes the orientation picked for it, and the next paper follows it', async () => {
    await render({ width: 200, height: 200 });
    await click(field('Landscape'));
    expect(orientation()).toBe('Landscape');
    expect(lastSize()).toEqual({ width: 200, height: 200 });
    await pick('A4 (21.0 cm × 29.7 cm)');
    expect(lastSize()).toEqual({ width: 297, height: 210 });
});

test('a viewer sees a custom size in fields that take no typing', async () => {
    await render({ width: 100, height: 200 }, true);
    const controls = document.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
        '[role="radio"], [role="combobox"], input[type="number"]',
    );
    expect([...controls].map((control) => control.disabled)).toEqual([true, true, true, true, true]);
});

describe('isPageSizeInRange', () => {
    test.each([
        ['both sides inside', 100, 200, true],
        ['both sides on the bounds', MIN, MAX, true],
        ['bounds a pt conversion moved by a float', 25.4 - 1e-12, 1422.4 + 1e-10, true],
        ['a width under the least', 25.39, 200, false],
        ['a height past the most', 100, 1422.41, false],
        ['a side that is no number', Number.NaN, 200, false],
    ])('%s', (_, width, height, fits) => {
        expect(isPageSizeInRange({ width, height }, MIN, MAX)).toBe(fits);
    });
});
