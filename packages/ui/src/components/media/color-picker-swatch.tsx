// A square swatch of the current color that opens a ColorPicker in a popover, for a dialog that picks one color, such
// as a label's, where a smaller one sits inside the name field. It owns its open state and closes after a pick, so a
// caller wires `value` and `onChange`, and rows of its own, such as a label's identity colors. An optional color, such
// as a cell's fill, may be none. A toolbar uses ColorPickerButton instead.

import type { EigenColor } from '@workspace/lib/constants/colors';
import { Popover, PopoverContent, PopoverTrigger } from '@workspace/ui/components/popover';
import { CHECKERBOARD_STYLE, cn } from '@workspace/ui/lib/utils';
import { useState } from 'react';
import { ColorPicker } from './color-picker';

type ColorPickerSwatchProps = {
    value: string;
    onChange: (color: string) => void;
    // Offers None, which picks ''.
    allowNone?: boolean;
    // Rows other than the default grid, such as IDENTITY_COLORS.
    colors?: readonly (readonly EigenColor[])[];
    className?: string;
    'aria-label'?: string;
};

export function ColorPickerSwatch({
    value,
    onChange,
    allowNone = false,
    colors,
    className,
    'aria-label': label = 'Color',
}: ColorPickerSwatchProps) {
    const [open, setOpen] = useState(false);

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    aria-label={label}
                    className={cn('size-9 shrink-0 rounded-md border border-input', className)}
                    style={value ? { backgroundColor: value } : CHECKERBOARD_STYLE}
                />
            </PopoverTrigger>
            <PopoverContent className="w-auto p-3" align="start">
                <ColorPicker
                    value={value}
                    colors={colors}
                    onChange={(color) => {
                        onChange(color);
                        setOpen(false);
                    }}
                    showReset={allowNone}
                    resetLabel="None"
                />
            </PopoverContent>
        </Popover>
    );
}

export type { ColorPickerSwatchProps };
