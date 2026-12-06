// The detail of one sign-in provider on the owner's single sign-on page: its issuer and the redirect address the
// owner registers at the login system, then the DNS step that proves its domain, and a danger zone that deletes it.
// The step shows the TXT record to set and the guests on the domain, whom the check deletes once the owner confirms
// it. The toolbar above it changes the client secret.

import { useCheckSsoDnsRecord, useRemoveSsoProvider, useSsoDnsStep } from '@workspace/lib/settings';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import type { SsoProvider } from '@workspace/lib/types/sso';
import { Button } from '@workspace/ui/components/button';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { CopyInput } from '@workspace/ui/components/copy-input';
import { DangerZone } from '@workspace/ui/components/delete/danger-zone';
import { DetailSection } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { Separator } from '@workspace/ui/components/separator';
import { useDialogValue } from '@workspace/ui/hooks/use-dialog-value';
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
    const { domain } = provider;

    const handleRemove = async () => {
        await removeProvider.mutateAsync(provider.providerId);
        onRemoved();
    };

    return (
        <div className="space-y-6">
            <div className="flex items-center gap-3">
                <h2 className="truncate text-xl font-medium">{domain}</h2>
                <VerifiedBadge provider={provider} />
            </div>

            <div className="space-y-4">
                <CopyInput label="Issuer" value={provider.issuer} />
                <CopyInput label="Redirect address" value={provider.redirectUrl} />
                <p className="text-xs text-muted-foreground">
                    Add the redirect address to the client at your login system.
                </p>
            </div>

            {provider.domainVerified ? (
                <>
                    <Separator />
                    <DetailSection label="Domain">
                        <p>Domain verified. Admins allow members on {domain} to sign in with SSO in Users.</p>
                    </DetailSection>
                </>
            ) : (
                <DnsStepSection provider={provider} />
            )}

            {/* DangerZone brings its own top rule. */}
            <DangerZone
                description="Delete this sign-in provider. Members on its domain keep their accounts."
                buttonLabel="Delete provider"
                confirmTitle="Delete provider"
                confirmDescription={
                    <>
                        Delete the sign-in provider for <strong>{domain}</strong>? People who signed in through it are
                        signed out and their SSO logins are deleted. Nobody on {domain} can use SSO until you add the
                        provider again and verify the domain with a new TXT record, and existing members need an admin
                        to allow them again. App passwords keep working, and {domain} stays a member domain. Accounts
                        that SSO created have no password until an admin sets one.
                    </>
                }
                onConfirm={handleRemove}
            />
        </div>
    );
}

function DnsStepSection({ provider }: { provider: SsoProvider }) {
    const { data: step } = useSsoDnsStep(provider);
    const check = useCheckSsoDnsRecord(provider.providerId);
    // The guests the confirmation shows, so a list that changes under it never deletes one the owner didn't see.
    const confirm = useDialogValue<readonly AdminUserRow[]>();
    const confirming = confirm.value;

    if (!step) return null;

    const guests = step.guests;

    return (
        <>
            <Separator />
            <DetailSection label="Verify the domain">
                <div className="space-y-4">
                    {step.record && (
                        <>
                            <p className="text-muted-foreground">
                                Add this TXT record to the DNS of {provider.domain}. Until it is checked, nobody signs
                                in through this provider.
                            </p>
                            <CopyInput label="Name" value={step.record.name} />
                            <CopyInput label="Value" value={step.record.value} />
                        </>
                    )}
                    {guests.length > 0 && (
                        <>
                            <p className="text-muted-foreground">
                                These guests have addresses on {provider.domain}. Once the domain is verified, those
                                addresses belong to members, so the check deletes these guests.
                            </p>
                            <GuestList guests={guests} />
                        </>
                    )}
                    <Button
                        size="sm"
                        pending={check.isPending}
                        onClick={() => (guests.length > 0 ? confirm.openDialog(guests) : check.mutate([]))}
                    >
                        Check record
                    </Button>
                </div>
            </DetailSection>
            {confirming && (
                <ConfirmDialog
                    open={confirm.open}
                    onOpenChange={confirm.setOpen}
                    title={confirming.length === 1 ? 'Delete guest' : 'Delete guests'}
                    description={
                        <>
                            Check the record and delete{' '}
                            {confirming.length === 1 ? 'this guest' : `these ${confirming.length} guests`},{' '}
                            <strong>{new Intl.ListFormat('en').format(confirming.map((g) => g.name))}</strong>?
                        </>
                    }
                    confirmText="Delete"
                    destructive
                    onConfirm={async () => {
                        await check.mutateAsync(confirming.map((g) => g.id));
                    }}
                />
            )}
        </>
    );
}

function GuestList({ guests }: { guests: readonly AdminUserRow[] }) {
    return (
        <ul className="space-y-1">
            {guests.map((g) => (
                <li key={g.id} className="flex min-w-0 items-baseline gap-2">
                    <span className="truncate">{g.name}</span>
                    <span className="truncate text-muted-foreground">{g.email}</span>
                </li>
            ))}
        </ul>
    );
}
