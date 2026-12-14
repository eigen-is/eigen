// The whole-server backups on the owner's Backups page, in the panel a user's and a team's backups have too: a new one at
// a level, the jobs that run and the archives on disk with their restore, upload and delete. A restore runs on the
// server, so its dialog shows the commands to run there.

import {
    useDeleteServerArchive,
    useServerArchives,
    useServerBackupJobs,
    useStartServerBackup,
    useUploadServerArchive,
} from '@workspace/lib/admin';
import { BACKUP_LEVEL_NAMES } from '@workspace/lib/constants/backup';
import type { BackupLevel } from '@workspace/lib/types/backup';
import { BACKUP_LEVELS } from '@workspace/lib/types/backup';
import { canUploadServerArchive } from '@workspace/lib/validation';
import { Button } from '@workspace/ui/components/button';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { SettingRow } from '@workspace/ui/components/layout/app';
import { OptionSelect } from '@workspace/ui/components/option-select';
import { useDialogValue } from '@workspace/ui/hooks/use-dialog-value';
import { useState } from 'react';
import { BackupPanel } from './backup-panel';
import { DetailList } from './detail-list';
import { RestoreServerDialog } from './restore-server-dialog';
import { ServerArchiveRow } from './server-archive-row';

// Back up now, upload and delete act at once. An archive has no download: it leaves the server by scp or through the
// bucket. Upload goes by the upload setting as saved, which is what its route checks.
export function ServerArchivesSection({ uploadSaved }: { uploadSaved: boolean }) {
    const [level, setLevel] = useState<BackupLevel>('full');
    const deleteDialog = useDialogValue<string>();
    const deleting = deleteDialog.value;
    const restoreDialog = useDialogValue<string>();
    const restoring = restoreDialog.value;

    const { data, isLoading, isError } = useServerArchives();
    const archives = data?.archives ?? [];
    const { data: jobs = [], isError: jobsFailed } = useServerBackupJobs();
    const startBackup = useStartServerBackup();
    const uploadArchive = useUploadServerArchive();
    const deleteArchive = useDeleteServerArchive();

    const levels = BACKUP_LEVELS.filter((option) => option !== 'full-s3' || !!data?.hasS3Mounts);
    // The last S3 mount can go while the page is open.
    const shownLevel = levels.includes(level) ? level : 'full';
    // Newest first. An upload starts as its backup ends and can run beside the next one, so every running job gets
    // its line, and so does the newest of each kind that ended.
    const shown = jobs.filter(
        (job) =>
            job.state === 'running' ||
            job === jobs.find((other) => other.kind === job.kind && other.state !== 'running'),
    );
    const backingUp = jobs.some((job) => job.state === 'running' && job.kind === 'server-backup');

    return (
        <>
            <BackupPanel
                title="Server backups"
                description="A backup holds everything of this server: every user and team, its databases and its settings. It is not encrypted, so keep it somewhere safe."
                controls={
                    <SettingRow
                        label="New backup"
                        description={
                            levels.length > 1
                                ? 'Full leaves out the files in S3 buckets, and Full + S3 copies those too.'
                                : 'Everyone can keep working while it is made.'
                        }
                    >
                        <div className="flex items-center gap-2">
                            {levels.length > 1 && (
                                <OptionSelect
                                    aria-label="What to back up"
                                    value={shownLevel}
                                    onChange={setLevel}
                                    options={levels.map((value) => ({ value, label: BACKUP_LEVEL_NAMES[value] }))}
                                />
                            )}
                            <Button
                                variant="outline"
                                disabled={backingUp || startBackup.isPending}
                                onClick={() => startBackup.mutate(shownLevel)}
                            >
                                Back up now
                            </Button>
                        </div>
                    </SettingRow>
                }
                jobs={shown}
                jobsFailed={jobsFailed}
                isLoading={isLoading}
                isError={isError || !data}
                isEmpty={archives.length === 0}
            >
                <DetailList>
                    {archives.map((archive) => (
                        <ServerArchiveRow
                            key={archive.name}
                            archive={archive}
                            uploadable={canUploadServerArchive(archive, { uploadEnabled: uploadSaved, jobs })}
                            onRestore={() => restoreDialog.openDialog(archive.name)}
                            onUpload={() => uploadArchive.mutate(archive.name)}
                            onDelete={() => deleteDialog.openDialog(archive.name)}
                        />
                    ))}
                </DetailList>
            </BackupPanel>

            {restoring && (
                <RestoreServerDialog open={restoreDialog.open} onOpenChange={restoreDialog.setOpen} name={restoring} />
            )}
            {deleting && (
                <ConfirmDialog
                    open={deleteDialog.open}
                    onOpenChange={deleteDialog.setOpen}
                    title="Delete server backup"
                    description={
                        <>
                            Delete <strong>{deleting}</strong>? This cannot be undone.
                        </>
                    }
                    onConfirm={() => deleteArchive.mutateAsync(deleting)}
                    confirmText="Delete"
                    destructive
                />
            )}
        </>
    );
}
