// A select over a list of options hands back the option's own value, a number as a number, so no caller converts one.
import { afterEach, expect, mock, test } from 'bun:test';
import { installHappyDom } from '../happy-dom';
import { renderInDocument } from '../render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const { OptionSelect } = await import('../../components/option-select');

const OPTIONS = [
    { value: 0, label: 'Midnight' },
    { value: 6, label: 'Morning' },
    { value: 12, label: 'Noon', disabled: true },
];

let unmount = async () => {};
afterEach(() => unmount());

const onChange = mock((_value: number) => {});
async function open(value: number | undefined) {
    onChange.mockClear();
    ({ unmount } = await renderInDocument(
        createElement(OptionSelect<number>, {
            'aria-label': 'Hour',
            value,
            onChange,
            options: OPTIONS,
            placeholder: 'Pick one',
        }),
    ));
    const select = document.querySelector<HTMLElement>('[role="combobox"][aria-label="Hour"]');
    if (!select) throw new Error('no select named Hour');
    const shown = select.textContent;
    await act(async () => select.click());
    return { shown, options: [...document.querySelectorAll<HTMLElement>('[role="option"]')] };
}

test('a pick hands back the number, and 0 is a value, not a missing one', async () => {
    const { shown, options } = await open(0);
    expect(shown).toBe('Midnight');
    expect(options.map((option) => [option.textContent, option.getAttribute('aria-disabled')])).toEqual([
        ['Midnight', null],
        ['Morning', null],
        ['Noon', 'true'],
    ]);
    await act(async () => {
        options[1].dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        options[1].click();
    });
    expect(onChange.mock.calls[0]).toEqual([6]);
});

test('Cmd+Enter in the open list picks nothing and leaves it open, and Enter picks', async () => {
    const { options } = await open(0);
    const enter = (init: KeyboardEventInit) =>
        act(async () => {
            options[1].dispatchEvent(
                new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }),
            );
        });
    await enter({ metaKey: true });
    await enter({ ctrlKey: true });
    expect(onChange).not.toHaveBeenCalled();
    expect(document.querySelector('[role="listbox"]')?.getAttribute('data-state')).toBe('open');
    await enter({});
    expect(onChange.mock.calls[0]).toEqual([6]);
});

test('no value shows the placeholder', async () => {
    expect((await open(undefined)).shown).toBe('Pick one');
});
