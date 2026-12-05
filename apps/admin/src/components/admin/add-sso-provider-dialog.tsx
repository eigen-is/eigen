// The owner's dialog that adds a sign-in provider, such as a company's authentik or Keycloak, for one domain. The
// single sign-on page opens it from the + in its toolbar. The server reads the provider's addresses from the issuer,
// and the new provider opens in the page's detail, where its redirect address and DNS record show. A refusal the
// owner can fix here, such as an issuer whose settings can't be read, shows in the form.

import { useNavigate } from '@tanstack/react-router';
import { AppError } from '@workspace/lib/api-error';
import { useAddSsoProvider } from '@workspace/lib/settings';
import { FieldError } from '@workspace/ui/components/field';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { RequiredTextField } from '@workspace/ui/components/required-text-field';
import { useState } from 'react';

type AddSsoProviderDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
};

export function AddSsoProviderDialog({ open, onOpenChange }: AddSsoProviderDialogProps) {
    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            title="Add sign-in provider"
            description="The login system must give each person an ID that it never gives to anyone else, such as authentik's default hashed user ID, not a username or email address."
        >
            <AddSsoProviderForm />
        </FormDialog>
    );
}

// Mounted with the dialog, so each opening starts empty.
function AddSsoProviderForm() {
    const [domain, setDomain] = useState('');
    const [issuer, setIssuer] = useState('');
    const [clientId, setClientId] = useState('');
    const [clientSecret, setClientSecret] = useState('');
    const [domainError, setDomainError] = useState<string>();
    const [refusal, setRefusal] = useState<string>();
    const addProvider = useAddSsoProvider();
    const navigate = useNavigate();

    return (
        <FormDialogForm
            changed={domain !== '' || issuer !== '' || clientId !== '' || clientSecret !== ''}
            submitLabel="Add"
            onSubmit={async () => {
                if (![domain, issuer, clientId, clientSecret].every((value) => value.trim())) return false;
                setRefusal(undefined);
                try {
                    const provider = await addProvider.mutateAsync({ domain, issuer, clientId, clientSecret });
                    await navigate({ to: '/sso', search: { providerId: provider.providerId } });
                } catch (error) {
                    if (!(error instanceof AppError) || (error.status !== 400 && error.status !== 409)) throw error;
                    if (error.status === 409) setDomainError(error.message);
                    else setRefusal(error.message);
                    return false;
                }
            }}
        >
            <div className="space-y-1">
                <RequiredTextField
                    label="Domain"
                    value={domain}
                    onChange={(value) => {
                        setDomain(value);
                        setDomainError(undefined);
                    }}
                    message="Add a domain"
                    error={domainError}
                    placeholder="acme.com"
                />
                <p className="text-xs text-muted-foreground">
                    Use the server's mail domain to give everyone who signs in a full mailbox.
                </p>
            </div>
            <RequiredTextField
                label="Issuer"
                value={issuer}
                onChange={setIssuer}
                message="Add the issuer"
                placeholder="https://login.acme.com/application/o/eigen/"
            />
            <RequiredTextField label="Client ID" value={clientId} onChange={setClientId} message="Add the client ID" />
            <RequiredTextField
                label="Client secret"
                type="password"
                autoComplete="off"
                value={clientSecret}
                onChange={setClientSecret}
                message="Add the client secret"
            />
            {refusal && <FieldError>{refusal}</FieldError>}
        </FormDialogForm>
    );
}
