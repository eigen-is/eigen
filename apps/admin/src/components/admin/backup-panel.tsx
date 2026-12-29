// The backups of the server, a user or a team in the Admin app, always in the same order: what a backup holds, the rows
// that make or bring one, the job that runs, and the backups themselves. The server's section and an account's section
// each fill it with their own rows and jobs, so the two read as one.

import type { BackupJob } from '@workspace/lib/types/backup';
import { LoadStatus, SettingsRows, SettingsSection } from '@workspace/ui/components/layout/app';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { BackupJobStatus } from './backup-job-status';

type BackupPanelProps = {
    title: string;
    description: string;
    // SettingRows, such as New backup with its button. Absent for an admin who may make none.
    controls?: ReactNode;
    // A finished job keeps its line until it is dismissed or the backup it is about is gone.
    jobs: BackupJob[];
    jobsFailed: boolean;
    // Of every backup in the list, undefined until they are there or when they failed to load.
    names: readonly string[] | undefined;
    error: Error | null;
    // DetailLists, newest backup first.
    children: ReactNode;
};

export function BackupPanel({
    title,
    description,
    controls,
    jobs,
    jobsFailed,
    names,
    error,
    children,
}: BackupPanelProps) {
    const [dismissed, setDismissed] = useState<string[]>([]);

    let list = children;
    if (names === undefined) list = <LoadStatus what="the backups" error={error} />;
    else if (names.length === 0) list = <p className="text-sm text-muted-foreground">No backups yet.</p>;

    return (
        <SettingsSection title={title} description={description}>
            {controls && <SettingsRows>{controls}</SettingsRows>}
            {jobs
                .filter((job) => job.state === 'running' || !dismissed.includes(job.id))
                .filter((job) => !names || !isAboutGoneBackup(job, names))
                .map((job) => (
                    <BackupJobStatus key={job.id} job={job} onDismiss={() => setDismissed((ids) => [...ids, job.id])} />
                ))}
            {jobsFailed && <p className="text-xs text-destructive">Could not load the running backups.</p>}
            {list}
        </SettingsSection>
    );
}

// Whether a job made or checked a backup that is no longer in the list, such as one deleted since.
function isAboutGoneBackup({ kind, state, artifact }: BackupJob, names: readonly string[]): boolean {
    const madeOrChecked = kind === 'backup' || kind === 'verify' || kind === 'server-backup';
    return state === 'done' && madeOrChecked && !!artifact && !names.includes(artifact);
}
