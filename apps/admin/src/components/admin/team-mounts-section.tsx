// The Mounts section of a team's detail in the Admin app: the team's Drive mounts, each with its storage, size and
// an on/off switch, and the dialogs that add and edit one. Edit mount tests and hardens the bucket through the saved
// mount, since only the server holds its secret.

import { STORAGE_TYPE_LABELS } from '@workspace/lib/constants/mount';
import { useCheckS3Connection, useHardenS3Bucket, useServerSettings } from '@workspace/lib/settings';
import {
    useAddTeamMount,
    useCheckTeamMountS3,
    useHardenTeamMountS3,
    useTeamMounts,
    useUpdateTeamMount,
} from '@workspace/lib/team';
import type { MountSettingsView } from '@workspace/lib/types/settings';
import { mapStorageType } from '@workspace/lib/types/settings';
import { Button } from '@workspace/ui/components/button';
import { SettingsSection } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import type { MountFormValues } from '@workspace/ui/components/mount';
import { Switch } from '@workspace/ui/components/switch';
import { useDialogValue } from '@workspace/ui/hooks/use-dialog-value';
import { HardDrive, Settings } from 'lucide-react';
import { useState } from 'react';
import { DetailList } from './detail-list';
import { MountDialog } from './mount-dialog';

type TeamMountsSectionProps = {
    teamId: string;
};

export function TeamMountsSection({ teamId }: TeamMountsSectionProps) {
    const [showAddMount, setShowAddMount] = useState(false);
    const editDialog = useDialogValue<{ id: string; mount: MountSettingsView }>();
    const editing = editDialog.value;

    const { data: serverSettings } = useServerSettings();
    // A new mount starts from the default storage, but never takes its saved secret: whoever adds it types it.
    const defaultS3 = serverSettings?.defaults.mount.s3Config;
    const s3Check = useCheckS3Connection();
    const s3Harden = useHardenS3Bucket();
    const mountCheck = useCheckTeamMountS3(teamId);
    const mountHarden = useHardenTeamMountS3(teamId);

    const { data: mounts, error } = useTeamMounts(teamId);
    const entries = mounts && Object.entries(mounts);
    const addMount = useAddTeamMount(teamId);
    const updateMount = useUpdateTeamMount(teamId);

    const handleAddMount = async (values: MountFormValues) => {
        await addMount.mutateAsync(values);
    };

    const handleEditMount = async (mountId: string, values: MountFormValues) => {
        await updateMount.mutateAsync({
            mountId,
            maxSizeMB: values.maxSizeMB,
            name: values.name,
            s3Config: values.s3Config,
        });
    };

    return (
        <SettingsSection
            title={entries ? `Mounts (${entries.length})` : 'Mounts'}
            action={
                <Button variant="outline" size="sm" onClick={() => setShowAddMount(true)}>
                    Add
                </Button>
            }
        >
            <MountDialog
                open={showAddMount}
                onOpenChange={setShowAddMount}
                onSubmit={handleAddMount}
                onS3Check={(config) => s3Check.mutateAsync(config)}
                onS3Harden={(config, noncurrentDays) => s3Harden.mutateAsync({ ...config, noncurrentDays })}
                title="Add mount"
                submitLabel="Create"
                defaultStorageType={serverSettings && mapStorageType(serverSettings.defaults.mount.storageType)}
                defaultMaxSizeMB={serverSettings?.quotas.defaultMountMaxSizeMB}
                initialValues={{ s3Config: defaultS3 && { ...defaultS3, secretSaved: false } }}
            />

            {editing && (
                <MountDialog
                    open={editDialog.open}
                    onOpenChange={editDialog.setOpen}
                    onSubmit={(values) => handleEditMount(editing.id, values)}
                    onS3Check={(config) => mountCheck.mutateAsync({ ...config, mountId: editing.id })}
                    onS3Harden={(config, noncurrentDays) =>
                        mountHarden.mutateAsync({ ...config, mountId: editing.id, noncurrentDays })
                    }
                    initialValues={{
                        name: editing.mount.name ?? editing.id,
                        storageType: editing.mount.storageType,
                        maxSizeMB: editing.mount.maxSizeMB,
                        s3Config: editing.mount.s3Config,
                    }}
                    title="Edit mount"
                    submitLabel="Save"
                    isEdit
                />
            )}

            {!entries && error && <p className="text-sm text-destructive">Could not load mounts.</p>}
            {entries?.length === 0 && (
                <p className="text-sm text-muted-foreground">No mounts yet. Add one to give this team a drive.</p>
            )}
            {entries && entries.length > 0 && (
                <DetailList>
                    {entries.map(([id, mount]) => (
                        <div key={id} className="flex items-center gap-3 py-2">
                            <HardDrive className="h-4 w-4 text-muted-foreground shrink-0" />
                            <div className="flex-1 min-w-0">
                                <div className="text-sm truncate">{mount.name || id}</div>
                                <div className="text-xs text-muted-foreground">
                                    {STORAGE_TYPE_LABELS[mount.storageType]} · {mount.maxSizeMB ?? '∞'} MB
                                </div>
                            </div>
                            <TooltipButton
                                icon={Settings}
                                tooltipText="Mount settings"
                                className="h-7 w-7 shrink-0"
                                onClick={() => editDialog.openDialog({ id, mount })}
                            />
                            <Switch
                                aria-label={`Enable ${mount.name || id}`}
                                checked={mount.enabled}
                                onCheckedChange={(enabled) => updateMount.mutate({ mountId: id, enabled })}
                            />
                        </div>
                    ))}
                </DetailList>
            )}
        </SettingsSection>
    );
}
