// shadcn's Button, in the variants and sizes every app shares. It is a plain button unless the caller says otherwise,
// so inside a form only a Button with type="submit" submits it. A pending one, such as a form's Save while it saves,
// ignores a click, and shows a spinner before its label once the wait takes long enough to notice. asChild renders the
// button's look on its child instead, such as a link, and puts no button type or spinner on it.

import { EigenLoader } from '@workspace/ui/components/braket/eigen-loader';
import { cn } from '@workspace/ui/lib/utils';
import type { VariantProps } from 'class-variance-authority';
import { cva } from 'class-variance-authority';
import { Slot } from 'radix-ui';
import type * as React from 'react';

const buttonVariants = cva(
    "inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap transition-all outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-busy:pointer-events-none aria-busy:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
    {
        variants: {
            variant: {
                default: 'bg-primary text-primary-foreground hover:bg-primary/90',
                destructive:
                    'bg-destructive text-white hover:bg-destructive/90 focus-visible:ring-destructive/20 dark:bg-destructive/60 dark:focus-visible:ring-destructive/40',
                outline:
                    'border bg-background shadow-xs hover:bg-accent hover:text-accent-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50',
                secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/80',
                ghost: 'hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50',
                link: 'text-primary underline-offset-4 hover:underline',
            },
            size: {
                default: 'h-9 px-4 py-2 has-[>svg]:px-3',
                xs: "h-6 gap-1 rounded-md px-2 text-xs has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
                sm: 'h-8 gap-1.5 rounded-md px-3 has-[>svg]:px-2.5',
                icon: 'size-9',
                'icon-xs': "size-6 rounded-md [&_svg:not([class*='size-'])]:size-3",
                'icon-sm': 'size-8',
            },
        },
        defaultVariants: {
            variant: 'default',
            size: 'default',
        },
    },
);

function Button({
    className,
    variant = 'default',
    size = 'default',
    asChild = false,
    type = asChild ? undefined : 'button',
    pending = false,
    onClick,
    children,
    ...props
}: React.ComponentProps<'button'> &
    VariantProps<typeof buttonVariants> & {
        asChild?: boolean;
        pending?: boolean;
    }) {
    const Comp = asChild ? Slot.Root : 'button';
    // Slot takes one child and the spinner would make two, so a Button with asChild ignores pending.
    const busy = pending && !asChild;

    return (
        <Comp
            data-slot="button"
            data-variant={variant}
            data-size={size}
            className={cn(buttonVariants({ variant, size, className }))}
            type={type}
            // Not disabled, which would drop the focus to the page. The prevented click submits no form.
            aria-disabled={busy || undefined}
            aria-busy={busy || undefined}
            onClick={busy ? (event) => event.preventDefault() : onClick}
            {...props}
        >
            {busy ? (
                <>
                    {/* Not the button's own child, whose padding is less with an icon, so it doesn't shrink before the
                        spinner shows. */}
                    <span className="contents">
                        <EigenLoader className="eigen-late text-current" />
                    </span>
                    {children}
                </>
            ) : (
                children
            )}
        </Comp>
    );
}

export { Button, buttonVariants };
