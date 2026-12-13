// One UTC day of the server's security log, of one kind or of every kind, for Admin's Security log page. The server
// writes a line for every read, so the page reads a day when it shows it and not again behind the admin's back, such
// as when the event stream comes back and refreshes every query on screen. A failed read is not retried on its own.

import { useQuery } from '@tanstack/react-query';
import { settingsApi } from '@workspace/lib/api';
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
        // An invalidation skips a day that was read, as static data, and a gcTime of 0 drops it once it is off screen.
        // A failed read holds no data, so it is not static and an invalidation reads it again.
        staleTime: 'static',
        gcTime: 0,
        retry: false,
    });
}
