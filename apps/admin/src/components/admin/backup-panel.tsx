// The backups of the server, a user or a team in the Admin app, always in the same order: what a backup holds, the rows
// that make or bring one, the job that runs, and the backups themselves. The server's section and an account's section
// each fill it with their own rows and jobs, so the two read as one.

import type { BackupJob } from '@workspace/lib/types/backup';
import { LoadErrorState, LoadingState, SettingsRows, SettingsSection } from '@workspace/ui/components/layout/app';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { BackupJobStatus } from './backup-job-status';

type BackupPanelProps = {
    title: string;
    description: string;
    // SettingRows, such as New backup with its button. Absent for an admin who may make none.
    controls?: ReactNode;
    // A finished job keeps its line until it is dismissed.
    jobs: BackupJob[];
    jobsFailed: boolean;
    isLoading: boolean;
    // Only while there are no backups to show.
    error: Error | null;
    isEmpty: boolean;
    // DetailLists, newest backup first.
    children: ReactNode;
};

export function BackupPanel({
    title,
    description,
    controls,
    jobs,
    jobsFailed,
    isLoading,
    error,
    isEmpty,
    children,
}: BackupPanelProps) {
    const [dismissed, setDismissed] = useState<string[]>([]);

    let list = children;
    if (isLoading) list = <LoadingState />;
    else if (error) list = <LoadErrorState what="the backups" error={error} />;
    else if (isEmpty) list = <p className="text-sm text-muted-foreground">No backups yet.</p>;

    return (
        <SettingsSection title={title} description={description}>
            {controls && <SettingsRows>{controls}</SettingsRows>}
            {jobs
                .filter((job) => job.state === 'running' || !dismissed.includes(job.id))
                .map((job) => (
                    <BackupJobStatus key={job.id} job={job} onDismiss={() => setDismissed((ids) => [...ids, job.id])} />
                ))}
            {jobsFailed && <p className="text-xs text-destructive">Could not load the running backups.</p>}
            {list}
        </SettingsSection>
    );
}
