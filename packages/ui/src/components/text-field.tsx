// A labelled text field of a form, such as a name, a title, a secret or a sign-in code. The form says what is wrong
// with the value, and the field shows it and marks itself invalid once Save was pressed, so the shell focuses it,
// unless the user may not change it; an error shows at once, such as a number typed out of its range. An addon, such as
// a color swatch, sits before the text, a mail domain after it and a description under it. Password managers stay out,
// unless the caller names its autocomplete, as a sign-in field does.

import type { ComponentProps, ReactNode } from 'react';
import { useId } from 'react';
import { Field, FieldDescription, FieldError, FieldLabel } from './field';
import { useFormSubmitted } from './form-shell';
import { Input } from './input';
import { InputGroup, InputGroupAddon, InputGroupInput } from './input-group';
import { MailDomainInput } from './mail-domain-input';

type TextFieldProps = {
    label: string;
    value: string | number;
    onChange: (value: string) => void;
    problem?: string | false | null;
    error?: string | false;
    addon?: ReactNode;
    // Null hides the domain while the value has its own.
    mailDomain?: string | null;
    description?: ReactNode;
    className?: string;
    labelClassName?: string;
    inputClassName?: string;
} & Pick<
    ComponentProps<'input'>,
    | 'ref'
    | 'id'
    | 'name'
    | 'type'
    | 'inputMode'
    | 'autoComplete'
    | 'spellCheck'
    | 'placeholder'
    | 'min'
    | 'max'
    | 'maxLength'
    | 'autoFocus'
    | 'disabled'
>;

// The ignore attributes of 1Password, LastPass and Bitwarden; browsers' own autofill reads autocomplete.
export const NO_AUTOFILL = {
    autoComplete: 'off',
    'data-1p-ignore': true,
    'data-lpignore': 'true',
    'data-bwignore': true,
};

export function TextField({
    label,
    value,
    onChange,
    problem,
    error,
    addon,
    mailDomain,
    description,
    className,
    labelClassName,
    inputClassName,
    id,
    ...inputProps
}: TextFieldProps) {
    const ownId = useId();
    const errorId = useId();
    const descriptionId = useId();
    const submitted = useFormSubmitted();
    const fieldId = id ?? ownId;
    const shown = error || (submitted && !inputProps.disabled && problem);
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
            ) : mailDomain !== undefined ? (
                <MailDomainInput {...props} mailDomain={mailDomain} />
            ) : (
                <Input {...props} />
            )}
            {description && <FieldDescription id={descriptionId}>{description}</FieldDescription>}
            {shown && <FieldError id={errorId}>{shown}</FieldError>}
        </Field>
    );
}
