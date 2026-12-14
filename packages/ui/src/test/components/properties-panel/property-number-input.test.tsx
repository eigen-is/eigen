// A property number field shows its value at its step's decimals, or the value's own up to two, rounding the decimal
// the value was written as. While focused it shows what was typed, and Enter, Esc or leaving shows the stored value
// again. The text field does the same.
import { afterEach, describe, expect, test } from 'bun:test';
import type { ReactElement } from 'react';
import { type } from '../../form-contract';
import { installHappyDom } from '../../happy-dom';

installHappyDom();

const { act, createElement, useState } = await import('react');
const { createRoot } = await import('react-dom/client');
const { numberAtStep, PropertyNumberInput } = await import(
    '../../../components/properties-panel/property-number-input'
);
const { PropertyTextInput } = await import('../../../components/properties-panel/property-text-input');

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

async function render(value: number, step?: number) {
    const writes: number[] = [];
    const input = await mount(
        createElement(PropertyNumberInput, { value, step, onChange: (v: number) => writes.push(v) }),
    );
    return { input, writes };
}

async function mount(field: ReactElement): Promise<HTMLInputElement> {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(field));
    cleanup = async () => {
        await act(async () => root.unmount());
        container.remove();
    };
    const input = container.querySelector('input');
    if (!input) throw new Error('the field rendered no input');
    return input;
}

async function shown(value: number, step: number): Promise<string> {
    const { input } = await render(value, step);
    await cleanup?.();
    cleanup = undefined;
    return input.value;
}

test("a field shows its step's decimals at least: 16 at a step of 0.01 is 16.00, 3 at a step of 1 is 3", async () => {
    expect(await shown(16, 0.01)).toBe('16.00');
    expect(await shown(3, 1)).toBe('3');
    expect(await shown(1.5, 0.5)).toBe('1.5');
});

test("a field shows the value's own decimals up to two, past a coarser step", async () => {
    expect(await shown(2.67, 1)).toBe('2.67');
    expect(await shown(2.6666666666666665, 1)).toBe('2.67');
    expect(await shown(120.37, 1)).toBe('120.37');
});

test('a field rounds the decimal the value was written as, not its binary neighbour', async () => {
    // 1.15 is stored as 1.1499…, which toFixed(1) shows as 1.1; 2.675 as 2.6749…, which toFixed(2) shows as 2.67.
    expect(await shown(1.15, 0.1)).toBe('1.15');
    expect(await shown(2.675, 1)).toBe('2.68');
    // 1.005 * 100 is 100.4999…, so rounding by multiplying shows 1.
    expect(await shown(1.005, 1)).toBe('1.01');
    expect(await shown(0.1 + 0.2, 0.1)).toBe('0.3');
    expect(await shown(-2.675, 1)).toBe('-2.68');
});

test('numberAtStep is the text every number field shows, such as the Docs cm fields at a step of 0.01', () => {
    expect(numberAtStep(8, 0.01)).toBe('8.00');
    expect(numberAtStep(2.54, 0.01)).toBe('2.54');
    expect(numberAtStep(1.005, 0.01)).toBe('1.01');
    expect(numberAtStep(2.6666666666666665, 1)).toBe('2.67');
});

test('a field without a step shows its value as it is', async () => {
    expect((await render(120.37)).input.value).toBe('120.37');
});

test('while focused the field shows what was typed, and leaving it shows the step again', async () => {
    const { input, writes } = await render(16, 0.01);
    await act(async () => {
        input.focus();
    });
    await type(input, '16.5');
    expect(input.value).toBe('16.5');
    expect(writes).toEqual([16.5]);
    await act(async () => {
        input.blur();
    });
    // The parent never stored the write, so the field shows the value it still holds.
    expect(input.value).toBe('16.00');
});

// The hosts store what is typed as it is typed: a width of 1 at least, a title without the spaces around it.
function WidthHost() {
    const [width, setWidth] = useState(200);
    return createElement(PropertyNumberInput, { value: width, onChange: setWidth, min: 1, max: 500, step: 1 });
}
function TitleHost() {
    const [title, setTitle] = useState('Sales');
    return createElement(PropertyTextInput, { value: title, onChange: (next: string) => setTitle(next.trim()) });
}

const press = (input: HTMLInputElement, key: string) =>
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

describe.each([
    ['Enter', (input: HTMLInputElement) => press(input, 'Enter')],
    ['Esc', (input: HTMLInputElement) => press(input, 'Escape')],
    ['leaving', (input: HTMLInputElement) => input.blur()],
] as const)('%s shows what is stored', (_name, finish) => {
    test.each([
        ['0', '1'],
        ['900', '500'],
        ['50', '50'],
        ['', '200'],
    ])('a width typed as "%s" reads %s', async (typed, stored) => {
        const input = await mount(createElement(WidthHost));
        await act(async () => input.focus());
        await type(input, typed);
        expect(input.value).toBe(typed);
        await act(async () => finish(input));
        expect(input.value).toBe(stored);
    });

    test('a title typed with a space after it reads without it', async () => {
        const input = await mount(createElement(TitleHost));
        await act(async () => input.focus());
        await type(input, 'Profit ');
        expect(input.value).toBe('Profit ');
        await act(async () => finish(input));
        expect(input.value).toBe('Profit');
    });
});
