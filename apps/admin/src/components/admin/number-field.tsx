// A labelled whole-number field of the admin's settings pages, such as a quota in MB or days to keep the security
// log. An emptied box reads as NaN, so it stays empty while the admin types, and the page's range check refuses it.

import { TextField } from '@workspace/ui/components/text-field';
import type { ComponentProps } from 'react';

export function NumberField({
    value,
    onChange,
    ...props
}: Omit<ComponentProps<typeof TextField>, 'value' | 'onChange' | 'type'> & {
    value: number;
    onChange: (value: number) => void;
}) {
    return (
        <TextField
            {...props}
            type="number"
            value={Number.isNaN(value) ? '' : value}
            onChange={(text) => onChange(text === '' ? Number.NaN : Number(text))}
        />
    );
}
