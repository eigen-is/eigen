// The owner's dialog that adds a sign-in provider, such as a company's authentik or Keycloak, for one domain. The
// single sign-on page opens it from the + in its toolbar. The server reads the provider's addresses from the issuer,
// and the new provider opens in the page's detail, where its redirect address and DNS record show. A refusal the
// owner can fix here shows under its field, such as a malformed or taken domain under Domain or unreadable settings
// under Issuer.

import { isRefusedSsoAdd, useAddSsoProvider } from '@workspace/lib/settings';
import { FIELD_MESSAGES, validateDomainName } from '@workspace/lib/validation';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { TextField } from '@workspace/ui/components/text-field';
import { useState } from 'react';

type AddSsoProviderDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onAdded: (providerId: string) => void;
};

export function AddSsoProviderDialog({ open, onOpenChange, onAdded }: AddSsoProviderDialogProps) {
    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            title="Add sign-in provider"
            description="The login system must give each person an ID that it never gives to anyone else, such as authentik's default hashed user ID, not a username or email address."
        >
            <AddSsoProviderForm onAdded={onAdded} />
        </FormDialog>
    );
}

function AddSsoProviderForm({ onAdded }: { onAdded: (providerId: string) => void }) {
    const [domain, setDomain] = useState('');
    const [issuer, setIssuer] = useState('');
    const [clientId, setClientId] = useState('');
    const [clientSecret, setClientSecret] = useState('');
    const [domainError, setDomainError] = useState<string>();
    const [issuerError, setIssuerError] = useState<string>();
    const addProvider = useAddSsoProvider();
    const problems = {
        domain: domain.trim() ? !validateDomainName(domain) && FIELD_MESSAGES.invalidDomain : 'Add a domain',
        issuer: !issuer.trim() && 'Add the issuer',
        clientId: !clientId.trim() && 'Add the client ID',
        clientSecret: !clientSecret.trim() && 'Add the client secret',
    };

    return (
        <FormDialogForm
            changed={domain !== '' || issuer !== '' || clientId !== '' || clientSecret !== ''}
            submitLabel="Add"
            onSubmit={async () => {
                if (Object.values(problems).some(Boolean)) return false;
                setIssuerError(undefined);
                try {
                    const provider = await addProvider.mutateAsync({ domain, issuer, clientId, clientSecret });
                    onAdded(provider.providerId);
                } catch (error) {
                    if (!isRefusedSsoAdd(error)) throw error;
                    // The form checked the domain's shape, so a 400 is about the issuer.
                    if (error.status === 409) {
                        setDomainError(error.message);
                    } else {
                        setIssuerError(error.message);
                    }
                    return false;
                }
            }}
        >
            <TextField
                label="Domain"
                value={domain}
                onChange={(value) => {
                    setDomain(value);
                    setDomainError(undefined);
                }}
                problem={problems.domain}
                error={domainError}
                placeholder="acme.com"
                description="The domain of people's email addresses at your login system. Other addresses can't sign in. Use the server's mail domain to give everyone a mailbox."
            />
            <TextField
                label="Issuer"
                value={issuer}
                onChange={(value) => {
                    setIssuer(value);
                    setIssuerError(undefined);
                }}
                problem={problems.issuer}
                error={issuerError}
                placeholder="https://login.acme.com/application/o/eigen/"
            />
            <TextField label="Client ID" value={clientId} onChange={setClientId} problem={problems.clientId} />
            <TextField
                label="Client secret"
                type="password"
                autoComplete="new-password"
                value={clientSecret}
                onChange={setClientSecret}
                problem={problems.clientSecret}
            />
        </FormDialogForm>
    );
}
