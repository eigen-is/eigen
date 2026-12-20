// The color picker's default grid: its soft row is a card's fill and its dull row a calmer color, each swatch named
// by its row and family.
import { expect, test } from 'bun:test';
import { dullHex, softHex } from '@workspace/lib/background';
import { eigenColor } from '@workspace/lib/constants/colors';
import { DEFAULT_COLORS } from '../../../components/media/color-picker';

const swatch = (label: string) => DEFAULT_COLORS.flat().find((color) => color.label === label);

test('the soft and dull swatches are named by their row and family, not by a hex', () => {
    expect(swatch('soft-red')).toEqual({ label: 'soft-red', name: 'Red', value: softHex(eigenColor('red', 500)) });
    expect(swatch('dull-red')).toEqual({ label: 'dull-red', name: 'Red', value: dullHex(eigenColor('red', 600)) });
});

test("the dull yellow is the 300's, as the 600's is tan", () => {
    expect(swatch('dull-yellow')?.value).toBe(dullHex(eigenColor('yellow', 300)));
});
