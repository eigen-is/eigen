// The owner's Backups page, for the backup of the whole server: when it runs each night, how many to keep, and an
// optional S3 bucket each one is uploaded to, then the archives on disk. The schedule and the bucket collect in a
// draft on a PageForm, whose Save writes only them through the server-settings hooks; the archives below act at
// once. The Backups route shows it.

import { useCheckBackupDestination, useServerArchives } from '@workspace/lib/admin';
import { BACKUP_KEEP_MAX } from '@workspace/lib/constants/backup';
import { formatTime } from '@workspace/lib/date';
import { useServerSettings, useUpdateServerSettings } from '@workspace/lib/settings';
import { isS3ConfigValid, toS3Draft } from '@workspace/lib/types/mount';
import type { ServerSettings, ServerSettingsSaved, ServerSettingsView } from '@workspace/lib/types/settings';
import type { DeepPartial } from '@workspace/lib/types/util';
import { Alert, AlertDescription } from '@workspace/ui/components/alert';
import { Input } from '@workspace/ui/components/input';
import { Label } from '@workspace/ui/components/label';
import { LoadingState, PageForm, SettingsSection } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { S3ConfigCard } from '@workspace/ui/components/mount';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select';
import { Separator } from '@workspace/ui/components/separator';
import { AlertTriangle, X } from 'lucide-react';
import { useId, useState } from 'react';
import { usePageDraft } from './hooks/use-page-draft';
import { ServerArchivesSection } from './server-archives-section';
import { SwitchRow } from './switch-row';

type Backups = ServerSettings['backups'];

export function BackupSettingsPage() {
    const { data: settings, isLoading } = useServerSettings();

    if (isLoading || !settings) {
        return <LoadingState />;
    }
    return (
        <div className="space-y-6">
            <BackupSettingsForm backups={settings.backups} />
            <Separator />
            <ServerArchivesSection uploadSaved={settings.backups.upload.enabled} />
        </div>
    );
}

// Mounted once the settings have loaded, so the draft starts from them.
function BackupSettingsForm({ backups }: { backups: ServerSettingsView['backups'] }) {
    const updateSettings = useUpdateServerSettings();
    const checkDestination = useCheckBackupDestination();
    const { data: archives } = useServerArchives();
    const { draft, setDraft, current, changed, reset } = usePageDraft(editable(backups), withDraft);
    const [notice, setNotice] = useState<Pick<ServerSettingsSaved, 'notice' | 'warning'> | null>(null);
    const fieldId = useId();

    // The draft keeps only the half the owner changed. The server checks the bucket only when a save carries the
    // upload half, so a change to the schedule alone skips that check.
    const updateSchedule = (patch: Partial<Backups['schedule']>) =>
        setDraft((prev) => ({ ...prev, schedule: { ...prev.schedule, ...patch } }));
    const updateUpload = (patch: Partial<Backups['upload']>) =>
        setDraft((prev) => ({ ...prev, upload: { ...prev.upload, ...patch } }));

    const { schedule, upload } = current;

    const handleSave = async () => {
        if (upload.enabled && !isS3ConfigValid(upload.s3, backups.upload.s3)) return false;
        // The bucket goes whole, as the card holds it, so the server can tell a kept secret from a moved one.
        const result = await updateSettings.mutateAsync({
            backups: {
                schedule: draft.schedule,
                upload: draft.upload && { ...draft.upload, s3: draft.upload.s3 && upload.s3 },
            },
        });
        // A new bucket brings a one-time notice to keep its keys off this server. A bucket that lacks something, such
        // as versioning, warns on every save of the upload settings, even when it stayed the same.
        if (result.notice || result.warning) setNotice({ notice: result.notice, warning: result.warning });
        reset();
    };

    return (
        <PageForm changed={changed} onSubmit={handleSave} onReset={reset}>
            <SettingsSection
                title="Schedule"
                description="A backup of the whole server: every user and team, and the server's own databases and settings. Backups are not encrypted."
            >
                <SwitchRow
                    label="Back up every night"
                    description="A Full backup once a day at the time below. Turned on after that time, the first one starts within a few minutes."
                    checked={schedule.enabled}
                    onChange={(enabled) => updateSchedule({ enabled })}
                />
                {schedule.enabled && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div className="space-y-1.5">
                            <Label htmlFor={`${fieldId}-time`}>Time</Label>
                            <Select
                                value={String(schedule.hourUtc)}
                                onValueChange={(hour) => updateSchedule({ hourUtc: Number(hour) })}
                            >
                                <SelectTrigger id={`${fieldId}-time`} className="w-full">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {scheduleHours().map((hour) => (
                                        <SelectItem key={hour.hourUtc} value={String(hour.hourUtc)}>
                                            {hour.label}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                        <KeepInput
                            label="Nightly backups to keep"
                            value={schedule.keep}
                            onChange={(keep) => updateSchedule({ keep })}
                        />
                    </div>
                )}
                {schedule.enabled && archives?.hasS3Mounts && (
                    <SwitchRow
                        label="Include files in S3 buckets"
                        description="Copies every file of each S3 mount. Off, the backup holds their file list and the bucket keeps the files."
                        checked={schedule.withS3}
                        onChange={(withS3) => updateSchedule({ withS3 })}
                    />
                )}
            </SettingsSection>

            <Separator />

            <SettingsSection title="Backup bucket">
                <SwitchRow
                    label="Upload to a backup bucket"
                    description="Each backup that verifies goes to a private S3 bucket that holds nothing else of Eigen. Backups made before an update stay on this server."
                    checked={upload.enabled}
                    onChange={(enabled) => updateUpload({ enabled })}
                />
                {upload.enabled && (
                    <>
                        <S3ConfigCard
                            value={upload.s3}
                            onChange={(s3) => updateUpload({ s3 })}
                            onCheck={(config) => checkDestination.mutateAsync(config)}
                            saved={backups.upload.s3}
                        />
                        <KeepInput
                            label="Backups to keep in the bucket"
                            value={upload.keep}
                            onChange={(keep) => updateUpload({ keep })}
                        />
                    </>
                )}
                {notice && (
                    <Alert variant="warning">
                        <AlertTriangle className="h-4 w-4" />
                        <AlertDescription className="flex items-start gap-2">
                            <div className="flex-1 space-y-1">
                                {notice.notice && <p>{notice.notice}</p>}
                                {notice.warning && <p>{notice.warning}</p>}
                            </div>
                            <TooltipButton
                                icon={X}
                                tooltipText="Dismiss"
                                className="h-5 w-5 shrink-0"
                                onClick={() => setNotice(null)}
                            />
                        </AlertDescription>
                    </Alert>
                )}
            </SettingsSection>
        </PageForm>
    );
}

// The backup settings as the page edits them: the bucket as a draft whose blank secret keeps the saved one.
function editable(backups: ServerSettingsView['backups']): Backups {
    return { ...backups, upload: { ...backups.upload, s3: toS3Draft(backups.upload.s3) } };
}

function withDraft(backups: Backups, draft: DeepPartial<Backups>) {
    return {
        schedule: { ...backups.schedule, ...draft.schedule },
        upload: { ...backups.upload, ...draft.upload, s3: { ...backups.upload.s3, ...draft.upload?.s3 } },
    };
}

// The owner picks an hour of their own day, listed in its order; the schedule runs on UTC.
function scheduleHours(): { hourUtc: number; label: string }[] {
    const hours = Array.from({ length: 24 }, (_, hourUtc) => {
        const at = new Date();
        at.setUTCHours(hourUtc, 0, 0, 0);
        return { hourUtc, at, label: `${formatTime(at)} (${String(hourUtc).padStart(2, '0')}:00 UTC)` };
    });
    const minuteOfDay = (at: Date) => at.getHours() * 60 + at.getMinutes();
    return hours.sort((a, b) => minuteOfDay(a.at) - minuteOfDay(b.at));
}

// A count the route takes from 1 to BACKUP_KEEP_MAX, clamped as it is typed.
function KeepInput({ label, value, onChange }: { label: string; value: number; onChange: (keep: number) => void }) {
    const id = useId();
    return (
        <div className="space-y-1.5">
            <Label htmlFor={id}>{label}</Label>
            <Input
                id={id}
                type="number"
                min={1}
                max={BACKUP_KEEP_MAX}
                value={value}
                onChange={(e) => {
                    const keep = e.target.valueAsNumber;
                    if (Number.isInteger(keep)) onChange(Math.min(Math.max(keep, 1), BACKUP_KEEP_MAX));
                }}
            />
        </div>
    );
}
