// A number field in centimeters, such as a margin in Docs' Page setup or a side of a custom page size. It shows two
// decimals, as Google's 2.00 cm, but what is typed stays as typed until the field is left. The form holds the text and
// decides what is wrong with it; the message stands under the form's group of fields, not under each one.

import { useState } from 'react';
import { Input } from './input';
import { numberAtStep } from './properties-panel';

type CmInputProps = {
    id: string;
    value: string;
    onValueChange: (value: string) => void;
    disabled?: boolean;
    invalid: boolean;
    // The message under the fields that says why.
    errorId: string;
};

const CM_STEP = 0.01;

export function CmInput({ id, value, onValueChange, disabled, invalid, errorId }: CmInputProps) {
    const [typing, setTyping] = useState(false);
    const number = Number(value);
    const shown = typing || value.trim() === '' || !Number.isFinite(number) ? value : numberAtStep(number, CM_STEP);
    return (
        <Input
            id={id}
            type="number"
            step={CM_STEP}
            className="w-24"
            value={shown}
            onChange={(e) => {
                setTyping(true);
                onValueChange(e.target.value);
            }}
            onBlur={() => setTyping(false)}
            disabled={disabled}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? errorId : undefined}
        />
    );
}
