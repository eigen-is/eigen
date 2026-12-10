// The first-run setup as the Admin app's wizard runs it: whether setup is still required, the S3 test and harden on
// the setup link's token, and the save that completes it. A refused S3 test or harden comes back as its result.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { S3Config } from '@workspace/lib/types/mount';
import type { S3CheckResult, S3HardenResult } from '@workspace/lib/types/settings';
import { setupApi } from '../../api';
import { AppError, onMutationError } from '../../api-error';
import { checkFailure, hardenFailure } from '../../settings/hooks/use-s3-check';
import { adminKeys } from './keys';

export function useSetupStatus() {
    return useQuery({
        queryKey: adminKeys.setupStatus(),
        queryFn: async () => {
            const res = await setupApi.status.get();
            if (res.error) throw new AppError(res);
            return res.data;
        },
        staleTime: STALE_TIME.FIVE_MINUTES,
    });
}

// setupToken is the one-time token from the link ./eigen setup printed; every /setup write needs it.
export function useCompleteSetup(setupToken: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (input: Omit<Parameters<typeof setupApi.complete.post>[0], 'setupToken'>) => {
            const res = await setupApi.complete.post({ ...input, setupToken });
            if (res.error) throw new AppError(res);
            return res.data;
        },
        onSuccess: () => {
            // Mark stale without refetching, so the wizard's success card stays up until its reload CTA.
            queryClient.invalidateQueries({ queryKey: adminKeys.setupStatus(), refetchType: 'none' });
        },
        onError: onMutationError,
    });
}

// Mirrors useCheckS3Connection but hits the unauthenticated /setup route, which only
// answers while setup is still required. Returns the failure inline so the wizard can
// show it next to the form; a thrown network error still surfaces as a toast.
export function useCheckSetupS3(setupToken: string) {
    return useMutation({
        mutationFn: async (config: S3Config): Promise<S3CheckResult> => {
            const res = await setupApi.s3check.post({ ...config, setupToken });
            if (res.error) return checkFailure(res);
            return res.data;
        },
        onError: onMutationError,
    });
}

// The /setup twin of useHardenS3Bucket — hardening the bucket at the moment it is first
// configured, on the same first-run gate the wizard's connection check already uses.
export function useHardenSetupS3(setupToken: string) {
    return useMutation({
        mutationFn: async (input: S3Config & { noncurrentDays: number }): Promise<S3HardenResult> => {
            const res = await setupApi.s3harden.post({ ...input, setupToken });
            if (res.error) return hardenFailure(res);
            return res.data;
        },
        onError: onMutationError,
    });
}
