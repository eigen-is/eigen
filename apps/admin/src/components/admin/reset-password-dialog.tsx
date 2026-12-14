// The admin's dialog that gives a user a new password. A user's detail opens it from its Sign-in section. It suggests a
// random password the admin may edit or copy, and its hook sets it on the server, which signs the user out everywhere
// and ends their SSO sign-in until an admin allows it again.

import { useResetUserPassword } from '@workspace/lib/admin';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import { FIELD_MESSAGES, MIN_PASSWORD_LENGTH } from '@workspace/lib/validation';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { useState } from 'react';
import { maySignInWithSso } from './allow-sso-dialog';
import { generatePassword, NewPasswordField } from './new-password-field';

type ResetPasswordDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    user: AdminUserRow;
};

export function ResetPasswordDialog({ open, onOpenChange, user }: ResetPasswordDialogProps) {
    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            title={`Reset password for ${user.name}`}
            description={`They are signed out everywhere.${maySignInWithSso(user) ? ' Their SSO sign-in ends too, until an admin allows it again.' : ''}${user.deactivatedAt ? ' They stay deactivated until you reactivate them.' : ''} Share the new password with them securely.`}
        >
            <ResetPasswordForm userId={user.id} />
        </FormDialog>
    );
}

// Mounted with the dialog, so each opening suggests a new password.
function ResetPasswordForm({ userId }: { userId: string }) {
    const [suggested] = useState(generatePassword);
    const [password, setPassword] = useState(suggested);
    const resetPassword = useResetUserPassword();
    const problem = password.length < MIN_PASSWORD_LENGTH && FIELD_MESSAGES.passwordTooShort;

    return (
        <FormDialogForm
            changed={password !== suggested}
            submitLabel="Reset password"
            onSubmit={async () => {
                if (problem) return false;
                await resetPassword.mutateAsync({ userId, password });
            }}
        >
            <NewPasswordField
                label="New password"
                password={password}
                onPasswordChange={setPassword}
                problem={problem}
            />
        </FormDialogForm>
    );
}
