// The list of the owner's sign-in providers on the single sign-on page, with the toolbar above it that searches the
// list by domain or issuer and adds a provider, as the empty list's button does. The table follows the teams table:
// sortable headers, arrow keys, a badge that says whether each domain is verified, and an issuer column that appears as the list
// grows wider. A click on a row opens that provider's detail, which shows the same badge.

import type { SsoProvider } from '@workspace/lib/types/sso';
import { Avatar, AvatarFallback } from '@workspace/ui/components/avatar';
import { Badge } from '@workspace/ui/components/badge';
import { Button } from '@workspace/ui/components/button';
import { EmptyState } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { SearchBar } from '@workspace/ui/components/search-bar/search-bar';
import { useKeyboardListNavigation } from '@workspace/ui/hooks/use-keyboard-list-navigation';
import { cn } from '@workspace/ui/lib/utils';
import { Building2, Plus } from 'lucide-react';
import { AddSsoProviderDialog } from './add-sso-provider-dialog';
import type { SortColumn } from './sort-table';
import { SortTable, SortTableRow, useSortTable } from './sort-table';

// The page owns whether Add sign-in provider is open, so the empty list's button opens this same dialog.
type SsoProvidersToolbarProps = {
    searchQuery: string;
    onSearchChange: (query: string) => void;
    addOpen: boolean;
    onAddOpenChange: (open: boolean) => void;
    onAdded: (providerId: string) => void;
};

export function SsoProvidersToolbar({
    searchQuery,
    onSearchChange,
    addOpen,
    onAddOpenChange,
    onAdded,
}: SsoProvidersToolbarProps) {
    return (
        <div className="flex items-center justify-between w-full gap-2">
            <SearchBar
                placeholder="Search providers..."
                value={searchQuery}
                onChange={onSearchChange}
                inputClassName="h-8 bg-background"
            />
            <TooltipButton
                icon={Plus}
                tooltipText="Add sign-in provider"
                className="shrink-0"
                onClick={() => onAddOpenChange(true)}
            />
            <AddSsoProviderDialog open={addOpen} onOpenChange={onAddOpenChange} onAdded={onAdded} />
        </div>
    );
}

const gridCols = cn('grid-cols-[minmax(0,1fr)_110px]', '@[550px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_110px]');
const issuerVisibility = 'hidden @[550px]:flex';

// The issuer is the login system's own https address, so it parses, and its host comes lowercase like the domain.
const issuerHost = (provider: SsoProvider) => new URL(provider.issuer).host;

const COLUMNS: SortColumn<SsoProvider>[] = [
    { label: 'Domain', dir: 'asc', value: (provider) => provider.domain, className: 'flex' },
    { label: 'Issuer', dir: 'asc', value: issuerHost, className: issuerVisibility },
    { label: 'Status', dir: 'asc', value: (provider) => Number(provider.domainVerified), className: 'flex' },
];
const searchFieldsOf = (provider: SsoProvider) => [provider.domain, issuerHost(provider)];

type SsoProvidersTableProps = {
    providers: readonly SsoProvider[];
    searchQuery: string;
    activeProviderId?: string;
    onRowClick: (providerId: string) => void;
    onAdd: () => void;
};

export function SsoProvidersTable({
    providers,
    searchQuery,
    activeProviderId,
    onRowClick,
    onAdd,
}: SsoProvidersTableProps) {
    const table = useSortTable(providers, COLUMNS, searchQuery, searchFieldsOf);
    const { selectedIndex, handleKeyDown } = useKeyboardListNavigation({
        ...table.list,
        activeId: activeProviderId,
        getId: (provider) => provider.providerId,
        onSelect: onRowClick,
    });

    if (table.list.items.length === 0) {
        return searchQuery ? (
            <EmptyState message="No sign-in providers match your search." />
        ) : (
            <EmptyState
                icon={<Building2 className="h-6 w-6" />}
                message="No sign-in providers yet"
                hint="Let people on your domain sign in with your organization's login system, such as authentik, Keycloak or Okta."
                action={<Button onClick={onAdd}>Add sign-in provider</Button>}
            />
        );
    }

    return (
        <SortTable table={table} gridCols={gridCols} onKeyDown={handleKeyDown}>
            {table.list.items.map((provider, index) => (
                <SortTableRow
                    key={provider.providerId}
                    index={index}
                    active={activeProviderId === provider.providerId}
                    cursor={selectedIndex === index}
                    onClick={() => onRowClick(provider.providerId)}
                    className={gridCols}
                >
                    <div className="flex min-w-0 items-center gap-3 py-2 pr-2">
                        <Avatar className="h-6 w-6">
                            <AvatarFallback className="text-muted-foreground">
                                <Building2 className="size-3.5" />
                            </AvatarFallback>
                        </Avatar>
                        <div className="truncate font-medium text-foreground">{provider.domain}</div>
                    </div>
                    <div className={cn('min-w-0 items-center text-muted-foreground pr-2', issuerVisibility)}>
                        <span className="truncate">{issuerHost(provider)}</span>
                    </div>
                    <div className="flex items-center pr-2">
                        <VerifiedBadge provider={provider} />
                    </div>
                </SortTableRow>
            ))}
        </SortTable>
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
