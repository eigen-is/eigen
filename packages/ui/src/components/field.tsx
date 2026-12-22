// shadcn's Field: a form field's label, control, description and error laid out together, such as each field of
// Admin's new user dialog, and field sets that group them, such as the margins in Docs' page setup. What SettingsRows
// lays out its own way, such as the gap, is in the eigen-field classes, since a utility here would win over it.

import { Label } from '@workspace/ui/components/label';
import { cn } from '@workspace/ui/lib/utils';
import type { VariantProps } from 'class-variance-authority';
import { cva } from 'class-variance-authority';

function FieldSet({ className, ...props }: React.ComponentProps<'fieldset'>) {
    return (
        <fieldset
            data-slot="field-set"
            className={cn(
                'flex flex-col gap-6',
                'has-[>[data-slot=checkbox-group]]:gap-3 has-[>[data-slot=radio-group]]:gap-3',
                className,
            )}
            {...props}
        />
    );
}

function FieldLegend({ className, ...props }: React.ComponentProps<'legend'>) {
    return <legend data-slot="field-legend" className={cn('mb-3 text-sm font-medium', className)} {...props} />;
}

function FieldGroup({ className, ...props }: React.ComponentProps<'div'>) {
    return (
        <div
            data-slot="field-group"
            className={cn('flex w-full flex-col gap-7 data-[slot=checkbox-group]:gap-3', className)}
            {...props}
        />
    );
}

const fieldVariants = cva('group/field', {
    variants: {
        orientation: {
            vertical: ['eigen-field [&>*]:w-full [&>.sr-only]:w-auto'],
            horizontal: [
                'flex w-full flex-row items-center gap-3',
                '[&>[data-slot=field-label]]:flex-auto',
                'has-[>[data-slot=field-content]]:items-start has-[>[data-slot=field-content]]:[&>[role=checkbox],[role=radio]]:mt-px',
            ],
        },
    },
    defaultVariants: {
        orientation: 'vertical',
    },
});

function Field({
    className,
    orientation = 'vertical',
    ...props
}: React.ComponentProps<'div'> & VariantProps<typeof fieldVariants>) {
    return (
        <div
            role="group"
            data-slot="field"
            data-orientation={orientation}
            className={cn(fieldVariants({ orientation }), className)}
            {...props}
        />
    );
}

function FieldContent({ className, ...props }: React.ComponentProps<'div'>) {
    return (
        <div
            data-slot="field-content"
            className={cn('flex flex-1 flex-col gap-1.5 leading-snug', className)}
            {...props}
        />
    );
}

function FieldLabel({ className, ...props }: React.ComponentProps<typeof Label>) {
    return <Label data-slot="field-label" className={cn('flex w-fit gap-2 leading-snug', className)} {...props} />;
}

function FieldTitle({ className, ...props }: React.ComponentProps<'div'>) {
    return (
        <div
            data-slot="field-label"
            className={cn('flex w-fit items-center gap-2 text-sm leading-snug font-medium', className)}
            {...props}
        />
    );
}

function FieldDescription({ className, ...props }: React.ComponentProps<'p'>) {
    return (
        <p
            data-slot="field-description"
            className={cn(
                'eigen-field-description text-sm leading-normal font-normal text-muted-foreground group-has-[[data-orientation=horizontal]]/field:text-balance',
                '[&>a]:underline [&>a]:underline-offset-4 [&>a:hover]:text-primary',
                className,
            )}
            {...props}
        />
    );
}

function FieldError({ className, children, ...props }: React.ComponentProps<'div'>) {
    if (!children) return null;

    return (
        <div
            role="alert"
            data-slot="field-error"
            className={cn('text-sm font-normal text-destructive wrap-anywhere', className)}
            {...props}
        >
            {children}
        </div>
    );
}

export { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet, FieldTitle };
