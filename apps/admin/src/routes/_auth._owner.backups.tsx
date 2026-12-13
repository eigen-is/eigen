// The admin app's Backups route. Only the server's owner reaches it. It shows the Backups page, where the owner
// schedules the backup of the whole server, picks the bucket it is uploaded to, and manages the archives on disk.

import { createFileRoute } from '@tanstack/react-router';
import { SettingsPage } from '@workspace/ui/components/layout/app';
import { BackupSettingsPage } from '../components/admin/backup-settings';

export const Route = createFileRoute('/_auth/_owner/backups')({
    component: BackupsRoute,
});

function BackupsRoute() {
    return (
        <SettingsPage title="Backups">
            <BackupSettingsPage />
        </SettingsPage>
    );
}
