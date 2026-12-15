// A field of a form that holds a list, such as a contact's email addresses or a team's extra addresses: a label with an
// Add button over one row per item, each with its own Remove. ValueRows is the common case of one text box per row, with
// a problem per row; RepeatableField frames rows of any shape, such as a contact's postal addresses. Add puts the cursor
// in the new row, and a list with a limit stops taking rows at it and says so under them.

import { Plus, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { useRef } from 'react';
import { flushSync } from 'react-dom';
import { cn } from '../lib/utils';
import { Button } from './button';
import { Label } from './label';
import { TooltipButton } from './layout/toolbar/tooltip-button';
import { TextField } from './text-field';

type RepeatableFieldProps = {
    label: string;
    description?: string;
    addLabel?: string;
    // Why Add takes no more rows, shown under them while it is set.
    fullNote?: string;
    onAdd: () => void;
    className?: string;
    children: ReactNode;
};

export function RepeatableField({
    label,
    description,
    addLabel = 'Add',
    fullNote,
    onAdd,
    className,
    children,
}: RepeatableFieldProps) {
    const rowsRef = useRef<HTMLDivElement>(null);
    // The new row is on the page before its field takes the focus.
    const add = () => {
        flushSync(onAdd);
        rowsRef.current?.lastElementChild?.querySelector('input')?.focus();
    };
    return (
        <div>
            <div className="flex items-center justify-between gap-4">
                <div className="space-y-0.5">
                    <Label>{label}</Label>
                    {description && <p className="text-sm text-muted-foreground">{description}</p>}
                </div>
                <Button variant="outline" size="sm" className="h-7 gap-1" disabled={!!fullNote} onClick={add}>
                    <Plus className="h-3.5 w-3.5" />
                    <span className="text-xs">{addLabel}</span>
                </Button>
            </div>
            <div ref={rowsRef} className={cn('grid gap-3 mt-2', className)}>
                {children}
            </div>
            {fullNote && <p className="mt-2 text-sm text-muted-foreground">{fullNote}</p>}
        </div>
    );
}

type ValueRowsProps = {
    label: string;
    rowLabel: string;
    description?: string;
    addLabel?: string;
    values: readonly string[];
    onChange: (values: string[]) => void;
    problems?: readonly (string | false | null)[];
    // The server's word about a row, shown at once.
    errors?: readonly (string | undefined)[];
    // A row's addon from its text, such as a domain only a row without one shows.
    endAddon?: (value: string) => ReactNode;
    maxLength?: number;
    // Without it the last row stays, and only its text can be cleared.
    allowNone?: boolean;
    limit?: { max: number; note: string };
};

export function ValueRows({
    rowLabel,
    values,
    onChange,
    problems,
    errors,
    endAddon,
    maxLength,
    allowNone,
    limit,
    ...field
}: ValueRowsProps) {
    return (
        <RepeatableField
            {...field}
            fullNote={limit && values.length >= limit.max ? limit.note : undefined}
            onAdd={() => onChange([...values, ''])}
        >
            {values.map((value, index) => (
                <div key={index} className="relative flex items-start gap-2">
                    <TextField
                        label={rowLabel}
                        labelClassName="sr-only"
                        placeholder={rowLabel}
                        value={value}
                        onChange={(next) => onChange(values.with(index, next))}
                        problem={problems?.[index]}
                        error={errors?.[index]}
                        endAddon={endAddon?.(value)}
                        maxLength={maxLength}
                    />
                    {(allowNone || values.length > 1) && (
                        <RemoveRowButton className="mt-1" onClick={() => onChange(values.toSpliced(index, 1))} />
                    )}
                </div>
            ))}
        </RepeatableField>
    );
}

export function RemoveRowButton({ onClick, className }: { onClick: () => void; className?: string }) {
    return <TooltipButton icon={Trash2} tooltipText="Remove" className={cn('h-7 w-7', className)} onClick={onClick} />;
}
