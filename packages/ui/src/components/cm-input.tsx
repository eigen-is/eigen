// A number field in centimeters, such as a margin in Docs' Page setup or a side of a custom page size. It shows two
// decimals, as Google's 2.00 cm, but what is typed stays as typed until the field is left. The form holds the length in
// mm and decides what is wrong with it; the message stands under the form's group of fields, not under each one.

import { readCm } from '@workspace/lib/docs/eigendoc';
import { useState } from 'react';
import { Input } from './input';
import { numberAtStep } from './properties-panel';

type CmInputProps = {
    id: string;
    // NaN for no number.
    mm: number;
    onMmChange: (mm: number) => void;
    disabled?: boolean;
    invalid: boolean;
    // The message under the fields that says why.
    errorId: string;
};

const CM_STEP = 0.01;

export function CmInput({ id, mm, onMmChange, disabled, invalid, errorId }: CmInputProps) {
    const [typed, setTyped] = useState<string | null>(null);
    return (
        <Input
            id={id}
            type="number"
            step={CM_STEP}
            className="w-24"
            value={typed ?? (Number.isNaN(mm) ? '' : numberAtStep(mm / 10, CM_STEP))}
            onChange={(e) => {
                setTyped(e.target.value);
                onMmChange(readCm(e.target.value));
            }}
            onBlur={() => setTyped(null)}
            disabled={disabled}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? errorId : undefined}
        />
    );
}
