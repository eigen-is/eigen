// A grid of palette swatches with a check on the current color, for pickers such as text, fill and border
// colors. By default it offers a gray ramp, the palette's 500s, two soft rows and the palette from light to dark; a
// caller may pass its own rows, such as IDENTITY_COLORS.

import { dullColor, softHex } from '@workspace/lib/background';
import type { EigenColor, EigenColorName } from '@workspace/lib/constants/colors';
import {
    EIGEN_ACCENT_COLOR_ROW,
    EIGEN_COLOR_NAMES,
    EIGEN_COLORS,
    eigenColor,
    readableTextColor,
    softFill,
} from '@workspace/lib/constants/colors';
import { cn } from '@workspace/ui/lib/utils';
import { Check, RotateCcw } from 'lucide-react';

type ColorPickerProps = {
    value: string;
    onChange: (color: string) => void;
    colors?: readonly (readonly EigenColor[])[];
    columns?: number;
    resetLabel?: string;
    showReset?: boolean;
    preventFocusLoss?: boolean;
    // Paints each swatch as the soft surface its color makes, such as a card's.
    soft?: boolean;
};

const FAMILY_NAMES = [
    'red',
    'amber',
    'yellow',
    'lime',
    'green',
    'emerald',
    'teal',
    'cyan',
    'sky',
    'blue',
    'indigo',
    'violet',
    'purple',
    'pink',
] as const satisfies readonly EigenColorName[];
const FAMILIES = FAMILY_NAMES.map((name) => EIGEN_COLORS[EIGEN_COLOR_NAMES.indexOf(name)]);
const DEFAULT_COLUMNS = FAMILIES.length;
const GRAY_ROW = Array.from({ length: DEFAULT_COLUMNS }, (_, i) => {
    const b = ((Math.sqrt(i / (DEFAULT_COLUMNS - 1)) * 255) | 0).toString(16).padStart(2, '0');
    return { label: `#${b}${b}${b}`, name: 'Gray', value: `#${b}${b}${b}` };
});
const [ACCENT_ROW, ...STEP_ROWS] = [EIGEN_ACCENT_COLOR_ROW, 3, 4, 6, 8, 10].map((ri) =>
    FAMILIES.map((family) => family[ri]),
);

// A row of colors mixed from each family, named as `soft-red`, as hex over white so a cell can store them.
function mixedRow(row: string, mix: (name: EigenColorName) => string): EigenColor[] {
    return FAMILY_NAMES.map((name, i) => ({ label: `${row}-${name}`, name: FAMILIES[i][0].name, value: mix(name) }));
}

// The fill a card in each color gets, and the calmer one a sheet scale ends in.
const SOFT_ROWS = [mixedRow('soft', (name) => softHex(eigenColor(name, 500))), mixedRow('dull', dullColor)];

export const DEFAULT_COLORS: readonly (readonly EigenColor[])[] = [GRAY_ROW, ACCENT_ROW, ...SOFT_ROWS, ...STEP_ROWS];
// For a color that marks something, such as a calendar or a label, which a soft color would hide.
export const IDENTITY_COLORS: readonly (readonly EigenColor[])[] = [GRAY_ROW, ACCENT_ROW, ...STEP_ROWS];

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
