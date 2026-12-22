// A team's Drive mounts as the Admin app's team detail reads and edits them: the list, a new or changed mount, and a
// test and harden of a saved mount's bucket. The list holds no S3 secret, so an edit sends a blank one to keep it.

import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { teamApi } from '@workspace/lib/api';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { MountStorageType, S3Config } from '@workspace/lib/types/mount';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { S3CheckResult, S3HardenResult } from '@workspace/lib/types/settings';
import { AppError, onMutationError } from '../../api-error';
import { checkFailure, hardenFailure } from '../../settings/hooks/use-s3-check';
import { invalidateTeamMounts, teamKeys } from './keys';

export function useTeamMounts(teamId: string) {
    return useQuery({
        queryKey: teamKeys.mounts(teamId),
        queryFn: teamId
            ? async () => {
                  const res = await teamApi({ ownerId: teamOwnerId(teamId) }).mounts.get();
                  if (res.error) throw new AppError(res);
                  return res.data;
              }
            : skipToken,
        staleTime: STALE_TIME.FIVE_MINUTES,
    });
}

export function useAddTeamMount(teamId: string) {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async (body: {
            name: string;
            storageType?: MountStorageType;
            maxSizeMB?: number;
            s3Config?: S3Config;
        }) => {
            const res = await teamApi({ ownerId: teamOwnerId(teamId) }).mount.post(body);
            if (res.error) throw new AppError(res);
            return res.data;
        },
        onSuccess: () => invalidateTeamMounts(queryClient, teamId),
        onError: onMutationError,
    });
}

export function useUpdateTeamMount(teamId: string) {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async ({
            mountId,
            ...body
        }: {
            mountId: string;
            enabled?: boolean;
            maxSizeMB?: number;
            name?: string;
            s3Config?: S3Config;
        }) => {
            const res = await teamApi({ ownerId: teamOwnerId(teamId) })
                .mount({ mountId })
                .put(body);
            if (res.error) throw new AppError(res);
            return res.data;
        },
        onError: onMutationError,
        // The server may have saved the settings of a drive that then failed to open.
        onSettled: () => invalidateTeamMounts(queryClient, teamId),
    });
}

export function useCheckTeamMountS3(teamId: string) {
    return useMutation({
        mutationFn: async ({ mountId, ...config }: S3Config & { mountId: string }): Promise<S3CheckResult> => {
            const res = await teamApi({ ownerId: teamOwnerId(teamId) })
                .mount({ mountId })
                .s3check.post(config);
            if (res.error) return checkFailure(res);
            return res.data;
        },
        onError: onMutationError,
    });
}

export function useHardenTeamMountS3(teamId: string) {
    return useMutation({
        mutationFn: async ({
            mountId,
            ...body
        }: S3Config & { mountId: string; noncurrentDays: number }): Promise<S3HardenResult> => {
            const res = await teamApi({ ownerId: teamOwnerId(teamId) })
                .mount({ mountId })
                .s3harden.post(body);
            if (res.error) return hardenFailure(res);
            return res.data;
        },
        onError: onMutationError,
    });
}
