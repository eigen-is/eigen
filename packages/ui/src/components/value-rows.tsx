// A field of a form that holds a list, such as a contact's email addresses: a label with an Add button over one row per
// item, each with its own Remove. ValueRows is the common case of one text box per row, with a problem per row;
// RepeatableField frames rows of any shape, such as a contact's postal addresses. Add puts the cursor in the new row.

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
    onAdd: () => void;
    className?: string;
    children: ReactNode;
};

export function RepeatableField({ label, onAdd, className, children }: RepeatableFieldProps) {
    const rowsRef = useRef<HTMLDivElement>(null);
    // The new row is on the page before its field takes the focus.
    const add = () => {
        flushSync(onAdd);
        rowsRef.current?.lastElementChild?.querySelector('input')?.focus();
    };
    return (
        <div>
            <div className="flex items-center justify-between">
                <Label>{label}</Label>
                <Button variant="outline" size="sm" className="h-7 gap-1" onClick={add}>
                    <Plus className="h-3.5 w-3.5" />
                    <span className="text-xs">Add</span>
                </Button>
            </div>
            <div ref={rowsRef} className={cn('grid gap-3 mt-2', className)}>
                {children}
            </div>
        </div>
    );
}

type ValueRowsProps = {
    label: string;
    rowLabel: string;
    values: string[];
    onChange: (values: string[]) => void;
    problems?: (string | false)[];
};

export function ValueRows({ label, rowLabel, values, onChange, problems }: ValueRowsProps) {
    return (
        <RepeatableField label={label} onAdd={() => onChange([...values, ''])}>
            {values.map((value, index) => (
                <div key={index} className="relative flex items-start gap-2">
                    <TextField
                        label={rowLabel}
                        labelClassName="sr-only"
                        placeholder={rowLabel}
                        value={value}
                        onChange={(next) => onChange(values.with(index, next))}
                        problem={problems?.[index]}
                    />
                    {values.length > 1 && (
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
