// A labelled text field a form can't do without, such as a name, a title or a secret. Once its form's Save was
// pressed, a blank value shows the field's message under it and marks the field invalid, so the shell focuses it,
// unless the user may not change it; a reason from elsewhere, such as a taken name, shows the same way. An addon, such
// as a color swatch, sits before the text and a description under it. Password managers stay out, unless the caller
// names its autocomplete, as a secret's new-password does.

import type { ComponentProps, ReactNode } from 'react';
import { useId } from 'react';
import { Field, FieldDescription, FieldError, FieldLabel } from './field';
import { useFormSubmitted } from './form-shell';
import { Input } from './input';
import { InputGroup, InputGroupAddon, InputGroupInput } from './input-group';

type RequiredTextFieldProps = {
    label: string;
    value: string;
    onChange: (value: string) => void;
    // What a blank value says, such as FIELD_MESSAGES.nameMissing.
    message: string;
    error?: string;
    addon?: ReactNode;
    description?: ReactNode;
    className?: string;
    labelClassName?: string;
    inputClassName?: string;
} & Pick<
    ComponentProps<'input'>,
    'ref' | 'id' | 'type' | 'autoComplete' | 'placeholder' | 'maxLength' | 'autoFocus' | 'disabled'
>;

// The ignore attributes of 1Password, LastPass and Bitwarden; browsers' own autofill reads autocomplete.
export const NO_AUTOFILL = {
    autoComplete: 'off',
    'data-1p-ignore': true,
    'data-lpignore': 'true',
    'data-bwignore': true,
};

export function RequiredTextField({
    label,
    value,
    onChange,
    message,
    error,
    addon,
    description,
    className,
    labelClassName,
    inputClassName,
    id,
    ...inputProps
}: RequiredTextFieldProps) {
    const ownId = useId();
    const errorId = useId();
    const descriptionId = useId();
    const submitted = useFormSubmitted();
    const fieldId = id ?? ownId;
    const shown = error || (submitted && !inputProps.disabled && !value.trim() ? message : undefined);
    const props = {
        ...(inputProps.autoComplete ? {} : NO_AUTOFILL),
        ...inputProps,
        id: fieldId,
        className: inputClassName,
        value,
        onChange: (event: { target: { value: string } }) => onChange(event.target.value),
        'aria-invalid': !!shown || undefined,
        'aria-describedby': [description && descriptionId, shown && errorId].filter(Boolean).join(' ') || undefined,
    };
    return (
        <Field className={className}>
            <FieldLabel htmlFor={fieldId} className={labelClassName}>
                {label}
            </FieldLabel>
            {addon ? (
                <InputGroup>
                    <InputGroupAddon>{addon}</InputGroupAddon>
                    <InputGroupInput {...props} />
                </InputGroup>
            ) : (
                <Input {...props} />
            )}
            {description && <FieldDescription id={descriptionId}>{description}</FieldDescription>}
            {shown && <FieldError id={errorId}>{shown}</FieldError>}
        </Field>
    );
}
