// A grid of palette swatches with a check on the current color, for pickers such as text, fill and border
// colors. By default it offers a gray ramp, the palette's 500s, two soft rows and the palette from light to dark; a
// caller may pass its own rows, such as IDENTITY_COLORS.

import { dullHex, softHex } from '@workspace/lib/background';
import type { EigenColor } from '@workspace/lib/constants/colors';
import { EIGEN_ACCENT_COLOR_ROW, EIGEN_COLORS, readableTextColor, softFill } from '@workspace/lib/constants/colors';
import { cn } from '@workspace/ui/lib/utils';
import { Check, RotateCcw } from 'lucide-react';

type ColorPickerProps = {
    value: string;
    onChange: (color: string) => void;
    colors?: EigenColor[][];
    columns?: number;
    resetLabel?: string;
    showReset?: boolean;
    preventFocusLoss?: boolean;
    // Paints each swatch as the soft surface its color makes, such as a card's.
    soft?: boolean;
};

// The step a dull swatch mixes from, the 600.
const DULL_SOURCE_ROW = 6;
const FAMILIES = [0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15].map((ci) => EIGEN_COLORS[ci]);
const DEFAULT_COLUMNS = FAMILIES.length;
const GRAY_ROW = Array.from({ length: DEFAULT_COLUMNS }, (_, i) => {
    const b = ((Math.sqrt(i / (DEFAULT_COLUMNS - 1)) * 255) | 0).toString(16).padStart(2, '0');
    return { label: `#${b}${b}${b}`, name: 'Gray', value: `#${b}${b}${b}` };
});
const [ACCENT_ROW, ...STEP_ROWS] = [EIGEN_ACCENT_COLOR_ROW, 3, 4, 6, 8, 10].map((ri) =>
    FAMILIES.map((family) => family[ri]),
);

// The fill a card in each color gets, and the dull one from the 600, as hex over white so a cell can store it.
const SOFT_ROWS = [
    (family: EigenColor[]) => softHex(family[EIGEN_ACCENT_COLOR_ROW].value),
    (family: EigenColor[]) => dullHex(family[DULL_SOURCE_ROW].value),
].map((mix) =>
    FAMILIES.map((family) => {
        const value = mix(family);
        return { label: value, name: family[0].name, value };
    }),
);

export const DEFAULT_COLORS = [GRAY_ROW, ACCENT_ROW, ...SOFT_ROWS, ...STEP_ROWS];
// For a color that marks something, such as a calendar or a label, which a soft color would hide.
export const IDENTITY_COLORS = [GRAY_ROW, ACCENT_ROW, ...STEP_ROWS];

export function ColorPicker({
    value,
    onChange,
    colors = DEFAULT_COLORS,
    columns = DEFAULT_COLUMNS,
    resetLabel = 'Reset',
    showReset = true,
    preventFocusLoss,
    soft,
}: ColorPickerProps) {
    const normalizedValue = value.toLowerCase();

    const handleClick = (color: string, e: React.MouseEvent) => {
        if (preventFocusLoss) e.preventDefault();
        onChange(color);
    };

    const stopFocus = (e: React.MouseEvent) => e.preventDefault();

    return (
        <div className="flex flex-col gap-2">
            {showReset && (
                <button
                    type="button"
                    className="flex items-center gap-2 px-2 py-1.5 -mx-1 rounded-md text-sm hover:bg-accent"
                    title={resetLabel}
                    onClick={(e) => handleClick('', e)}
                    onMouseDown={stopFocus}
                >
                    <RotateCcw className="h-4 w-4" />
                    <span>{resetLabel}</span>
                </button>
            )}
            {colors.map((row, rowIdx) => (
                <div key={rowIdx} className="grid gap-1" style={{ gridTemplateColumns: `repeat(${columns}, 1fr)` }}>
                    {row.map((color) => (
                        <button
                            key={color.value}
                            type="button"
                            title={color.label}
                            className={cn(
                                'h-4 w-4 rounded-full border border-border/50 transition-transform hover:scale-125 flex items-center justify-center',
                                normalizedValue === color.value.toLowerCase() && 'ring-2 ring-ring ring-offset-1',
                            )}
                            style={{ backgroundColor: soft ? softFill(color.value) : color.value }}
                            onClick={(e) => handleClick(color.value, e)}
                            onMouseDown={stopFocus}
                        >
                            {normalizedValue === color.value.toLowerCase() && (
                                <Check
                                    className="h-2 w-2"
                                    style={{ color: soft ? undefined : readableTextColor(color.value) }}
                                />
                            )}
                        </button>
                    ))}
                </div>
            ))}
        </div>
    );
}

export type { ColorPickerProps };
