// The list of the owner's sign-in providers on the single sign-on page, with the toolbar above it that searches the
// list by domain or issuer and adds a provider, as the empty list's button does. The table follows the teams table:
// sortable headers, a badge that says whether each domain is verified, and an issuer column that appears as the list
// grows wider. A click on a row opens that provider's detail, which shows the same badge.

import type { SsoProvider } from '@workspace/lib/types/sso';
import { Avatar, AvatarFallback } from '@workspace/ui/components/avatar';
import { Badge } from '@workspace/ui/components/badge';
import { Button } from '@workspace/ui/components/button';
import { EmptyState, LIST_SCROLL_ID } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { SearchBar } from '@workspace/ui/components/search-bar/search-bar';
import type { SortDir } from '@workspace/ui/components/sort-header';
import { nextSortDir, SortHeader, SortHeaderRow } from '@workspace/ui/components/sort-header';
import { cn } from '@workspace/ui/lib/utils';
import { Building2, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { AddSsoProviderDialog } from './add-sso-provider-dialog';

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
                maxWidth="full"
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

type SortCol = 'domain' | 'issuer' | 'status';
type SortState = { col: SortCol; dir: SortDir };

const DEFAULT_DIR: Record<SortCol, SortDir> = { domain: 'asc', issuer: 'asc', status: 'asc' };

const gridCols = cn('grid-cols-[minmax(0,1fr)_110px]', '@[550px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_110px]');
const issuerVisibility = 'hidden @[550px]:flex';

// The issuer is the login system's own https address, so it parses, and its host comes lowercase like the domain.
const issuerHost = (provider: SsoProvider) => new URL(provider.issuer).host;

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
    const [sort, setSort] = useState<SortState>({ col: 'domain', dir: 'asc' });

    const handleSort = (col: SortCol) => {
        setSort((prev) => ({ col, dir: nextSortDir(col, prev.col, prev.dir, DEFAULT_DIR).dir }));
    };

    const visible = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        const filtered = q
            ? providers.filter((provider) => provider.domain.includes(q) || issuerHost(provider).includes(q))
            : providers;
        const compare = (a: SsoProvider, b: SsoProvider): number => {
            switch (sort.col) {
                case 'domain':
                    return a.domain.localeCompare(b.domain);
                case 'issuer':
                    return issuerHost(a).localeCompare(issuerHost(b));
                case 'status':
                    return Number(a.domainVerified) - Number(b.domainVerified);
            }
        };
        const factor = sort.dir === 'asc' ? 1 : -1;
        return [...filtered].sort((a, b) => compare(a, b) * factor);
    }, [providers, searchQuery, sort]);

    if (visible.length === 0) {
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
        <div
            data-scroll-restoration-id={LIST_SCROLL_ID}
            className="@container flex-1 overflow-auto relative w-full text-sm focus:outline-none"
        >
            <SortHeaderRow className={gridCols}>
                <SortHeader
                    label="Domain"
                    active={sort.col === 'domain'}
                    dir={sort.dir}
                    onClick={() => handleSort('domain')}
                    className="flex pr-2"
                />
                <SortHeader
                    label="Issuer"
                    active={sort.col === 'issuer'}
                    dir={sort.dir}
                    onClick={() => handleSort('issuer')}
                    className={cn('pr-2', issuerVisibility)}
                />
                <SortHeader
                    label="Status"
                    active={sort.col === 'status'}
                    dir={sort.dir}
                    onClick={() => handleSort('status')}
                    className="flex pr-2"
                />
            </SortHeaderRow>

            {visible.map((provider) => (
                <button
                    key={provider.providerId}
                    type="button"
                    onClick={() => onRowClick(provider.providerId)}
                    className={cn(
                        'grid w-full app-gutter-x items-center text-left eigen-list-item',
                        gridCols,
                        activeProviderId === provider.providerId && 'eigen-list-item-active',
                    )}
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
