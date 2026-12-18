// The number field of the properties panels, such as a shape's size in Slides or a chart axis bound. It writes on every
// change and folds one edit into one undo step, from the first change until Enter, Esc or leaving the field. During the
// edit it shows what was typed, and after it the stored value as numberAtStep writes it, the text other number fields
// share. The browser draws that number with the decimal separator of the reader's locale.

import { Input } from '@workspace/ui/components/input';
import { cn } from '@workspace/ui/lib/utils';
import { useState } from 'react';
import { useHeldGesture } from './property-gesture';

type PropertyNumberInputProps = {
    value: number | undefined;
    onChange: (value: number) => void;
    min?: number;
    max?: number;
    step?: number;
    placeholder?: string;
    disabled?: boolean;
    className?: string;
    // Makes an emptied field a value of its own (a chart axis's Auto); without it, empty writes nothing.
    onClear?: () => void;
    'aria-label'?: string;
};

export function PropertyNumberInput({
    value,
    onChange,
    min,
    max,
    step,
    placeholder,
    disabled,
    className,
    onClear,
    'aria-label': ariaLabel,
}: PropertyNumberInputProps) {
    // While focused the field shows its own draft, so a half-typed "-" or a clamped value never jumps under the caret.
    const [draft, setDraft] = useState<string | null>(null);
    const { hold, end: endGesture, undoKey } = useHeldGesture();
    const endEdit = () => {
        endGesture();
        setDraft(null);
    };
    const shown = value === undefined ? '' : step === undefined ? String(value) : numberAtStep(value, step);

    return (
        <Input
            type="number"
            aria-label={ariaLabel}
            className={cn('h-7 text-xs', className)}
            value={draft ?? shown}
            placeholder={placeholder}
            onChange={(e) => {
                const raw = e.target.value;
                setDraft(raw);
                if (raw === '' && onClear) {
                    hold();
                    onClear();
                } else if (raw !== '' && raw !== '-') {
                    const v = Number(raw);
                    // The input's own min and max only drive the spinner, so a typed 0 would reach the document.
                    const lo = min ?? Number.NEGATIVE_INFINITY;
                    const hi = max ?? Number.POSITIVE_INFINITY;
                    if (!Number.isNaN(v)) {
                        hold();
                        onChange(Math.min(hi, Math.max(lo, v)));
                    }
                }
            }}
            // The caret stays in the field, so the next edit is an undo step of its own.
            onKeyDown={(e) => {
                if (undoKey(e) || e.key === 'Enter' || e.key === 'Escape') endEdit();
            }}
            onFocus={() => setDraft(shown)}
            onBlur={endEdit}
            min={min}
            max={max}
            step={step}
            disabled={disabled}
        />
    );
}

// The value's own decimals count up to this many, so a 2.6666… px stroke shows 2.67.
const MAX_OWN_DECIMALS = 2;

// A number as a field at `step` shows it: at least the step's decimals and up to two of the value's own.
// 16 at a step of 0.01 is 16.00, a 2.67 px stroke at a step of 1 stays 2.67, and 3 stays 3.
export function numberAtStep(value: number, step: number): string {
    const decimals = Math.max(decimalsOf(step), decimalsOf(roundDecimal(value, MAX_OWN_DECIMALS)));
    return roundDecimal(value, decimals).toFixed(decimals);
}

// The digits after the decimal point: two for 0.01, none for 1.
function decimalsOf(n: number): number {
    return String(n).split('.')[1]?.length ?? 0;
}

// Rounds half away from zero on the decimal the number prints as: toFixed rounds the binary value, so 1.15 gives 1.1,
// and 1.005 * 100 is 100.4999…, where shifting the exponent keeps 100.5.
function roundDecimal(n: number, digits: number): number {
    const shifted = Number(`${Math.abs(n)}e${digits}`);
    // A number String writes in exponent notation itself, such as 1e-7, is past the shift: toFixed rounds it.
    if (!Number.isFinite(shifted)) return n;
    return Math.sign(n) * Number(`${Math.round(shifted)}e-${digits}`);
}
