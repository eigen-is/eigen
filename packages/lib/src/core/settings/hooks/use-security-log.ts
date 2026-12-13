// One UTC day of the server's security log, of one kind or of every kind, for Admin's Security log page. Each day and
// kind is its own query, so stepping back to a day or tab already read shows it at once.

import { useQuery } from '@tanstack/react-query';
import { settingsApi } from '@workspace/lib/api';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { SecurityLogKind } from '@workspace/lib/types/security-log';
import { AppError } from '../../api-error';
import { settingsKeys } from './keys';

export function useSecurityLogDay(day: string, kind: SecurityLogKind | undefined) {
    return useQuery({
        queryKey: settingsKeys.securityLog(day, kind),
        queryFn: async () => {
            const res = await settingsApi['security-log']({ day }).get({ query: { kind } });
            if (res.error) throw new AppError(res);
            return res.data;
        },
        staleTime: STALE_TIME.ONE_MINUTE,
    });
}
