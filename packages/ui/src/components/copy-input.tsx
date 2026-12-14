// A read-only field with a button that copies its value, for a value someone pastes elsewhere, such as an address or a
// generated password. With a label it is laid out as TextField is.

import { copyToClipboard } from '@workspace/lib/clipboard';
import { Copy } from 'lucide-react';
import type { ReactNode } from 'react';
import { useId } from 'react';
import { Field, FieldDescription, FieldLabel } from './field';
import { Input } from './input';
import { TooltipButton } from './layout/toolbar/tooltip-button';

type CopyInputProps = {
    value: string;
    label?: string;
    description?: ReactNode;
    successMessage?: string;
};

export function CopyInput({ value, label, description, successMessage }: CopyInputProps) {
    const id = useId();
    const row = (
        <div className="flex items-center gap-2">
            <Input
                id={id}
                readOnly
                value={value}
                aria-describedby={description ? `${id}-description` : undefined}
                className="font-mono text-sm text-ellipsis"
                onClick={(e) => e.currentTarget.select()}
            />
            <TooltipButton
                icon={Copy}
                tooltipText="Copy to clipboard"
                className="shrink-0"
                onClick={() => copyToClipboard(value, successMessage)}
            />
        </div>
    );

    if (!label) return row;

    return (
        <Field>
            <FieldLabel htmlFor={id}>{label}</FieldLabel>
            {row}
            {description && <FieldDescription id={`${id}-description`}>{description}</FieldDescription>}
        </Field>
    );
}
