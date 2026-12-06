// The dialog that makes a member an admin when the account needs a password for it, such as one who signs in with
// SSO or has none yet. A user's detail opens it from Save. It suggests a random password the admin may edit or copy,
// and sends it with the admin role in one write, which signs the person out everywhere else.

import { useSetMemberRole } from '@workspace/lib/admin';
import { MIN_PASSWORD_LENGTH } from '@workspace/lib/validation';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { useState } from 'react';
import { generatePassword, NewPasswordField } from './new-password-field';

type MakeAdminFormProps = {
    organizationId: string;
    userId: string;
};

type MakeAdminDialogProps = MakeAdminFormProps & {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    userName: string;
};

export function MakeAdminDialog({ open, onOpenChange, userName, ...member }: MakeAdminDialogProps) {
    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            title={`Make ${userName} an admin`}
            description={`${userName} gets this password, and every other way in is signed out: their sessions, app passwords and single sign-on. Share the password with them securely.`}
        >
            <MakeAdminForm {...member} />
        </FormDialog>
    );
}

// Mounted with the dialog, so each opening suggests a new password, and a retry after a failure sends the same one.
function MakeAdminForm({ organizationId, userId }: MakeAdminFormProps) {
    const [suggested] = useState(generatePassword);
    const [password, setPassword] = useState(suggested);
    const setRole = useSetMemberRole(organizationId);

    return (
        <FormDialogForm
            changed={password !== suggested}
            submitLabel="Make admin"
            onSubmit={async () => {
                if (password.length < MIN_PASSWORD_LENGTH) return false;
                await setRole.mutateAsync({ userId, role: 'admin', password });
            }}
        >
            <NewPasswordField label="Password" password={password} onPasswordChange={setPassword} />
        </FormDialogForm>
    );
}
