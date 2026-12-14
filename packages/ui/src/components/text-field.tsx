// A labeled text field of a form, such as a name, a title, a secret or a sign-in code. The form says what is wrong
// with the value, and the field shows it and marks itself invalid once Save was pressed, so the shell focuses it,
// unless the user may not change it; an error shows at once, such as a number typed out of its range. An addon, such as
// a color swatch, sits before the text, and an end addon, such as a mail domain or a copy button, after it. An action,
// such as Generate, is a button beside the box, and a status, such as a password's strength, a line under it. Password
// managers stay out, unless the caller names its autocomplete, as a sign-in field does.

import { EMAIL_MAX_LENGTH } from '@workspace/lib/validation';
import type { ComponentProps, ReactNode } from 'react';
import { useId } from 'react';
import { Field, FieldDescription, FieldError, FieldLabel } from './field';
import { useFormSubmitted } from './form-shell';
import { Input } from './input';
import { InputGroup, InputGroupAddon, InputGroupInput } from './input-group';

type TextFieldProps = {
    label: string;
    value: string | number;
    onChange: (value: string) => void;
    problem?: string | false | null;
    error?: string | false | null;
    addon?: ReactNode;
    // False draws nothing but keeps the box, so the input keeps its focus when the addon comes and goes as one types.
    endAddon?: ReactNode;
    action?: ReactNode;
    status?: ReactNode;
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
    | 'autoCapitalize'
    | 'autoComplete'
    | 'autoCorrect'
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

// Not type="email": Chrome refuses zoë@example.com there.
export const EMAIL_INPUT = {
    type: 'text',
    inputMode: 'email',
    autoComplete: 'email',
    autoCapitalize: 'none',
    autoCorrect: 'off',
    spellCheck: false,
    maxLength: EMAIL_MAX_LENGTH,
} as const;

export function TextField({
    label,
    value,
    onChange,
    problem,
    error,
    addon,
    endAddon,
    action,
    status,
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
    const box =
        addon === undefined && endAddon === undefined ? (
            <Input {...props} />
        ) : (
            <InputGroup>
                {addon && <InputGroupAddon>{addon}</InputGroupAddon>}
                <InputGroupInput {...props} />
                {endAddon && <InputGroupAddon align="inline-end">{endAddon}</InputGroupAddon>}
            </InputGroup>
        );
    return (
        <Field className={className}>
            <FieldLabel htmlFor={fieldId} className={labelClassName}>
                {label}
            </FieldLabel>
            {action ? (
                <div className="flex items-center gap-2">
                    {box}
                    {action}
                </div>
            ) : (
                box
            )}
            {status && <div data-slot="field-status">{status}</div>}
            {description && <FieldDescription id={descriptionId}>{description}</FieldDescription>}
            {shown && <FieldError id={errorId}>{shown}</FieldError>}
        </Field>
    );
}
