// The Admin app's single sign-on page, which only the server's owner reaches: the sign-in providers people on another
// domain sign in through, as a list like the teams page. The provider the URL's providerId names opens its detail
// beside the list, where the owner proves its domain, changes its client secret or deletes it.

import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useSsoProviders } from '@workspace/lib/settings';
import { EmptyState, ListDetailLayout } from '@workspace/ui/components/layout/app';
import { useDetailHistory } from '@workspace/ui/hooks/use-detail-history';
import { useState } from 'react';
import { ListPageStatus } from '../components/admin/list-page-status';
import { SsoProviderDetail, SsoProviderDetailToolbar } from '../components/admin/sso-provider-detail';
import { SsoProvidersTable, SsoProvidersToolbar } from '../components/admin/sso-providers-table';

type SsoSearch = {
    providerId?: string;
};

export const Route = createFileRoute('/_auth/_owner/sso')({
    component: SsoRoute,
    validateSearch: (search: Record<string, unknown>): SsoSearch => ({
        providerId: typeof search.providerId === 'string' ? search.providerId : undefined,
    }),
});

function SsoRoute() {
    const { providerId } = Route.useSearch();
    const navigate = useNavigate();
    const [searchQuery, setSearchQuery] = useState('');
    const [addOpen, setAddOpen] = useState(false);
    const { data: providers, error } = useSsoProviders();

    const detail = useDetailHistory<string>(providerId !== undefined, (next, { replace, state }) =>
        navigate({ to: '/sso', search: (prev) => ({ ...prev, providerId: next }), replace, state }),
    );

    const provider = providers?.find((p) => p.providerId === providerId);

    if (!providers) return <ListPageStatus what="sign-in providers" error={error} />;

    return (
        <ListDetailLayout
            listToolbar={
                <SsoProvidersToolbar
                    searchQuery={searchQuery}
                    onSearchChange={setSearchQuery}
                    addOpen={addOpen}
                    onAddOpenChange={setAddOpen}
                    onAdded={detail.open}
                />
            }
            detail={
                providerId &&
                (provider ? (
                    // key: each provider's detail starts fresh, without the last one's check in flight.
                    <SsoProviderDetail key={provider.providerId} provider={provider} onRemoved={detail.close} />
                ) : (
                    <EmptyState message="Provider not found" />
                ))
            }
            detailToolbar={provider ? <SsoProviderDetailToolbar key={provider.providerId} provider={provider} /> : null}
            onClose={detail.close}
        >
            <SsoProvidersTable
                providers={providers}
                searchQuery={searchQuery}
                activeProviderId={providerId}
                onRowClick={detail.open}
                onAdd={() => setAddOpen(true)}
            />
        </ListDetailLayout>
    );
}
