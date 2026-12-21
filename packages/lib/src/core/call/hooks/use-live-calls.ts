// The calls going on that the signed-in user may walk into, for Talk buttons and Meet's start page. The event stream
// says when to ask again.

import type { UseQueryResult } from '@tanstack/react-query';
import { skipToken, useQuery } from '@tanstack/react-query';
import { callsApi } from '@workspace/lib/api';
import { useAuth } from '@workspace/lib/auth';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import { useCallsEnabled } from '@workspace/lib/public';
import type { CallPlace, OngoingCall } from '@workspace/lib/types/call';
import { callPlaceKey } from '@workspace/lib/types/call';
import { AppError } from '../../api-error';
import { callKeys } from './keys';

export function useLiveCalls(): UseQueryResult<OngoingCall[]> {
    const { user } = useAuth();
    const callsEnabled = useCallsEnabled();
    const ownerId = user?.id;
    return useQuery({
        queryKey: callKeys.live(ownerId ?? ''),
        queryFn:
            callsEnabled && ownerId
                ? async () => {
                      const res = await callsApi({ ownerId }).live.get();
                      if (res.error) throw new AppError(res);
                      return res.data;
                  }
                : skipToken,
        staleTime: STALE_TIME.TWO_MINUTES,
    });
}

export function useLiveCallAt(place: CallPlace): OngoingCall | undefined {
    const { data: calls } = useLiveCalls();
    const key = callPlaceKey(place);
    return calls?.find((call) => callPlaceKey(call.place) === key);
}
