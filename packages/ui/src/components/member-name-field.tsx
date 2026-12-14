// The field for a person's name when their account is made, such as in Admin's Create user. It stops at the longest name
// an account takes, and says the same under a blank one everywhere. Where people type their own name, the form passes
// autoComplete="name", so a browser may fill it in.

import { MEMBER_NAME_MAX_LENGTH } from '@workspace/lib/constants/auth';
import { FIELD_MESSAGES } from '@workspace/lib/validation';
import type { ComponentProps } from 'react';
import { RequiredTextField } from './required-text-field';

export function MemberNameField({
    label = 'Name',
    ...props
}: Omit<ComponentProps<typeof RequiredTextField>, 'label' | 'message' | 'maxLength'> & { label?: string }) {
    return (
        <RequiredTextField
            {...props}
            label={label}
            message={FIELD_MESSAGES.nameMissing}
            maxLength={MEMBER_NAME_MAX_LENGTH}
        />
    );
}
