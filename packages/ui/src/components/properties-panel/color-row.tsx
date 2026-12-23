// A properties panel's row with a color, such as a shape's stroke or a chart's series: a select-shaped trigger, a swatch
// with its hex, or None or a dash, that opens the shared color picker. The row's label also names the trigger for a
// screen reader, which hears the color as its description.

import { isTransparentColor, TRANSPARENT_COLOR } from '@workspace/lib/vector';
import { ColorPicker } from '@workspace/ui/components/media/color-picker';
import { Popover, PopoverContent, PopoverTrigger } from '@workspace/ui/components/popover';
import { CHECKERBOARD_STYLE, cn } from '@workspace/ui/lib/utils';
import { Ban } from 'lucide-react';
import { useState } from 'react';
import type { MergedValue } from './merged-value';
import { isMixed } from './merged-value';
import { PropertyRow, usePropertyRowName } from './properties-panel';

type ColorButtonProps = {
    value: MergedValue<string>;
    onChange: (color: string) => void;
    // Offer a None swatch, which writes the transparent token. An arrow, which is all stroke, must not.
    allowNone?: boolean;
    noneLabel?: string;
    // For a color whose default follows a palette, such as a chart series': value is then the color it draws in.
    automatic?: { active: boolean; onReset: () => void };
};

function ColorButton({ value, onChange, allowNone, noneLabel = 'None', automatic }: ColorButtonProps) {
    const name = usePropertyRowName();
    const [open, setOpen] = useState(false);
    const mixed = isMixed(value);
    const none = !mixed && (!value || isTransparentColor(value));
    const displayColor = mixed || none ? undefined : value;
    const shown = mixed ? '—' : none ? noneLabel : automatic?.active ? 'Automatic' : value;
    // The picker's reset row picks ''.
    const pick = (color: string) => {
        if (color === '' && automatic) automatic.onReset();
        else onChange(color);
        setOpen(false);
    };

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    aria-label={name}
                    aria-description={shown}
                    className="flex h-7 w-full items-center gap-2 rounded-md border border-input bg-transparent px-2 text-xs shadow-xs hover:bg-accent"
                >
                    <div
                        className="h-4 w-4 shrink-0 rounded-sm border border-border"
                        style={displayColor ? { backgroundColor: displayColor } : none ? CHECKERBOARD_STYLE : undefined}
                    />
                    <span className="truncate text-muted-foreground">{shown}</span>
                </button>
            </PopoverTrigger>
            <PopoverContent side="left" align="start" className="w-auto">
                <div className="flex flex-col gap-2">
                    {allowNone && (
                        <button
                            type="button"
                            className={cn(
                                'flex items-center gap-2 px-2 py-1.5 -mx-1 rounded-md text-sm hover:bg-accent',
                                none && 'bg-accent',
                            )}
                            onClick={() => pick(TRANSPARENT_COLOR)}
                            onMouseDown={(e) => e.preventDefault()}
                        >
                            <Ban className="h-4 w-4" />
                            <span>{noneLabel}</span>
                        </button>
                    )}
                    {/* An automatic color marks no swatch, so a click on the palette color it draws in is a visible
                        pick. */}
                    <ColorPicker
                        value={automatic?.active ? '' : (displayColor ?? '')}
                        onChange={pick}
                        showReset={automatic !== undefined && !automatic.active}
                        resetLabel="Automatic"
                    />
                </div>
            </PopoverContent>
        </Popover>
    );
}

type ColorRowProps = ColorButtonProps & {
    label: string;
    // For a label that reads only beside its neighbors, e.g. "Margin: Color".
    'aria-label'?: string;
};

export function ColorRow({ label, 'aria-label': ariaLabel, ...button }: ColorRowProps) {
    return (
        <PropertyRow label={label} aria-label={ariaLabel}>
            <ColorButton {...button} />
        </PropertyRow>
    );
}
