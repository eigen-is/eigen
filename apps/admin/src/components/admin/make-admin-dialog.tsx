// The dialog that makes a member an admin when the account needs a password for it, such as one who signs in with
// SSO or has none yet. A user's detail opens it from Save. It suggests a random password the admin may edit or copy,
// and sends it with the admin role in one write, which signs the person out everywhere else.

import { useSetMemberRole } from '@workspace/lib/admin';
import { FIELD_MESSAGES, MIN_PASSWORD_LENGTH } from '@workspace/lib/validation';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { useState } from 'react';
import { generatePassword, NewPasswordField } from './new-password-field';

type MakeAdminDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    userId: string;
    userName: string;
};

export function MakeAdminDialog({ open, onOpenChange, userId, userName }: MakeAdminDialogProps) {
    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            title={`Make ${userName} an admin`}
            description={`${userName} is signed out everywhere and their app passwords stop working. From now on they sign in with this password. Share it with them securely.`}
        >
            <MakeAdminForm userId={userId} />
        </FormDialog>
    );
}

// Mounted with the dialog, so each opening suggests a new password, and a retry after a failure sends the same one.
function MakeAdminForm({ userId }: { userId: string }) {
    const [suggested] = useState(generatePassword);
    const [password, setPassword] = useState(suggested);
    const setRole = useSetMemberRole();
    const problem = password.length < MIN_PASSWORD_LENGTH && FIELD_MESSAGES.passwordTooShort;

    return (
        <FormDialogForm
            changed={password !== suggested}
            submitLabel="Make admin"
            onSubmit={async () => {
                if (problem) return false;
                await setRole.mutateAsync({ userId, role: 'admin', password });
            }}
        >
            <NewPasswordField label="Password" password={password} onPasswordChange={setPassword} problem={problem} />
        </FormDialogForm>
    );
}
