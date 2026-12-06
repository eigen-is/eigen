// The list of the owner's sign-in providers on the single sign-on page, one row per domain with a badge that says
// whether the domain is verified, and the toolbar above it whose + adds a provider. A click on a row opens that
// provider's detail, which shows the same badge. A server has a few providers at most, so the list has no search and
// no sort.

import type { SsoProvider } from '@workspace/lib/types/sso';
import { Badge } from '@workspace/ui/components/badge';
import { EmptyState } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { cn } from '@workspace/ui/lib/utils';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { AddSsoProviderDialog } from './add-sso-provider-dialog';

export function SsoProvidersToolbar({ onAdded }: { onAdded: (providerId: string) => void }) {
    const [showAddDialog, setShowAddDialog] = useState(false);
    return (
        <div className="flex items-center justify-end w-full gap-2">
            <TooltipButton
                icon={Plus}
                tooltipText="Add sign-in provider"
                className="shrink-0"
                onClick={() => setShowAddDialog(true)}
            />
            <AddSsoProviderDialog open={showAddDialog} onOpenChange={setShowAddDialog} onAdded={onAdded} />
        </div>
    );
}

type SsoProvidersTableProps = {
    providers: readonly SsoProvider[];
    activeProviderId?: string;
    onRowClick: (providerId: string) => void;
};

export function SsoProvidersTable({ providers, activeProviderId, onRowClick }: SsoProvidersTableProps) {
    if (providers.length === 0) {
        return <EmptyState message="No sign-in providers yet." />;
    }

    return (
        <div className="flex-1 overflow-auto relative w-full text-sm focus:outline-none">
            {providers.map((provider) => (
                <button
                    key={provider.providerId}
                    type="button"
                    onClick={() => onRowClick(provider.providerId)}
                    className={cn(
                        'flex w-full app-gutter-x items-center justify-between gap-2 py-2 text-left eigen-list-item',
                        activeProviderId === provider.providerId && 'eigen-list-item-active',
                    )}
                >
                    <span className="truncate font-medium text-foreground">{provider.domain}</span>
                    <VerifiedBadge provider={provider} />
                </button>
            ))}
        </div>
    );
}

export function VerifiedBadge({ provider }: { provider: SsoProvider }) {
    return provider.domainVerified ? (
        <Badge variant="secondary" className="text-xs">
            Verified
        </Badge>
    ) : (
        <Badge variant="outline" className="text-xs text-muted-foreground">
            Not verified
        </Badge>
    );
}
