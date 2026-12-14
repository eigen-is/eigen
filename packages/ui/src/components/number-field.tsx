// A labeled whole-number field, such as a quota in MB, days to keep the security log or a row's height. An emptied
// box reads as NaN, so it stays empty while the user types. Its problem shows at once for a number that doesn't fit,
// and for an empty box, which is a missing value, once Save was pressed.

import type { ComponentProps } from 'react';
import { TextField } from './text-field';

export function NumberField({
    value,
    onChange,
    problem,
    ...props
}: Omit<ComponentProps<typeof TextField>, 'value' | 'onChange' | 'type' | 'error'> & {
    value: number;
    onChange: (value: number) => void;
}) {
    const empty = Number.isNaN(value);
    return (
        <TextField
            {...props}
            type="number"
            value={empty ? '' : value}
            onChange={(text) => onChange(text === '' ? Number.NaN : Number(text))}
            problem={problem}
            error={!empty && problem}
        />
    );
}
