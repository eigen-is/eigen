import { describe, expect, test } from 'bun:test';
import { EIGEN_ACCENT_COLORS, EIGEN_STICKIES_COLORS, eigenColor } from '@workspace/lib/constants/colors';
import { colorSurface } from '../../lib/color-surface';

describe('colorSurface', () => {
    test("fills with the soft tone's color mixed over the background, in theme text", () => {
        const { className, style } = colorSurface(eigenColor('blue', 100));
        expect(className.split(' ')).toEqual(expect.arrayContaining(['bg-(--surface-bg)', 'text-card-foreground']));
        expect(style['--surface-bg']).toBe(`color-mix(in oklab, ${eigenColor('blue', 500)} 14%, var(--background))`);
        expect(style['--surface-indicator']).toBe(eigenColor('blue', 500));
    });

    test('every color a person picks keeps its own stripe, and a pale step, such as a card, stripes in its 500', () => {
        for (const step of [300, 400, 500, 600, 800] as const) {
            expect(colorSurface(eigenColor('blue', step)).style['--surface-indicator']).toBe(eigenColor('blue', step));
        }
        for (const { value } of EIGEN_ACCENT_COLORS) {
            expect(colorSurface(value).style['--surface-indicator']).toBe(value);
        }
        for (const step of [50, 100, 200] as const) {
            expect(colorSurface(eigenColor('blue', step)).style['--surface-indicator']).toBe(eigenColor('blue', 500));
        }
    });

    test('a card and a calendar event of one family are one color', () => {
        for (const [index, { value }] of EIGEN_STICKIES_COLORS[0].entries()) {
            const accent = EIGEN_ACCENT_COLORS[2 * index + 1].value;
            expect(colorSurface(value).style).toEqual(colorSurface(accent).style);
        }
    });

    test('a 2px stripe is halfway from the fill to the color, in dark mode the color itself', () => {
        expect(colorSurface('#123456').className.split(' ')).toEqual(
            expect.arrayContaining([
                'shadow-[inset_2px_0_0_0_color-mix(in_oklab,var(--surface-indicator),var(--surface-bg))]',
                'dark:shadow-[inset_2px_0_0_0_var(--surface-indicator)]',
            ]),
        );
    });

    test("a user's own hex is its own stripe, and a dashed edge a caller adds takes the same color", () => {
        const { className, style } = colorSurface('#123456');
        expect(style['--surface-indicator']).toBe('#123456');
        expect(className.split(' ')).toContain('border-(--surface-indicator)');
    });
});
