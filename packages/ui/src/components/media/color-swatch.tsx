// One round swatch in a grid of colors, such as ColorPicker's, a color submenu's and the comment color filter's. It
// shows a color with a ring and a check when it is the one picked. It is a button, or with asChild it draws on its
// child instead, such as a menu item, so the grids look alike whatever element each swatch is.

import { cn } from '@workspace/ui/lib/utils';
import { Check } from 'lucide-react';
import { Slot } from 'radix-ui';
import type { ComponentProps } from 'react';

type ColorSwatchProps = ComponentProps<'button'> & {
    // The CSS color shown, which may differ from the color picked, such as a card's soft fill.
    fill: string;
    selected: boolean;
    // The text color when left out.
    checkColor?: string;
    asChild?: boolean;
};

export function ColorSwatch({
    fill,
    selected,
    checkColor,
    asChild = false,
    type = asChild ? undefined : 'button',
    className,
    style,
    children,
    ...props
}: ColorSwatchProps) {
    const Comp = asChild ? Slot.Root : 'button';
    return (
        <Comp
            type={type}
            className={cn(
                'flex size-4 shrink-0 items-center justify-center rounded-full border border-border/50 p-0 transition-transform hover:scale-125 focus-visible:scale-125 pointer-coarse:size-5',
                selected && 'ring-2 ring-ring ring-offset-1',
                className,
            )}
            style={{ ...style, backgroundColor: fill }}
            {...props}
        >
            <Slot.Slottable>{children}</Slot.Slottable>
            {/* A menu item sizes a bare svg itself, so the check names its size. */}
            {selected && <Check className="size-2" style={{ color: checkColor }} />}
        </Comp>
    );
}

export type { ColorSwatchProps };
