// A block of code, a shell command or a log, such as Admin's restore steps: shadcn's Code Block, without its Shiki
// highlighter. CodeBlockActions as a direct child floats in the top corner, shown on hover and taking no clicks while
// hidden. Content scrolls or wraps. The copy button goes through copyToClipboard, as CopyInput does.

import { copyToClipboard } from '@workspace/lib/clipboard';
import { cn } from '@workspace/ui/lib/utils';
import type { VariantProps } from 'class-variance-authority';
import { cva } from 'class-variance-authority';
import { Copy } from 'lucide-react';
import type * as React from 'react';
import { Button } from './button';

const codeBlockVariants = cva(
    'group/code-block relative flex w-full min-w-0 flex-col overflow-hidden rounded-lg text-sm has-[>[data-slot=code-block-content]:focus-visible]:ring-3 has-[>[data-slot=code-block-content]:focus-visible]:ring-ring/50 data-[size=sm]:text-xs',
    {
        variants: {
            variant: {
                default:
                    'border border-input text-foreground has-[>[data-slot=code-block-content]:focus-visible]:border-ring dark:bg-input/30',
                destructive: 'border border-destructive/30 text-destructive dark:border-destructive/40',
            },
        },
        defaultVariants: {
            variant: 'default',
        },
    },
);

function CodeBlock({
    className,
    variant = 'default',
    size = 'default',
    ...props
}: React.ComponentProps<'div'> & VariantProps<typeof codeBlockVariants> & { size?: 'default' | 'sm' }) {
    return (
        <div
            data-slot="code-block"
            data-variant={variant}
            data-size={size}
            className={cn(codeBlockVariants({ variant }), className)}
            {...props}
        />
    );
}

function CodeBlockActions({ className, ...props }: React.ComponentProps<'div'>) {
    return (
        <div
            data-slot="code-block-actions"
            className={cn(
                '-my-1 ms-auto -me-1.5 flex shrink-0 items-center gap-1 [[data-slot=code-block]>&]:absolute [[data-slot=code-block]>&]:end-2 [[data-slot=code-block]>&]:top-2 [[data-slot=code-block]>&]:z-10 [[data-slot=code-block]>&]:m-0 [[data-slot=code-block]>&]:pointer-events-none [[data-slot=code-block]>&]:opacity-0 [[data-slot=code-block]>&]:transition-opacity [[data-slot=code-block]>&]:group-has-focus-visible/code-block:pointer-events-auto [[data-slot=code-block]>&]:group-has-focus-visible/code-block:opacity-100 [[data-slot=code-block]>&]:group-hover/code-block:pointer-events-auto [[data-slot=code-block]>&]:group-hover/code-block:opacity-100 group-data-[size=sm]/code-block:[[data-slot=code-block]>&]:end-1.5 group-data-[size=sm]/code-block:[[data-slot=code-block]>&]:top-1.5 [[data-slot=code-block]>&]:pointer-coarse:pointer-events-auto [[data-slot=code-block]>&]:pointer-coarse:opacity-100 [[data-slot=code-block]>&]:*:[button]:bg-background [[data-slot=code-block]>&]:*:[button]:ring-1 [[data-slot=code-block]>&]:*:[button]:ring-foreground/10',
                className,
            )}
            {...props}
        />
    );
}

function CodeBlockCopyButton({
    value,
    variant = 'ghost',
    size = 'icon-xs',
    onClick,
    ...props
}: React.ComponentProps<typeof Button> & { value: string }) {
    return (
        <Button
            data-slot="code-block-copy-button"
            variant={variant}
            size={size}
            aria-label="Copy"
            title="Copy to clipboard"
            onClick={(event) => {
                onClick?.(event);
                copyToClipboard(value);
            }}
            {...props}
        >
            <Copy />
        </Button>
    );
}

function CodeBlockContent({
    className,
    children,
    wrap = false,
    ...props
}: React.ComponentProps<'pre'> & { wrap?: boolean }) {
    return (
        <pre
            data-slot="code-block-content"
            data-wrap={wrap || undefined}
            dir="ltr"
            tabIndex={0}
            className={cn(
                'min-h-0 min-w-0 overflow-auto px-3 py-3 text-start font-mono leading-relaxed outline-none group-data-[size=sm]/code-block:px-2.5 group-data-[size=sm]/code-block:py-2.5 data-wrap:wrap-break-word data-wrap:whitespace-pre-wrap',
                className,
            )}
            {...props}
        >
            <code data-slot="code-block-code" className="grid min-h-lh min-w-max content-start in-data-wrap:min-w-0">
                {children}
            </code>
        </pre>
    );
}

export { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton };
