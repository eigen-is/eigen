// The whole-server backups on the owner's Backups page: Back up now at a level, the jobs that run, the archives on
// disk with their upload and delete, and how to restore one. A restore runs on the server, so the page shows the
// commands to run there, each with a copy button.

import {
    useDeleteServerArchive,
    useServerArchives,
    useServerBackupJobs,
    useStartServerBackup,
    useUploadServerArchive,
} from '@workspace/lib/admin';
import { getIndexAppUrl } from '@workspace/lib/api';
import { BACKUP_LEVEL_NAMES } from '@workspace/lib/constants/backup';
import type { BackupLevel } from '@workspace/lib/types/backup';
import { BACKUP_LEVELS } from '@workspace/lib/types/backup';
import { canUploadServerArchive } from '@workspace/lib/validation';
import { Button } from '@workspace/ui/components/button';
import {
    CodeBlock,
    CodeBlockActions,
    CodeBlockContent,
    CodeBlockCopyButton,
} from '@workspace/ui/components/code-block';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { ErrorState, LoadingState, SettingsSection } from '@workspace/ui/components/layout/app';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select';
import { useDialogValue } from '@workspace/ui/hooks/use-dialog-value';
import { Archive } from 'lucide-react';
import { useState } from 'react';
import { BackupJobStatus } from './backup-job-status';
import { ServerArchiveRow } from './server-archive-row';

// Back up now, upload and delete act at once. An archive has no download: it leaves the server by scp or through the
// bucket. Upload goes by the upload setting as saved, which is what its route checks.
export function ServerArchivesSection({ uploadSaved }: { uploadSaved: boolean }) {
    const [level, setLevel] = useState<BackupLevel>('full');
    const deleteDialog = useDialogValue<string>();
    const deleting = deleteDialog.value;
    const [dismissed, setDismissed] = useState<string[]>([]);

    const { data, isLoading, isError } = useServerArchives();
    const { data: jobs = [], isError: jobsFailed } = useServerBackupJobs();
    const startBackup = useStartServerBackup();
    const uploadArchive = useUploadServerArchive();
    const deleteArchive = useDeleteServerArchive();

    const levels = BACKUP_LEVELS.filter((option) => option !== 'full-s3' || !!data?.hasS3Mounts);
    // The last S3 mount can go while the page is open.
    const shownLevel = levels.includes(level) ? level : 'full';
    // Newest first. An upload starts as its backup ends and can run beside the next one, so every running job gets
    // its line, and the newest of each kind that ended keeps its line until dismissed.
    const shown = jobs.filter(
        (job) =>
            job.state === 'running' ||
            (job === jobs.find((other) => other.kind === job.kind && other.state !== 'running') &&
                !dismissed.includes(job.id)),
    );
    const backingUp = jobs.some((job) => job.state === 'running' && job.kind === 'server-backup');

    return (
        <SettingsSection title="Server backups">
            <div className="flex items-center gap-2">
                <Select
                    value={shownLevel}
                    onValueChange={(next) => setLevel(levels.find((option) => option === next) ?? 'full')}
                >
                    <SelectTrigger size="sm" aria-label="What to back up">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {levels.map((option) => (
                            <SelectItem key={option} value={option}>
                                {BACKUP_LEVEL_NAMES[option]}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <Button
                    variant="outline"
                    size="sm"
                    disabled={backingUp || startBackup.isPending}
                    onClick={() => startBackup.mutate(shownLevel)}
                >
                    <Archive className="h-4 w-4 mr-1" />
                    Back up now
                </Button>
            </div>

            {shown.map((job) => (
                <BackupJobStatus key={job.id} job={job} onDismiss={() => setDismissed((ids) => [...ids, job.id])} />
            ))}
            {jobsFailed && <p className="text-xs text-destructive">Could not load the running backups.</p>}

            {isLoading ? (
                <LoadingState />
            ) : isError || !data ? (
                <ErrorState message="Could not load the server backups." />
            ) : data.archives.length === 0 ? (
                <p className="text-sm text-muted-foreground">No server backups yet.</p>
            ) : (
                <div className="space-y-2">
                    {data.archives.map((archive) => (
                        <ServerArchiveRow
                            key={archive.name}
                            archive={archive}
                            uploadable={canUploadServerArchive(archive, { uploadEnabled: uploadSaved, jobs })}
                            onUpload={() => uploadArchive.mutate(archive.name)}
                            onDelete={() => deleteDialog.openDialog(archive.name)}
                        />
                    ))}
                </div>
            )}
            <p className="text-xs text-muted-foreground">
                Backups stay in the backups folder of your Eigen install. Copy one off the server with{' '}
                <code>{'scp you@server:/opt/eigen/backups/<name> .'}</code> Each file under homes/ in a backup is the
                backup of one user or team: extract it into the backups folder to restore that one from its page.
            </p>
            <div className="space-y-1.5 text-xs text-muted-foreground">
                <p>
                    <strong>Restore</strong> runs on the server, not here: it replaces the server this page runs on. In
                    the install folder:
                </p>
                <CommandBlock command="./eigen restore <name>" />
                <p>On a new machine, with nothing set up:</p>
                <CommandBlock command="curl -fsSL https://eigen.is/install | sh -s -- restore <name>" />
                <p>
                    <code>./eigen rollback</code> puts back the backup the last update made.{' '}
                    <a
                        href={getIndexAppUrl('support/self-hosting/back-up-and-restore#put-a-backup-back')}
                        className="text-link hover:underline"
                    >
                        Put a backup back
                    </a>{' '}
                    in the help center.
                </p>
            </div>

            {deleting && (
                <ConfirmDialog
                    open={deleteDialog.open}
                    onOpenChange={deleteDialog.setOpen}
                    title="Delete server backup"
                    description={
                        <>
                            Permanently delete the backup <strong>{deleting}</strong>?
                        </>
                    }
                    onConfirm={async () => {
                        await deleteArchive.mutateAsync(deleting);
                    }}
                    confirmText="Delete"
                    destructive
                />
            )}
        </SettingsSection>
    );
}

// A command to run in a terminal on the server, with its copy button.
function CommandBlock({ command }: { command: string }) {
    return (
        <CodeBlock size="sm">
            <CodeBlockActions>
                <CodeBlockCopyButton value={command} />
            </CodeBlockActions>
            <CodeBlockContent>{command}</CodeBlockContent>
        </CodeBlock>
    );
}
