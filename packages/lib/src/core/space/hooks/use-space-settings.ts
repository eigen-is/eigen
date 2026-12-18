// The user's personal settings, such as the theme, celebrations and Mail's signature and shortcuts, read and saved
// through the Space route. A setting that saves as it changes shows its result where it was changed, so its save
// says nothing; only an error toasts.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { spaceApi } from '@workspace/lib/api';
import { useAuth, useIsGuest } from '@workspace/lib/auth';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { AwayReply, EmailSignature, UserSettingsView } from '@workspace/lib/types/settings';
import { toast } from 'sonner';
import { AppError, onMutationError } from '../../api-error';
import { invalidateSpaceSettings, spaceKeys } from './keys';

export function useSpaceSettings() {
    const { user } = useAuth();
    const isGuest = useIsGuest();
    const ownerId = user?.id ?? '';

    return useQuery({
        queryKey: spaceKeys.settings(ownerId),
        queryFn: async () => {
            const res = await spaceApi({ ownerId }).settings.get();
            if (res.error) throw new AppError(res);
            return res.data;
        },
        staleTime: STALE_TIME.FIVE_MINUTES,
        enabled: !!ownerId && !isGuest,
    });
}

export function useUpdateSpaceSettings() {
    return useSettingsMutation((settings: UserSettingsView) => settings);
}

// The signature and the away reply have a Save of their own, and their editor looks the same after it as before, so the
// save says it landed.
export function useSaveSignature() {
    return useSettingsMutation(
        (signature: EmailSignature) => ({ email: { signatures: [signature] } }),
        'Signature saved',
    );
}

export function useSaveAwayReply() {
    return useSettingsMutation((awayReply: AwayReply) => ({ email: { awayReply } }), 'Away reply saved');
}

function useSettingsMutation<Input>(toSettings: (input: Input) => UserSettingsView, savedMessage?: string) {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const ownerId = user?.id ?? '';

    return useMutation({
        mutationFn: async (input: Input) => {
            const res = await spaceApi({ ownerId }).settings.put(toSettings(input));
            if (res.error) throw new AppError(res);
            return res.data;
        },
        onSuccess: () => {
            invalidateSpaceSettings(queryClient, ownerId);
            if (savedMessage) toast.success(savedMessage);
        },
        onError: onMutationError,
    });
}
