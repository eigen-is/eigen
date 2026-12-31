// The Admin users page's two reads: every account with its role and teams, and how much each home stores of what it
// may. Any change to the users, such as a create, a delete or a role change, refreshes both. A finished backup job or a
// changed quota refreshes the second alone.

import { useQuery } from '@tanstack/react-query';
import { settingsApi } from '@workspace/lib/api';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import type { HomeSizeResponse } from '@workspace/lib/types/settings';
import { AppError } from '../../api-error';
import { useIsGuest } from '../../auth/hooks/use-is-guest';
import { adminKeys } from './keys';

export function useAdminUserList() {
    const isGuest = useIsGuest();
    return useQuery({
        queryKey: adminKeys.usersList(),
        queryFn: async (): Promise<AdminUserRow[]> => {
            const response = await settingsApi.users.get();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        enabled: !isGuest,
        staleTime: STALE_TIME.TWO_MINUTES,
    });
}

export function useAdminUsersUsage() {
    const isGuest = useIsGuest();
    return useQuery({
        queryKey: adminKeys.usersUsage(),
        queryFn: async (): Promise<Record<string, HomeSizeResponse>> => {
            const response = await settingsApi.users.usage.get();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        enabled: !isGuest,
        // Sizing every home is disk work on the server, so the users page keeps the answer until a change refreshes it.
        staleTime: STALE_TIME.ONE_DAY,
    });
}
