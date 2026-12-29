// The server settings as the Admin app reads them, and the save of the pages that change only those, such as Guest
// access and Onboarding. Server settings itself saves through its own page hook, which also renames the organization.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { settingsApi } from '@workspace/lib/api';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import { toast } from 'sonner';
import { AppError, onMutationError } from '../../api-error';
import { invalidateServerSettings, settingsKeys } from './keys';

export function useServerSettings() {
    return useQuery({
        queryKey: settingsKeys.server(),
        queryFn: async () => {
            const res = await settingsApi.server.get();
            if (res.error) throw new AppError(res);
            return res.data;
        },
        staleTime: STALE_TIME.FIVE_MINUTES,
    });
}

export function useUpdateServerSettings() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async (body: Parameters<typeof settingsApi.server.put>[0]) => {
            const res = await settingsApi.server.put(body);
            if (res.error) throw new AppError(res);
            return res.data;
        },
        onSuccess: (_, body) => {
            invalidateServerSettings(queryClient);
            if (body?.appearance) reloadLook();
            toast.success('Server settings saved');
        },
        onError: onMutationError,
    });
}

// The server's look is a stylesheet of the page itself, so a saved one shows without a reload. The old one stays until
// the new one is there, or the page would show Eigen's own look between them.
function reloadLook(): void {
    const current = document.querySelector<HTMLLinkElement>('link#eigen-look');
    if (!current) return;
    const next = document.createElement('link');
    next.rel = 'stylesheet';
    next.id = current.id;
    const url = new URL(current.href);
    url.searchParams.set('saved', String(Date.now()));
    next.href = url.href;
    next.onload = () => current.remove();
    current.after(next);
}
