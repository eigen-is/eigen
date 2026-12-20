// A color submenu's swatches are its menu items, named by their color, the picked one checked, and a pick hands the
// color on.
import { afterEach, expect, mock, test } from 'bun:test';
import { eigenColor } from '@workspace/lib/constants/colors';
import { installHappyDom } from '../../happy-dom';
import { openSubmenu, renderOpenMenu } from '../../menu-rows';

installHappyDom();

const { act, createElement } = await import('react');
const { ColorPickerMenuItem } = await import('../../../components/media/color-picker-menu-item');

let unmount = async () => {};
afterEach(() => unmount());

const swatches = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"][title]')];

test('each swatch is a menu item named by its color, and only the picked one holds a check', async () => {
    const onChange = mock((_color: string) => {});
    ({ unmount } = await renderOpenMenu(
        createElement(ColorPickerMenuItem, { label: 'Fill color', value: eigenColor('red', 500), onChange }),
    ));
    await openSubmenu('Fill color');
    const checked = swatches().filter((swatch) => swatch.querySelector('svg'));
    expect(checked.map((swatch) => swatch.title)).toEqual(['red-500']);
    expect(swatches().map((swatch) => swatch.title)).toContain('dull-yellow');

    await act(async () =>
        swatches()
            .find((swatch) => swatch.title === 'dull-yellow')
            ?.click(),
    );
    expect(onChange.mock.calls).toEqual([['#fff7cd']]);
});
