// A labeled OptionSelect, such as the theme in Space's Preferences, laid out as TextField is: the label names it and
// the description is read out with it.

import type { ReactNode } from 'react';
import { useId } from 'react';
import { Field, FieldDescription, FieldLabel } from './field';
import type { OptionSelectProps } from './option-select';
import { OptionSelect } from './option-select';

type SelectFieldProps<T extends string | number> = Pick<
    OptionSelectProps<T>,
    'value' | 'onChange' | 'options' | 'disabled'
> & {
    label: string;
    description?: ReactNode;
};

export function SelectField<T extends string | number>({ label, description, ...select }: SelectFieldProps<T>) {
    const id = useId();
    return (
        <Field>
            <FieldLabel htmlFor={id}>{label}</FieldLabel>
            <OptionSelect id={id} aria-describedby={description ? `${id}-description` : undefined} {...select} />
            {description && <FieldDescription id={`${id}-description`}>{description}</FieldDescription>}
        </Field>
    );
}
