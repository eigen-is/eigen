// shadcn's Select on Radix: a dropdown that picks one value from a list, such as a calendar's view or an event's
// repeat rule. Cmd or Ctrl+Enter belongs to the form or the page around it, so it opens no list and picks nothing.
// A list a pointer opened gives the focus back to what had it. One the keyboard opened, or one in a form, gives it to
// the trigger.
// Text that can be long goes in a span, so the closed select ends it in an ellipsis, beside an icon too.

import { FocusOriginContext, focusOrigin, returnFocusTo } from '@workspace/ui/hooks/use-focus-return';
import { cn } from '@workspace/ui/lib/utils';
import { CheckIcon, ChevronDownIcon, ChevronUpIcon } from 'lucide-react';
import { Select as SelectPrimitive } from 'radix-ui';
import type * as React from 'react';
import { useContext, useRef } from 'react';

function Select({ ...props }: React.ComponentProps<typeof SelectPrimitive.Root>) {
    return (
        <FocusOriginContext.Provider value={useRef(undefined)}>
            <SelectPrimitive.Root data-slot="select" {...props} />
        </FocusOriginContext.Provider>
    );
}

function SelectGroup({ ...props }: React.ComponentProps<typeof SelectPrimitive.Group>) {
    return <SelectPrimitive.Group data-slot="select-group" {...props} />;
}

function SelectValue({ ...props }: React.ComponentProps<typeof SelectPrimitive.Value>) {
    return <SelectPrimitive.Value data-slot="select-value" {...props} />;
}

// Radix skips its own Enter, which opens the list or picks from it, once the key is prevented.
function preventModEnter(event: React.KeyboardEvent): void {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) event.preventDefault();
}

function SelectTrigger({
    className,
    size = 'default',
    children,
    onPointerDown,
    onKeyDown,
    ...props
}: React.ComponentProps<typeof SelectPrimitive.Trigger> & {
    size?: 'xs' | 'sm' | 'default';
}) {
    const origin = useContext(FocusOriginContext);
    return (
        <SelectPrimitive.Trigger
            data-slot="select-trigger"
            data-size={size}
            onPointerDown={(event) => {
                const trigger = event.currentTarget;
                // A form hears Cmd+Enter only while the focus is inside it, so a select in a form keeps the focus.
                origin.current = trigger.form ? { target: trigger, ring: false } : focusOrigin();
                onPointerDown?.(event);
            }}
            onKeyDown={(event) => {
                origin.current = { target: event.currentTarget, ring: true };
                onKeyDown?.(event);
                preventModEnter(event);
            }}
            className={cn(
                "flex w-fit items-center justify-between gap-2 rounded-md border border-input bg-transparent px-3 py-2 text-sm whitespace-nowrap shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 data-[placeholder]:text-muted-foreground data-[size=default]:h-9 data-[size=sm]:h-8 data-[size=xs]:h-7 data-[size=xs]:py-0 data-[size=xs]:text-xs *:data-[slot=select-value]:flex *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-2 *:data-[slot=select-value]:overflow-hidden [&_[data-slot=select-value]>span]:truncate dark:bg-input/30 dark:hover:bg-input/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground",
                className,
            )}
            {...props}
        >
            {children}
            <SelectPrimitive.Icon asChild>
                <ChevronDownIcon className="size-4 opacity-50" />
            </SelectPrimitive.Icon>
        </SelectPrimitive.Trigger>
    );
}

function SelectContent({ children }: { children: React.ReactNode }) {
    const origin = useContext(FocusOriginContext);
    return (
        <SelectPrimitive.Portal>
            <SelectPrimitive.Content
                data-slot="select-content"
                onKeyDown={(event) => {
                    // The row has picked by now. The rest of the key press goes to what has the focus, and in a dialog
                    // the pick opened it would submit the form.
                    if (event.key === 'Enter') event.preventDefault();
                }}
                onCloseAutoFocus={(event) => {
                    if (!origin.current) return;
                    event.preventDefault();
                    returnFocusTo(origin.current.target, origin.current.ring);
                    origin.current = undefined;
                }}
                className="relative z-50 min-w-[8rem] overflow-x-hidden overflow-y-auto rounded-md border bg-popover text-popover-foreground shadow-md data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
            >
                <SelectScrollUpButton />
                <SelectPrimitive.Viewport className="p-1">{children}</SelectPrimitive.Viewport>
                <SelectScrollDownButton />
            </SelectPrimitive.Content>
        </SelectPrimitive.Portal>
    );
}

function SelectLabel({ className, ...props }: React.ComponentProps<typeof SelectPrimitive.Label>) {
    return (
        <SelectPrimitive.Label
            data-slot="select-label"
            className={cn('px-2 py-1.5 text-xs text-muted-foreground', className)}
            {...props}
        />
    );
}

function SelectItem({
    className,
    children,
    variant = 'default',
    onKeyDown,
    ...props
}: React.ComponentProps<typeof SelectPrimitive.Item> & { variant?: 'default' | 'destructive' }) {
    return (
        <SelectPrimitive.Item
            data-slot="select-item"
            data-variant={variant}
            onKeyDown={(event) => {
                onKeyDown?.(event);
                preventModEnter(event);
            }}
            className={cn(
                "data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:bg-destructive/10 dark:data-[variant=destructive]:focus:bg-destructive/20 data-[variant=destructive]:focus:text-destructive relative flex w-full cursor-default items-center gap-2 rounded-sm py-1.5 pr-8 pl-2 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground *:[span]:last:flex *:[span]:last:items-center *:[span]:last:gap-2",
                className,
            )}
            {...props}
        >
            <span
                data-slot="select-item-indicator"
                className="absolute right-2 flex size-3.5 items-center justify-center"
            >
                <SelectPrimitive.ItemIndicator>
                    <CheckIcon className="size-4" />
                </SelectPrimitive.ItemIndicator>
            </span>
            <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
        </SelectPrimitive.Item>
    );
}

function SelectSeparator({ className, ...props }: React.ComponentProps<typeof SelectPrimitive.Separator>) {
    return (
        <SelectPrimitive.Separator
            data-slot="select-separator"
            className={cn('pointer-events-none -mx-1 my-1 h-px bg-border', className)}
            {...props}
        />
    );
}

function SelectScrollUpButton({ className, ...props }: React.ComponentProps<typeof SelectPrimitive.ScrollUpButton>) {
    return (
        <SelectPrimitive.ScrollUpButton
            data-slot="select-scroll-up-button"
            className={cn('flex cursor-default items-center justify-center py-1', className)}
            {...props}
        >
            <ChevronUpIcon className="size-4" />
        </SelectPrimitive.ScrollUpButton>
    );
}

function SelectScrollDownButton({
    className,
    ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollDownButton>) {
    return (
        <SelectPrimitive.ScrollDownButton
            data-slot="select-scroll-down-button"
            className={cn('flex cursor-default items-center justify-center py-1', className)}
            {...props}
        >
            <ChevronDownIcon className="size-4" />
        </SelectPrimitive.ScrollDownButton>
    );
}

export { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue };
