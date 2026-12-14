// The owner's dialog that gives a sign-in provider a new client secret, such as when the old one expires at the login
// system. The provider's detail opens it from its toolbar. Only the secret changes: everyone who signs in through the
// provider keeps their login, and members allowed to use SSO stay allowed.

import { useChangeSsoClientSecret } from '@workspace/lib/settings';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { TextField } from '@workspace/ui/components/text-field';
import { useState } from 'react';

type ChangeSsoSecretDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    providerId: string;
};

export function ChangeSsoSecretDialog({ open, onOpenChange, providerId }: ChangeSsoSecretDialogProps) {
    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            title="Change client secret"
            description="People keep signing in as before. Paste the new secret from the login system."
        >
            <ChangeSsoSecretForm providerId={providerId} />
        </FormDialog>
    );
}

// Mounted with the dialog, so each opening starts empty.
function ChangeSsoSecretForm({ providerId }: { providerId: string }) {
    const [clientSecret, setClientSecret] = useState('');
    const changeSecret = useChangeSsoClientSecret(providerId);
    const problem = !clientSecret.trim() && 'Add the client secret';

    return (
        <FormDialogForm
            changed={clientSecret !== ''}
            submitLabel="Save"
            onSubmit={async () => {
                if (problem) return false;
                await changeSecret.mutateAsync(clientSecret);
            }}
        >
            <TextField
                label="Client secret"
                type="password"
                autoComplete="new-password"
                value={clientSecret}
                onChange={setClientSecret}
                problem={problem}
            />
        </FormDialogForm>
    );
}
