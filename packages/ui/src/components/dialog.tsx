// The shared modal dialog, built on Radix: the overlay, the content box with its corner X, and the header, title,
// description and footer parts that dialogs across the apps put inside it. The footer is one row at every width, tools
// at the left and buttons at the right, and a wide dialog's keeps a line above it and stays in view while the body
// scrolls. Radix stacks the open layers, so Escape and a click outside close only the top one. A closing dialog gives
// the focus back to what had it as it opened.

import { Button } from '@workspace/ui/components/button';
import { useFocusReturn } from '@workspace/ui/hooks/use-focus-return';
import { cn } from '@workspace/ui/lib/utils';
import { XIcon } from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import type * as React from 'react';
import { useCallback, useRef } from 'react';

function Dialog({ ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) {
    return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogPortal({ ...props }: React.ComponentProps<typeof DialogPrimitive.Portal>) {
    return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogOverlay({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
    return (
        <DialogPrimitive.Overlay
            data-slot="dialog-overlay"
            className={cn(
                'fixed inset-0 z-50 bg-black/50 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0',
                className,
            )}
            {...props}
        />
    );
}

// Two widths: wide unless the dialog is small and has nothing to type in, such as a confirm. A dialog with a lot of
// content, such as a card or a file picker, is wide. A wide dialog's footer brings its own bottom padding.
type DialogSize = 'sm' | 'lg';

const dialogSizeMap: Record<DialogSize, string> = {
    sm: 'app-dialog-sm',
    lg: 'app-dialog-lg has-[[data-slot=dialog-footer]]:pb-0',
};

// A field that closes something of its own on Escape, such as a combobox with its list open. Radix hears Escape on the
// document first, so the dialog leaves the key alone. cmdk's input is always expanded, because its list is the dialog.
const OWNS_ESCAPE = '[role="combobox"][aria-expanded="true"]:not([cmdk-input]), [data-owns-escape]';

type DialogContentProps = React.ComponentProps<typeof DialogPrimitive.Content> & {
    showCloseButton?: boolean;
    size?: DialogSize;
    // Skips the closing fade, which holds the focus until it ends, so what the user types next would be lost.
    closesAtOnce?: boolean;
};

function DialogContent({ closesAtOnce, className, ...props }: DialogContentProps) {
    // Radix removes a closed element that is not displayed without waiting for its animation.
    const closedClass = closesAtOnce ? 'data-[state=closed]:hidden' : undefined;
    return (
        <DialogPortal>
            <DialogOverlay className={closedClass} />
            <OpenDialogContent className={cn(closedClass, className)} {...props} />
        </DialogPortal>
    );
}

// The portal mounts this as the dialog opens and keeps it through a closing animation, so useFocusReturn sees
// what had the focus as it opens.
function OpenDialogContent({
    className,
    children,
    showCloseButton = true,
    size = 'lg',
    onEscapeKeyDown,
    onCloseAutoFocus,
    ref,
    ...props
}: Omit<DialogContentProps, 'closesAtOnce'>) {
    const contentRef = useRef<HTMLDivElement>(null);
    const returnFocus = useFocusReturn(contentRef, onCloseAutoFocus);
    // The caller's ref, such as a measure for the sheet's range picker, gets the content element as well.
    const composedRef = useCallback(
        (node: HTMLDivElement | null) => {
            contentRef.current = node;
            if (typeof ref === 'function') ref(node);
            else if (ref) ref.current = node;
        },
        [ref],
    );
    return (
        <DialogPrimitive.Content
            ref={composedRef}
            data-slot="dialog-content"
            data-size={size}
            className={cn(
                // The one column may shrink below its content, or a long title would push the footer's buttons out.
                'app-dialog group/dialog fixed top-[50%] left-[50%] z-50 grid grid-cols-1 w-full max-h-[calc(100vh-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 overflow-y-auto border bg-background duration-200 outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
                dialogSizeMap[size],
                className,
            )}
            onEscapeKeyDown={(e) => {
                if (e.target instanceof Element && e.target.matches(OWNS_ESCAPE)) e.preventDefault();
                onEscapeKeyDown?.(e);
            }}
            onCloseAutoFocus={returnFocus}
            {...props}
        >
            {children}
            {showCloseButton && (
                <DialogPrimitive.Close
                    data-slot="dialog-close"
                    className="absolute top-4 right-4 rounded-xs opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none data-[state=open]:bg-accent data-[state=open]:text-muted-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
                >
                    <XIcon />
                    <span className="sr-only">Close</span>
                </DialogPrimitive.Close>
            )}
        </DialogPrimitive.Content>
    );
}

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
    return <div data-slot="dialog-header" className={cn('flex flex-col gap-2', className)} {...props} />;
}

function DialogFooter({
    className,
    start,
    showCloseButton = false,
    children,
    ...props
}: React.ComponentProps<'div'> & {
    // Tools about the item at the left, such as attach or delete.
    start?: React.ReactNode;
    showCloseButton?: boolean;
}) {
    return (
        <div
            data-slot="dialog-footer"
            className={cn(
                // A row too wide for the box moves the right-hand buttons to the next line as one group. Text buttons
                // are at least 80px wide, and icon buttons stay square.
                'flex flex-wrap items-center gap-2 [&_[data-slot=button]:not([data-size^=icon])]:min-w-20',
                'group-data-[size=lg]/dialog:sticky group-data-[size=lg]/dialog:bottom-0 group-data-[size=lg]/dialog:-mx-(--app-dialog-p) group-data-[size=lg]/dialog:px-(--app-dialog-p) group-data-[size=lg]/dialog:py-4 group-data-[size=lg]/dialog:border-t group-data-[size=lg]/dialog:bg-background',
                className,
            )}
            {...props}
        >
            {start}
            <div className="ml-auto flex flex-wrap justify-end gap-2">
                {children}
                {showCloseButton && (
                    <DialogPrimitive.Close asChild>
                        <Button variant="outline">Close</Button>
                    </DialogPrimitive.Close>
                )}
            </div>
        </div>
    );
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
    return (
        <DialogPrimitive.Title
            data-slot="dialog-title"
            // The right padding keeps a long title clear of the corner X.
            className={cn('eigen-title leading-none pr-8 break-words', className)}
            {...props}
        />
    );
}

function DialogDescription({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Description>) {
    return (
        <DialogPrimitive.Description
            data-slot="dialog-description"
            className={cn('text-sm text-muted-foreground text-pretty break-words', className)}
            {...props}
        />
    );
}

export { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle };
