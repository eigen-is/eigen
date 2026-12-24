// The detail of one sign-in provider on the owner's single sign-on page: its issuer and the redirect address the
// owner registers at the login system, then the DNS step that proves its domain, and a danger zone that deletes it.
// The step shows the TXT record to set and the guests on the domain, and once the owner confirms, the check deletes
// every guest on the domain at that moment. The toolbar above it changes the client secret.

import { useCheckSsoDnsRecord, useRemoveSsoProvider, useSsoDnsStep } from '@workspace/lib/settings';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import type { SsoDnsStep, SsoProvider } from '@workspace/lib/types/sso';
import { Button } from '@workspace/ui/components/button';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { CopyInput } from '@workspace/ui/components/copy-input';
import { DangerZone, DangerZoneRow } from '@workspace/ui/components/delete/danger-zone';
import { ErrorState, LoadingState, SettingsRows, SettingsSection } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { KeyRound } from 'lucide-react';
import { useState } from 'react';
import { ChangeSsoSecretDialog } from './change-sso-secret-dialog';
import { VerifiedBadge } from './sso-providers-table';

export function SsoProviderDetailToolbar({ provider }: { provider: SsoProvider }) {
    const [showChangeSecret, setShowChangeSecret] = useState(false);
    return (
        <div className="flex items-center gap-1 ml-auto">
            <TooltipButton
                icon={KeyRound}
                tooltipText="Change client secret"
                onClick={() => setShowChangeSecret(true)}
            />
            <ChangeSsoSecretDialog
                open={showChangeSecret}
                onOpenChange={setShowChangeSecret}
                providerId={provider.providerId}
            />
        </div>
    );
}

type SsoProviderDetailProps = {
    provider: SsoProvider;
    onRemoved: () => void;
};

export function SsoProviderDetail({ provider, onRemoved }: SsoProviderDetailProps) {
    const removeProvider = useRemoveSsoProvider();
    const [confirmRemove, setConfirmRemove] = useState(false);
    const { domain } = provider;

    const handleRemove = async () => {
        await removeProvider.mutateAsync(provider.providerId);
        onRemoved();
    };

    return (
        <div>
            <div className="flex items-center gap-3">
                <h2 className="eigen-heading truncate">{domain}</h2>
                <VerifiedBadge provider={provider} />
            </div>

            <SettingsSection title="Provider">
                <SettingsRows wideControls>
                    <CopyInput label="Issuer" value={provider.issuer} />
                    <CopyInput
                        label="Redirect address"
                        description="Add it to the client at your login system."
                        value={provider.redirectUrl}
                    />
                </SettingsRows>
            </SettingsSection>

            {provider.domainVerified ? (
                <SettingsSection title="Domain">
                    <p className="text-sm">
                        Domain verified. Admins allow members on {domain} to sign in with SSO in Users.
                    </p>
                </SettingsSection>
            ) : (
                <DnsStepSection provider={provider} />
            )}

            <DangerZone>
                <DangerZoneRow
                    description="Delete this sign-in provider. Members on its domain keep their accounts."
                    buttonLabel="Delete provider"
                    onClick={() => setConfirmRemove(true)}
                />
            </DangerZone>
            <ConfirmDialog
                size="lg"
                open={confirmRemove}
                onOpenChange={setConfirmRemove}
                title="Delete provider"
                description={
                    <>
                        Delete the sign-in provider for <strong>{domain}</strong>? Members who sign in through it are
                        signed out. They have no Eigen password, so they can't sign in from a browser until an admin
                        sets one. App passwords keep working, and {domain} stays a member domain.
                        <span className="mt-2 block">
                            To use SSO on {domain} again, add the provider again, verify the domain with a new TXT
                            record, and have an admin allow existing members again.
                        </span>
                    </>
                }
                onConfirm={handleRemove}
                confirmText="Delete"
                destructive
            />
        </div>
    );
}

function DnsStepSection({ provider }: { provider: SsoProvider }) {
    const { data: step, isError } = useSsoDnsStep(provider);
    let body = <LoadingState />;
    if (step) body = <DnsStep provider={provider} step={step} />;
    else if (isError) body = <ErrorState message={`Could not load the DNS record for ${provider.domain}.`} />;

    return <SettingsSection title="Verify the domain">{body}</SettingsSection>;
}

function DnsStep({ provider, step: { record, guests } }: { provider: SsoProvider; step: SsoDnsStep }) {
    const check = useCheckSsoDnsRecord(provider.providerId);
    const [confirming, setConfirming] = useState(false);

    return (
        <div className="space-y-4 text-sm">
            {record && (
                <>
                    <p className="text-muted-foreground">
                        Add this TXT record to the DNS of {provider.domain}. Until it is checked, nobody signs in
                        through this provider.
                    </p>
                    <SettingsRows wideControls>
                        <CopyInput label="Name" value={record.name} />
                        <CopyInput label="Value" value={record.value} />
                    </SettingsRows>
                </>
            )}
            {guests.length > 0 && (
                <>
                    <p className="text-muted-foreground">
                        These guests have addresses on {provider.domain}. Once the domain is verified, those addresses
                        belong to members, so the check deletes these guests.
                    </p>
                    <GuestList guests={guests} />
                </>
            )}
            <Button
                size="sm"
                pending={check.isPending}
                onClick={() => (guests.length > 0 ? setConfirming(true) : check.mutate())}
            >
                Check record
            </Button>
            <ConfirmDialog
                open={confirming}
                onOpenChange={setConfirming}
                title={guests.length === 1 ? 'Delete guest' : 'Delete guests'}
                description={
                    <>
                        Check the record and delete{' '}
                        {guests.length === 1 ? 'this guest' : `these ${guests.length} guests`},{' '}
                        <strong>{new Intl.ListFormat('en').format(guests.map((guest) => guest.name))}</strong>? This
                        cannot be undone.
                    </>
                }
                confirmText="Delete"
                destructive
                onConfirm={() => check.mutateAsync()}
            />
        </div>
    );
}

function GuestList({ guests }: { guests: readonly AdminUserRow[] }) {
    return (
        <ul className="space-y-1">
            {guests.map((guest) => (
                <li key={guest.id} className="flex min-w-0 items-baseline gap-2">
                    <span className="truncate">{guest.name}</span>
                    <span className="truncate text-muted-foreground">{guest.email}</span>
                </li>
            ))}
        </ul>
    );
}
