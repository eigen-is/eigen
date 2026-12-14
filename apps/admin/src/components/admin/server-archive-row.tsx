// One backup of the whole server in the owner's list: its date, level, reason and size, how its backup, verify and
// upload went, and the users and teams it lacks or holds with warnings. Restore shows the commands to run on the server,
// and the menu uploads or deletes it.

import { BACKUP_LEVEL_NAMES } from '@workspace/lib/constants/backup';
import { formatFileSize } from '@workspace/lib/format';
import type { BackupReason, ServerArchive } from '@workspace/lib/types/backup';
import { Badge } from '@workspace/ui/components/badge';
import { DropdownMenuItem } from '@workspace/ui/components/dropdown-menu';
import { CloudUpload, Trash2 } from 'lucide-react';
import { BackupNote, BackupNotes, BackupRow, VerifyBadge, VerifyFailures } from './backup-row';

const REASON_LABEL: Record<BackupReason, string> = {
    scheduled: 'Scheduled',
    manual: 'Manual',
    'pre-update': 'Before an update',
};

type ServerArchiveRowProps = {
    archive: ServerArchive;
    uploadable: boolean;
    onRestore: () => void;
    onUpload: () => void;
    onDelete: () => void;
};

export function ServerArchiveRow({ archive, uploadable, onRestore, onUpload, onDelete }: ServerArchiveRowProps) {
    const { record } = archive;
    const homes = record?.manifest?.homes ?? [];
    const detail = [
        BACKUP_LEVEL_NAMES[archive.level],
        REASON_LABEL[archive.reason],
        archive.bytes !== null && formatFileSize(archive.bytes),
    ].filter(Boolean);
    return (
        <BackupRow
            createdAt={archive.createdAt}
            detail={detail.join(' · ')}
            badges={
                <>
                    <StateBadge archive={archive} />
                    <UploadBadge archive={archive} uploadable={uploadable} />
                </>
            }
            primary={isRestorable(archive) ? { label: 'Restore', onClick: onRestore } : undefined}
            menu={
                <>
                    {uploadable && (
                        <DropdownMenuItem onSelect={onUpload}>
                            <CloudUpload />
                            Upload to the bucket
                        </DropdownMenuItem>
                    )}
                    <DropdownMenuItem
                        variant="destructive"
                        disabled={record?.state === 'running' || record?.upload?.state === 'running'}
                        onSelect={onDelete}
                    >
                        <Trash2 />
                        Delete
                    </DropdownMenuItem>
                </>
            }
        >
            {record?.error && <BackupNote tone="destructive">{record.error}</BackupNote>}
            {record?.upload?.error && <BackupNote tone="destructive">Not uploaded: {record.upload.error}</BackupNote>}
            <BackupNotes
                tone="destructive"
                title="Not in this backup"
                lines={homes.flatMap(({ name, failed }) => (failed ? [`${name}: ${failed}`] : []))}
            />
            <BackupNotes
                tone="warning"
                title="Warnings"
                lines={homes.flatMap(({ name, warnings = [] }) => warnings.map((warning) => `${name}: ${warning}`))}
            />
            {record?.verify && <VerifyFailures verify={record.verify} />}
        </BackupRow>
    );
}

// ./eigen restore checks a backup before it moves anything, so one that lacks a user or has no record still goes. One
// that wrote no file or failed its check never does.
function isRestorable({ bytes, record }: ServerArchive): boolean {
    return bytes !== null && record?.state !== 'running' && record?.verify?.status !== 'failed';
}

// A backup still being written, one that failed, or how its verify went. A record that is missing or does not
// read says so.
function StateBadge({ archive: { record } }: { archive: ServerArchive }) {
    if (!record) return <Badge variant="outline">No record</Badge>;
    if (record.state === 'running') return <Badge variant="outline">Running</Badge>;
    if (record.state === 'failed') return <Badge variant="destructive">Failed</Badge>;
    return record.verify ? <VerifyBadge verify={record.verify} /> : null;
}

function UploadBadge({ archive, uploadable }: { archive: ServerArchive; uploadable: boolean }) {
    const upload = archive.record?.upload;
    if (upload?.state === 'done') return <Badge variant="secondary">Uploaded</Badge>;
    if (upload?.state === 'running') return <Badge variant="outline">Uploading</Badge>;
    if (upload?.state === 'failed') return <Badge variant="destructive">Not uploaded</Badge>;
    return uploadable ? <Badge variant="outline">Not uploaded</Badge> : null;
}
