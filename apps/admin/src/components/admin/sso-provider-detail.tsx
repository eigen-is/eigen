// The detail of one sign-in provider on the owner's single sign-on page: its issuer and the redirect address the
// owner registers at the login system, then the DNS step that proves its domain, and a danger zone that deletes it.
// The step shows the TXT record to set and the guests on the domain, whom the check deletes once the owner confirmed
// them. The toolbar above it changes the client secret.

import { useNavigate } from '@tanstack/react-router';
import { useCheckSsoDnsRecord, useRemoveSsoProvider, useSsoDnsStep } from '@workspace/lib/settings';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import type { SsoProvider } from '@workspace/lib/types/sso';
import { Button } from '@workspace/ui/components/button';
import { Checkbox } from '@workspace/ui/components/checkbox';
import { CopyInput } from '@workspace/ui/components/copy-input';
import { DangerZone } from '@workspace/ui/components/delete/danger-zone';
import { Label } from '@workspace/ui/components/label';
import { DetailSection } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { Separator } from '@workspace/ui/components/separator';
import { KeyRound } from 'lucide-react';
import { useId, useState } from 'react';
import { ChangeSsoSecretDialog } from './change-sso-secret-dialog';
import { ProvenBadge } from './sso-providers-table';

type SsoProviderDetailProps = {
    provider: SsoProvider;
};

export function SsoProviderDetailToolbar({ provider }: SsoProviderDetailProps) {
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

export function SsoProviderDetail({ provider }: SsoProviderDetailProps) {
    const removeProvider = useRemoveSsoProvider();
    const navigate = useNavigate();
    const { domain } = provider;

    const handleRemove = async () => {
        await removeProvider.mutateAsync(provider.providerId);
        await navigate({ to: '/sso', search: {} });
    };

    return (
        <div className="space-y-6">
            <div className="flex items-center gap-3">
                <h2 className="truncate text-lg font-semibold">{domain}</h2>
                <ProvenBadge provider={provider} />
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
                        <p>Domain proven. Admins allow members on {domain} to sign in with SSO in Users.</p>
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
                        provider again, prove the domain with a new TXT record, and an admin allows them again. App
                        passwords keep working, and {domain} stays a member domain. Accounts that SSO created have no
                        password until an admin sets one.
                    </>
                }
                onConfirm={handleRemove}
            />
        </div>
    );
}

function DnsStepSection({ provider }: SsoProviderDetailProps) {
    const { data: step } = useSsoDnsStep(provider);
    const check = useCheckSsoDnsRecord(provider.providerId);
    // The guest list the owner confirmed, so a list read again after a failed check needs a new confirmation.
    const [confirmedFor, setConfirmedFor] = useState<string | null>(null);
    const confirmId = useId();

    if (!step) return null;

    const guests = step.guests;
    const guestKey = guests.map((g) => g.id).join(' ');
    const confirmed = guests.length === 0 || confirmedFor === guestKey;

    return (
        <>
            <Separator />
            <DetailSection label="Prove the domain">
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
                                These guests have addresses on {provider.domain}. Once the domain is proven, those
                                addresses belong to members, so the check deletes these guests.
                            </p>
                            <GuestList guests={guests} />
                            <div className="flex items-center gap-2">
                                <Checkbox
                                    id={confirmId}
                                    checked={confirmed}
                                    onCheckedChange={(checked) => setConfirmedFor(checked === true ? guestKey : null)}
                                />
                                <Label htmlFor={confirmId} className="text-sm font-normal">
                                    Delete {guests.length === 1 ? 'this guest' : `these ${guests.length} guests`}
                                </Label>
                            </div>
                        </>
                    )}
                    <Button
                        size="sm"
                        disabled={!confirmed}
                        pending={check.isPending}
                        onClick={() =>
                            check.mutate(
                                guests.map((g) => g.id),
                                { onError: () => setConfirmedFor(null) },
                            )
                        }
                    >
                        Check record
                    </Button>
                </div>
            </DetailSection>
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
