// The owner's hooks for the sign-in providers people on another domain sign in through, such as a company's
// authentik: list and add them, read and check the DNS record that proves a provider's domain, change a client secret
// and remove one. Admin's single sign-on page calls them. A check or a remove also changes who is a guest, which
// members may use SSO and which sign-on domains the public config lists, so it refreshes the users and the config too.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { settingsApi } from '@workspace/lib/api';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { SsoProvider, SsoProviderInput } from '@workspace/lib/types/sso';
import { toast } from 'sonner';
import { invalidateAdminUsers } from '../../admin/hooks/keys';
import { AppError, onMutationError } from '../../api-error';
import { useIsGuest } from '../../auth/hooks/use-is-guest';
import { invalidatePublicConfig } from '../../public/hooks/keys';
import { invalidateSsoProviderList, invalidateSsoProviders, ssoKeys } from './keys';

export function useSsoProviders() {
    const isGuest = useIsGuest();
    return useQuery({
        queryKey: ssoKeys.providers(),
        queryFn: async () => {
            const res = await settingsApi.sso.providers.get();
            if (res.error) throw new AppError(res);
            return res.data;
        },
        enabled: !isGuest,
        staleTime: STALE_TIME.FIVE_MINUTES,
    });
}

// A proven provider has no step left to show. The step lives only while its detail is open, since a provider added
// again gets the same id and a new token.
export function useSsoDnsStep(provider: SsoProvider) {
    return useQuery({
        queryKey: ssoKeys.dnsStep(provider.providerId),
        queryFn: async () => {
            const res = await settingsApi.sso.providers({ providerId: provider.providerId })['dns-record'].get();
            if (res.error) throw new AppError(res);
            return res.data;
        },
        enabled: !provider.domainVerified,
        staleTime: STALE_TIME.ONE_MINUTE,
        gcTime: 0,
    });
}

export function useAddSsoProvider() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (input: SsoProviderInput) => {
            const res = await settingsApi.sso.providers.post(input);
            if (res.error) throw new AppError(res);
            return res.data;
        },
        // The add resolves once the list holds the new provider, so its detail can open at once.
        onSuccess: () => invalidateSsoProviders(queryClient),
        onError: (error) => {
            if (!isRefusedSsoAdd(error)) onMutationError(error);
        },
    });
}

// A taken domain's 409 and a 400's long reason belong in the add form, where the owner can read and copy them.
export function isRefusedSsoAdd(error: unknown): error is AppError {
    return error instanceof AppError && (error.status === 400 || error.status === 409);
}

export function useCheckSsoDnsRecord(providerId: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async () => {
            const res = await settingsApi.sso.providers({ providerId })['dns-record'].check.post();
            if (res.error) throw new AppError(res);
            return res.data;
        },
        // A failed check may have written part of its work, such as the member domains, so every outcome reads the
        // providers, the step, the users and the public config's sign-on domains again.
        onSettled: () => {
            invalidateSsoProviders(queryClient);
            invalidateAdminUsers(queryClient);
            invalidatePublicConfig(queryClient);
        },
        onError: onMutationError,
    });
}

export function useChangeSsoClientSecret(providerId: string) {
    return useMutation({
        mutationFn: async (clientSecret: string) => {
            const res = await settingsApi.sso.providers({ providerId })['client-secret'].put({ clientSecret });
            if (res.error) throw new AppError(res);
            return res.data;
        },
        // The secret shows nowhere, so only the toast says it changed.
        onSuccess: () => {
            toast.success('Client secret saved');
        },
        onError: onMutationError,
    });
}

export function useRemoveSsoProvider() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (providerId: string) => {
            const res = await settingsApi.sso.providers({ providerId }).delete();
            if (res.error) throw new AppError(res);
            return res.data;
        },
        // A remove that failed halfway may have cleared the marks and ended sessions, so every outcome reads again.
        onSettled: () => {
            invalidateSsoProviderList(queryClient);
            invalidateAdminUsers(queryClient);
            invalidatePublicConfig(queryClient);
        },
        onError: onMutationError,
    });
}
