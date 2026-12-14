// The backups of one user or team in the Admin app's details, in the panel the server's backups have too: a new backup,
// an upload for the owner, the job that runs now, and the archives and safety copies with their verify, restore and
// delete. A team's archive holds its mounts' secrets, so only the owner creates or downloads one. Guests never reach it:
// the admin user list leaves them out and guest homes have their own route.

import {
    useBackupArtifacts,
    useBackupJobs,
    useDeleteBackupArtifact,
    useDeleteSafetyCopy,
    useIsOrgOwner,
    useRestoreBackup,
    useRestoreSafetyCopy,
    useStartBackup,
    useUploadBackup,
    useVerifyBackup,
} from '@workspace/lib/admin';
import { getBackupArtifactUrl } from '@workspace/lib/api';
import { formatFileSize } from '@workspace/lib/format';
import type { BackupArtifact, BackupSafetyCopy } from '@workspace/lib/types/backup';
import { parseOwnerId } from '@workspace/lib/types/owner';
import { BACKUP_ARTIFACT_EXTENSION, incompleteReason } from '@workspace/lib/validation';
import { Button } from '@workspace/ui/components/button';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { DropdownMenuItem } from '@workspace/ui/components/dropdown-menu';
import { SettingRow } from '@workspace/ui/components/layout/app';
import { useDialogValue } from '@workspace/ui/hooks/use-dialog-value';
import { Download, RotateCcw, ShieldCheck, Trash2 } from 'lucide-react';
import { useRef } from 'react';
import { BackupPanel } from './backup-panel';
import { BackupNote, BackupNotes, BackupRow, VerifyBadge, VerifyFailures } from './backup-row';
import { DetailList } from './detail-list';

const SAFETY_COPY_LABEL: Record<BackupSafetyCopy['kind'], string> = {
    'pre-restore': 'The account before a restore',
    'failed-restore': 'A restore that did not finish',
};

type ConfirmTarget = { name: string; ownerName: string };

// The four confirmations this pane asks for, one dialog for all of them. Each names what it acts on: a restore of
// the whole account names the account, the others the archive or copy.
const CONFIRM_COPY = {
    'restore-artifact': {
        title: 'Restore this account',
        description: ({ ownerName }: ConfirmTarget) => (
            <>
                Restore the account of <strong>{ownerName}</strong>? This replaces every file, mail and database of the
                account with the backup. The account is unavailable while the restore runs, every open page of it
                reloads, and the state it is in now is kept beside it as a safety copy.
            </>
        ),
        action: 'Restore',
    },
    'delete-artifact': {
        title: 'Delete backup',
        description: ({ name }: ConfirmTarget) => (
            <>
                Delete <strong>{name}</strong>? This cannot be undone.
            </>
        ),
        action: 'Delete',
    },
    'restore-copy': {
        title: 'Restore this safety copy',
        description: ({ name }: ConfirmTarget) => (
            <>
                Restore the copy <strong>{name}</strong>? The account goes back to the state this copy holds, and the
                state it is in now becomes a new safety copy beside it. Drive files on a remote mount are restored from
                the copy's own bucket objects.
            </>
        ),
        action: 'Restore',
    },
    'delete-copy': {
        title: 'Delete safety copy',
        description: ({ name }: ConfirmTarget) => (
            <>
                Delete <strong>{name}</strong>? It is the only record of the account as it was at that moment, and on a
                remote mount its own bucket objects are deleted too. This cannot be undone.
            </>
        ),
        action: 'Delete',
    },
};

type BackupConfirm = { kind: keyof typeof CONFIRM_COPY; name: string };

type BackupSectionProps = {
    ownerId: string;
    ownerName: string;
};

export function BackupSection({ ownerId, ownerName }: BackupSectionProps) {
    const confirmDialog = useDialogValue<BackupConfirm>();
    const confirm = confirmDialog.value;
    const fileInput = useRef<HTMLInputElement>(null);

    const { data, isLoading, isError } = useBackupArtifacts(ownerId);
    const { data: jobs = [], isError: jobsFailed } = useBackupJobs(ownerId);
    const startBackup = useStartBackup(ownerId);
    const isOwner = useIsOrgOwner();
    const isTeam = parseOwnerId(ownerId).type === 'team';
    const opensArchives = isOwner || !isTeam;
    const holder = isTeam ? 'team' : 'account';
    const uploadBackup = useUploadBackup();
    const verifyBackup = useVerifyBackup(ownerId);
    const restoreBackup = useRestoreBackup(ownerId);
    const restoreSafetyCopy = useRestoreSafetyCopy(ownerId);
    const deleteArtifact = useDeleteBackupArtifact(ownerId);
    const deleteSafetyCopy = useDeleteSafetyCopy(ownerId);

    // Newest first. The server runs one job per home at a time, so the newest job is the whole story.
    const latest = jobs[0];
    const running = latest?.state === 'running' ? latest : undefined;
    const artifacts = data?.artifacts ?? [];
    const safetyCopies = data?.safetyCopies ?? [];

    const runConfirmed = async ({ kind, name }: BackupConfirm) => {
        if (kind === 'restore-artifact') await restoreBackup.mutateAsync(name);
        else if (kind === 'delete-artifact') await deleteArtifact.mutateAsync(name);
        else if (kind === 'restore-copy') await restoreSafetyCopy.mutateAsync(name);
        else await deleteSafetyCopy.mutateAsync(name);
    };

    const handleUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) uploadBackup.mutate(file);
    };

    return (
        <>
            <BackupPanel
                title="Backups"
                description={`A backup holds everything of this ${holder}: its files, mail, calendars and storage keys. It is not encrypted, so keep it somewhere safe.`}
                controls={
                    opensArchives && (
                        <>
                            <SettingRow
                                label="New backup"
                                description={`The ${holder} keeps working while it is made.`}
                            >
                                <Button
                                    variant="outline"
                                    disabled={!!running || startBackup.isPending}
                                    onClick={() => startBackup.mutate()}
                                >
                                    Back up now
                                </Button>
                            </SettingRow>
                            {isOwner && (
                                <SettingRow
                                    label="Backup from a file"
                                    description={`One of this ${holder} that you downloaded before, or from another server.`}
                                >
                                    <Button
                                        variant="outline"
                                        disabled={!!running || uploadBackup.isPending}
                                        onClick={() => fileInput.current?.click()}
                                    >
                                        Upload backup
                                    </Button>
                                    <input
                                        ref={fileInput}
                                        type="file"
                                        accept={BACKUP_ARTIFACT_EXTENSION}
                                        className="hidden"
                                        onChange={handleUpload}
                                    />
                                </SettingRow>
                            )}
                        </>
                    )
                }
                jobs={latest ? [latest] : []}
                jobsFailed={jobsFailed}
                isLoading={isLoading}
                isError={isError || !data}
                isEmpty={artifacts.length + safetyCopies.length === 0}
            >
                {artifacts.length > 0 && (
                    <DetailList>
                        {artifacts.map((artifact) => (
                            <ArtifactRow
                                key={artifact.name}
                                artifact={artifact}
                                busy={!!running}
                                downloadable={opensArchives}
                                onVerify={() => verifyBackup.mutate(artifact.name)}
                                onRestore={() =>
                                    confirmDialog.openDialog({ kind: 'restore-artifact', name: artifact.name })
                                }
                                onDelete={() =>
                                    confirmDialog.openDialog({ kind: 'delete-artifact', name: artifact.name })
                                }
                            />
                        ))}
                    </DetailList>
                )}
                {safetyCopies.length > 0 && (
                    <DetailList title="Safety copies">
                        {safetyCopies.map((copy) => (
                            <SafetyCopyRow
                                key={copy.name}
                                copy={copy}
                                busy={!!running}
                                onRestore={() => confirmDialog.openDialog({ kind: 'restore-copy', name: copy.name })}
                                onDelete={() => confirmDialog.openDialog({ kind: 'delete-copy', name: copy.name })}
                            />
                        ))}
                    </DetailList>
                )}
            </BackupPanel>

            {confirm && (
                <ConfirmDialog
                    open={confirmDialog.open}
                    onOpenChange={confirmDialog.setOpen}
                    title={CONFIRM_COPY[confirm.kind].title}
                    description={CONFIRM_COPY[confirm.kind].description({ name: confirm.name, ownerName })}
                    onConfirm={() => runConfirmed(confirm)}
                    confirmText={CONFIRM_COPY[confirm.kind].action}
                    destructive
                />
            )}
        </>
    );
}

type ArtifactRowProps = {
    artifact: BackupArtifact;
    busy: boolean;
    downloadable: boolean;
    onVerify: () => void;
    onRestore: () => void;
    onDelete: () => void;
};

function ArtifactRow({ artifact, busy, downloadable, onVerify, onRestore, onDelete }: ArtifactRowProps) {
    // A mount the home had turned off whose storage could not be read: the archive holds nothing for
    // it, and the row says so rather than letting the admin assume it is in there.
    const skipped = artifact.manifest?.mounts.filter((mount) => mount.skipped) ?? [];
    // A metadata-only member of a whole-server archive: restoreHome refuses it, so the row says why
    // instead of offering it.
    const incomplete = artifact.manifest && incompleteReason(artifact.manifest);
    const restorable = artifact.verify.status !== 'failed' && !incomplete;
    const verify = { label: 'Verify', disabled: busy, onClick: onVerify };
    const restore = { label: 'Restore', disabled: busy, onClick: onRestore };
    return (
        <BackupRow
            createdAt={artifact.createdAt}
            detail={formatFileSize(artifact.bytes)}
            badges={<VerifyBadge verify={artifact.verify} />}
            // Without a manifest (an archive copied in by hand) nothing is known of what it holds. A verify writes one.
            primary={artifact.manifest ? (restorable ? restore : undefined) : verify}
            menu={
                <>
                    {artifact.manifest && (
                        <DropdownMenuItem disabled={busy} onSelect={onVerify}>
                            <ShieldCheck />
                            Verify again
                        </DropdownMenuItem>
                    )}
                    {downloadable && (
                        <DropdownMenuItem onSelect={() => window.open(getBackupArtifactUrl(artifact.name), '_blank')}>
                            <Download />
                            Download
                        </DropdownMenuItem>
                    )}
                    <DropdownMenuItem variant="destructive" disabled={busy} onSelect={onDelete}>
                        <Trash2 />
                        Delete
                    </DropdownMenuItem>
                </>
            }
        >
            {!artifact.manifest && (
                <BackupNote>Verify it first: nothing is known about this backup until then.</BackupNote>
            )}
            {incomplete && <BackupNote>This backup {incomplete}.</BackupNote>}
            {skipped.map((mount) => (
                <BackupNote key={mount.id}>
                    Skipped mount {mount.id}: {mount.skipped}
                </BackupNote>
            ))}
            {/* Still restorable: what it lacks, the live home cannot serve either. */}
            <BackupNotes tone="warning" title="Warnings" lines={artifact.manifest?.warnings ?? []} />
            <VerifyFailures verify={artifact.verify} />
        </BackupRow>
    );
}

type SafetyCopyRowProps = {
    copy: BackupSafetyCopy;
    busy: boolean;
    onRestore: () => void;
    onDelete: () => void;
};

function SafetyCopyRow({ copy, busy, onRestore, onDelete }: SafetyCopyRowProps) {
    // Measuring a whole home stops after a cap, so the number is a floor.
    const size = `${copy.truncated ? 'at least ' : ''}${formatFileSize(copy.bytes)}`;
    return (
        <BackupRow
            icon={RotateCcw}
            createdAt={copy.createdAt}
            detail={`${SAFETY_COPY_LABEL[copy.kind]} · ${size}`}
            // Only a pre-restore copy is a home this can put back; a failed-restore folder is a half-written one, which
            // the route refuses.
            primary={copy.kind === 'pre-restore' ? { label: 'Restore', disabled: busy, onClick: onRestore } : undefined}
            menu={
                <DropdownMenuItem variant="destructive" disabled={busy} onSelect={onDelete}>
                    <Trash2 />
                    Delete
                </DropdownMenuItem>
            }
        />
    );
}
