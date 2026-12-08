// The admin's hooks for backing up and restoring one user or team: the archives and safety copies of a home, the jobs
// that run, and the actions that back up, verify, restore, upload and delete. The backups folder on the server is the
// durable record: the SSE poke and the polling below only decide when to ask it again.

import type { QueryKey, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { backupApi, getBackupUploadUrl } from '@workspace/lib/api';
import { BACKUP_UPLOAD_MAX_BYTES, BACKUP_UPLOAD_MAX_LABEL } from '@workspace/lib/constants/backup';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { BackupArtifact, BackupJob, BackupSafetyCopy } from '@workspace/lib/types/backup';
import { parseBackupArtifactName } from '@workspace/lib/validation';
import { useEffect, useRef } from 'react';
import { AppError, onMutationError } from '../../api-error';
import { useIsGuest } from '../../auth/hooks/use-is-guest';
import { adminKeys, backupKeys, invalidateBackup } from './keys';

// While a job of this home runs, the job list polls. The SSE poke reaches every admin's home, but an admin who
// restores their own home stops receiving it while the restore runs. The artifact list learns of the end from the
// effect below, which runs when the job stops. A second poll on the job cache would be a second mechanism.
const JOB_POLL_MS = 2000;

function hasRunningJob(jobs: BackupJob[] | undefined): boolean {
    return !!jobs?.some((job) => job.state === 'running');
}

export function useBackupArtifacts(ownerId: string) {
    const isGuest = useIsGuest();
    return useQuery({
        queryKey: backupKeys.artifacts(ownerId),
        queryFn: async (): Promise<{ artifacts: BackupArtifact[]; safetyCopies: BackupSafetyCopy[] }> => {
            const response = await backupApi.artifacts.get({ query: { ownerId } });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        enabled: !!ownerId && !isGuest,
        staleTime: STALE_TIME.TWO_MINUTES,
    });
}

// `listKey` is the list a finished job changes: the home's artifacts, or the server archives.
export function useBackupJobs(
    ownerId: string,
    listKey: QueryKey = backupKeys.artifacts(ownerId),
): UseQueryResult<BackupJob[]> {
    const isGuest = useIsGuest();
    const queryClient = useQueryClient();
    const query = useQuery({
        queryKey: backupKeys.jobs(ownerId),
        queryFn: async (): Promise<BackupJob[]> => {
            const response = await backupApi.jobs.get({ query: { ownerId } });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        enabled: !!ownerId && !isGuest,
        staleTime: STALE_TIME.THIRTY_SECONDS,
        refetchInterval: (query) => (hasRunningJob(query.state.data) ? JOB_POLL_MS : false),
    });

    // A job's artifact or safety copy exists from the moment the job leaves `running`. That is also the moment the
    // job list stops polling, so the refetch is asked for here. An interval would clear on the same render.
    const running = hasRunningJob(query.data);
    const wasRunning = useRef(false);
    useEffect(() => {
        if (wasRunning.current && !running) {
            queryClient.invalidateQueries({ queryKey: listKey });
            // A restore changes a home's size, which the users page otherwise keeps for a day.
            queryClient.invalidateQueries({ queryKey: adminKeys.usersUsage() });
        }
        wasRunning.current = running;
    }, [running, listKey, queryClient]);

    return query;
}

export function useStartBackup(ownerId: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (): Promise<{ jobId: string }> => {
            const response = await backupApi.home({ ownerId }).post();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => invalidateBackup(queryClient, ownerId),
        onError: onMutationError,
    });
}

// No ownerId of its own: the home an upload belongs to is the one named in the file, so an archive
// of another home refreshes that home's list and not the pane that happened to send it.
export function useUploadBackup() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (file: File): Promise<{ name: string; ownerId: string }> => {
            // The name the bytes land under, judged by the same grammar the route judges it by, so a
            // file the server would refuse never leaves the browser.
            const parsed = parseBackupArtifactName(file.name);
            if (!parsed) throw new Error(`'${file.name}' is not the name of an Eigen backup archive`);
            // Both sizes are the route's 413, said before a long upload starts. On an empty file that 413 names the
            // maximum size, which says nothing about what is wrong with it.
            if (file.size === 0) throw new Error(`'${file.name}' is empty`);
            if (file.size > BACKUP_UPLOAD_MAX_BYTES) {
                throw new Error(
                    `Archives over ${BACKUP_UPLOAD_MAX_LABEL} must be copied into the server's backups folder (EIGEN_BACKUPS_DIR) by hand`,
                );
            }
            // Raw body, not JSON, and the name in the query: see getBackupUploadUrl. fetch fills in
            // the Content-Length the route checks the bytes against.
            const response = await fetch(getBackupUploadUrl(file.name), {
                method: 'POST',
                body: file,
                credentials: 'include',
            });
            if (!response.ok) {
                throw new AppError({
                    status: response.status,
                    error: { status: response.status, value: await response.text() },
                });
            }
            // The route lands the bytes under the name it was given, so there is nothing to read back.
            return { name: file.name, ownerId: parsed.ownerId };
        },
        onSuccess: (data) => invalidateBackup(queryClient, data.ownerId),
        onError: onMutationError,
    });
}

export function useVerifyBackup(ownerId: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (name: string): Promise<{ jobId: string }> => {
            const response = await backupApi.artifacts({ name }).verify.post();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => invalidateBackup(queryClient, ownerId),
        onError: onMutationError,
    });
}

export function useRestoreBackup(ownerId: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (name: string): Promise<{ jobId: string }> => {
            const response = await backupApi.artifacts({ name }).restore.post({ ownerId });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => invalidateBackup(queryClient, ownerId),
        onError: onMutationError,
    });
}

export function useDeleteBackupArtifact(ownerId: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (name: string) => {
            const response = await backupApi.artifacts({ name }).delete();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => invalidateBackup(queryClient, ownerId),
        onError: onMutationError,
    });
}

export function useRestoreSafetyCopy(ownerId: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (name: string): Promise<{ jobId: string }> => {
            const response = await backupApi.safety({ ownerId })({ name }).restore.post();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => invalidateBackup(queryClient, ownerId),
        onError: onMutationError,
    });
}

export function useDeleteSafetyCopy(ownerId: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (name: string) => {
            const response = await backupApi.safety({ ownerId })({ name }).delete();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => invalidateBackup(queryClient, ownerId),
        onError: onMutationError,
    });
}
