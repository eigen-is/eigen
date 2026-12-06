// The dialog that makes a member who signs in with SSO an admin. A user's detail opens it from Save when the role
// changes to admin, since an admin signs in with a password. It suggests a random password the admin may edit or copy,
// and its hook sets it before the role, which ends the person's sessions, app passwords and SSO sign-in.

import { useMakeAdminWithPassword } from '@workspace/lib/admin';
import { MIN_PASSWORD_LENGTH } from '@workspace/lib/validation';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { useState } from 'react';
import { generatePassword, NewPasswordField } from './new-password-field';

type MakeAdminFormProps = {
    organizationId: string;
    memberId: string;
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
            description="This person signs in with SSO, and an admin signs in with a password. They are signed out everywhere and their app passwords stop working. Share the new password with them securely."
        >
            <MakeAdminForm {...member} />
        </FormDialog>
    );
}

// Mounted with the dialog, so each opening suggests a new password, and a retry after a failure sends the same one.
function MakeAdminForm({ organizationId, memberId, userId }: MakeAdminFormProps) {
    const [suggested] = useState(generatePassword);
    const [password, setPassword] = useState(suggested);
    const makeAdmin = useMakeAdminWithPassword(organizationId);

    return (
        <FormDialogForm
            changed={password !== suggested}
            submitLabel="Make admin"
            onSubmit={async () => {
                if (password.length < MIN_PASSWORD_LENGTH) return false;
                await makeAdmin.mutateAsync({ memberId, userId, password });
            }}
        >
            <NewPasswordField label="Password" password={password} onPasswordChange={setPassword} />
        </FormDialogForm>
    );
}
