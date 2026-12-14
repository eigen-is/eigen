// Hooks over the signed-in user's Home: what it stores, for the quota bars, and the teams the user is in, which the
// pickers, the sidebars and the mail accounts list.

import { useQuery } from '@tanstack/react-query';
import { homeApi } from '@workspace/lib/api';
import { useAuth } from '@workspace/lib/auth';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import { AppError } from '../../api-error';
import { homeKeys } from './keys';

export function useHomeSize() {
    const { user } = useAuth();
    const ownerId = user?.id ?? '';

    return useQuery({
        queryKey: homeKeys.size(ownerId),
        queryFn: async () => {
            const response = await homeApi({ ownerId }).size.get();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        staleTime: STALE_TIME.FIVE_MINUTES,
        enabled: !!ownerId,
    });
}

export function useMyTeams({ enabled = true } = {}) {
    const { user } = useAuth();
    const ownerId = user?.id ?? '';

    return useQuery({
        queryKey: homeKeys.myTeams(ownerId),
        queryFn: async () => {
            const response = await homeApi({ ownerId })['my-teams'].get();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        staleTime: STALE_TIME.TWO_MINUTES,
        enabled: enabled && !!ownerId,
    });
}
