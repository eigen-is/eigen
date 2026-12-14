// The admin's Server settings page, in sections such as the organization's name, the sender of the server's mail,
// the storage quotas and defaults, how long the security log is kept, and the email notifications. Its changes
// collect in drafts on a PageForm. Once every field is valid, Save writes the ones that changed in one save and says
// once that the page saved.

import { defaultSenderAddress } from '@workspace/lib/constants/mail';
import { UPLOAD_CAP_MAX_MB } from '@workspace/lib/constants/mount';
import {
    ORG_NAME_MAX_LENGTH,
    QUOTA_MIN_MB,
    SECURITY_LOG_DAYS_MAX,
    SECURITY_LOG_DAYS_MIN,
    SENDER_NAME_MAX_LENGTH,
} from '@workspace/lib/constants/settings';
import { useHomeDataLabel, useMailEnabled, usePublicConfig } from '@workspace/lib/public';
import {
    useCheckS3Connection,
    useHardenS3Bucket,
    useSaveServerSettingsPage,
    useSendTestMail,
    useServerSettings,
    useServerStatus,
} from '@workspace/lib/settings';
import { EMPTY_S3, isS3ConfigValid, toS3Draft } from '@workspace/lib/types/mount';
import type { ServerSettings, ServerSettingsView } from '@workspace/lib/types/settings';
import type { DeepPartial } from '@workspace/lib/types/util';
import { EMAIL_MAX_LENGTH, FIELD_MESSAGES, validateEmailAddress } from '@workspace/lib/validation';
import { Button } from '@workspace/ui/components/button';
import { FieldError } from '@workspace/ui/components/field';
import { Input } from '@workspace/ui/components/input';
import { Label } from '@workspace/ui/components/label';
import { LoadingState, PageForm, SettingsSection } from '@workspace/ui/components/layout/app';
import { RequiredTextField } from '@workspace/ui/components/required-text-field';
import { Separator } from '@workspace/ui/components/separator';
import { useId, useState } from 'react';
import { usePageDraft } from './hooks/use-page-draft';
import { ServerStatusSection } from './server-status-section';
import { StorageTypePicker } from './storage-type-picker';
import { SwitchRow } from './switch-row';

type PublicConfig = NonNullable<ReturnType<typeof usePublicConfig>['data']>;
type EditableSettings = Pick<ServerSettings, 'mail' | 'quotas' | 'defaults' | 'notifications' | 'security'>;

export function ServerSettingsPage() {
    const { data: settings, isLoading } = useServerSettings();
    const { data: config } = usePublicConfig();

    if (isLoading || !settings || !config) {
        return <LoadingState />;
    }
    return <ServerSettingsForm settings={settings} config={config} />;
}

// The page's fields, mounted once the settings and the organization have loaded, so every draft starts from them.
function ServerSettingsForm({ settings, config }: { settings: ServerSettingsView; config: PublicConfig }) {
    const s3Check = useCheckS3Connection();
    const s3Harden = useHardenS3Bucket();
    const homeDataLabel = useHomeDataLabel();
    const mailEnabled = useMailEnabled();
    const save = useSaveServerSettingsPage(config.orgId);
    const sendTestMail = useSendTestMail();
    const { data: status } = useServerStatus();

    const {
        draft,
        setDraft,
        current,
        loaded,
        changed: settingsChanged,
        reset,
    } = usePageDraft(editable(settings), withDraft);
    const [orgNameDraft, setOrgNameDraft] = useState<string | null>(null);
    const fieldId = useId();

    const orgName = orgNameDraft ?? config.orgName;
    const updateQuota = (key: keyof ServerSettings['quotas'], value: number) => {
        if (Number.isNaN(value) || value < 0) return;
        setDraft((prev) => ({ ...prev, quotas: { ...prev.quotas, [key]: value } }));
    };

    const updateEmailFlag = (key: keyof ServerSettings['notifications']['email'], value: boolean) => {
        setDraft((prev) => ({
            ...prev,
            notifications: { email: { ...prev.notifications?.email, [key]: value } },
        }));
    };

    const updateMail = (patch: Partial<ServerSettings['mail']>) =>
        setDraft((prev) => ({ ...prev, mail: { ...prev.mail, ...patch } }));

    const orgNameChanged = orgName !== config.orgName;
    // The test mail goes out from the saved sender, so an unsaved one would test the wrong thing.
    const senderChanged = orgNameChanged || JSON.stringify(current.mail) !== JSON.stringify(loaded.mail);
    // A server without mailboxes sends its mail through the relay named at setup, if there is one. The status says
    // which, so relayHost is undefined until it loads.
    const relayHost = status?.relayHost;
    const mailOff = !mailEnabled && relayHost === null;
    const senderAddressInvalid = current.mail.senderAddress !== '' && !validateEmailAddress(current.mail.senderAddress);
    const homeDataTooSmall = current.quotas.homeDataMaxMB < QUOTA_MIN_MB;
    const mountTooSmall = current.quotas.defaultMountMaxSizeMB < QUOTA_MIN_MB;
    const uploadOutOfRange = current.quotas.maxUploadSizeMB < 1 || current.quotas.maxUploadSizeMB > UPLOAD_CAP_MAX_MB;
    const logDays = current.security.logDays;
    // An emptied field reads as NaN, which is no whole number either.
    const logDaysOutOfRange =
        !Number.isInteger(logDays) || logDays < SECURITY_LOG_DAYS_MIN || logDays > SECURITY_LOG_DAYS_MAX;

    const invalid =
        !orgName.trim() ||
        senderAddressInvalid ||
        homeDataTooSmall ||
        mountTooSmall ||
        uploadOutOfRange ||
        logDaysOutOfRange ||
        (current.defaults.mount.storageType === 's3' &&
            !isS3ConfigValid(current.defaults.mount.s3Config, settings.defaults.mount.s3Config));

    const handleSave = async () => {
        if (invalid) return false;
        const { defaults, ...rest } = draft;
        // An S3 config goes whole, as the card holds it, so the server can tell a kept secret from a moved one. The
        // draft keeps a bucket typed before a switch away from S3, but the server would check and store it.
        const sendsS3 = current.defaults.mount.storageType === 's3' && defaults?.mount?.s3Config !== undefined;
        const settingsBody = {
            ...rest,
            defaults: defaults?.mount && {
                mount: {
                    storageType: defaults.mount.storageType,
                    s3Config: sendsS3 ? current.defaults.mount.s3Config : undefined,
                },
            },
        };
        await save.mutateAsync({
            orgName: orgNameChanged ? orgName.trim() : undefined,
            settings: settingsChanged ? settingsBody : undefined,
        });
        handleReset();
    };

    const handleReset = () => {
        reset();
        setOrgNameDraft(null);
    };

    return (
        <PageForm changed={orgNameChanged || settingsChanged} onSubmit={handleSave} onReset={handleReset}>
            <SettingsSection title="General">
                <RequiredTextField
                    label="Organization name"
                    maxLength={ORG_NAME_MAX_LENGTH}
                    value={orgName}
                    onChange={setOrgNameDraft}
                    message={FIELD_MESSAGES.nameMissing}
                />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                        <Label htmlFor={`${fieldId}-domain`}>Web address</Label>
                        <Input id={`${fieldId}-domain`} value={config.domain} disabled />
                    </div>
                    <div className="space-y-1.5">
                        <Label htmlFor={`${fieldId}-mail-domain`}>Mail domain</Label>
                        <Input id={`${fieldId}-mail-domain`} value={config.mailDomain} disabled />
                    </div>
                </div>
                <p className="text-xs text-muted-foreground">
                    The web address and mail domain are set at first setup; changing them would lock every user out.
                </p>
            </SettingsSection>

            <Separator />

            <ServerStatusSection />

            <SettingsSection
                title="Mail"
                description="The sender of the notifications, codes and invitations this server sends. Leave a field empty for the default shown."
            >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                        <Label htmlFor={`${fieldId}-sender-name`}>Sender name</Label>
                        <Input
                            id={`${fieldId}-sender-name`}
                            maxLength={SENDER_NAME_MAX_LENGTH}
                            placeholder={orgName}
                            value={current.mail.senderName}
                            onChange={(e) => updateMail({ senderName: e.target.value })}
                        />
                    </div>
                    <div className="space-y-1.5">
                        <Label htmlFor={`${fieldId}-sender-address`}>Sender address</Label>
                        <Input
                            id={`${fieldId}-sender-address`}
                            type="email"
                            maxLength={EMAIL_MAX_LENGTH}
                            placeholder={defaultSenderAddress(config.mailDomain)}
                            value={current.mail.senderAddress}
                            onChange={(e) => updateMail({ senderAddress: e.target.value.trim() })}
                            aria-invalid={senderAddressInvalid || undefined}
                        />
                        {senderAddressInvalid && <FieldError>{FIELD_MESSAGES.invalidEmail}</FieldError>}
                    </div>
                </div>
                {relayHost && (
                    <SwitchRow
                        label="Relay sends as users"
                        description={`Your relay allows sending from any address at ${config.mailDomain}. Off, mail on a user's behalf goes out as 'Name via ${orgName}' from the sender address.`}
                        checked={current.mail.relaySendsAsUsers}
                        onChange={(relaySendsAsUsers) => updateMail({ relaySendsAsUsers })}
                    />
                )}
                {mailOff ? (
                    <p className="text-xs text-muted-foreground">
                        Mail is off: this server hosts no mailboxes and has no relay, so it sends no email.
                    </p>
                ) : (
                    <div className="flex items-center gap-3">
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() => sendTestMail.mutate()}
                            pending={sendTestMail.isPending}
                            disabled={senderChanged}
                        >
                            Send test mail
                        </Button>
                        <p className="text-xs text-muted-foreground">
                            {senderChanged ? 'Save first: the test uses the saved sender.' : 'Sends one mail to you.'}
                        </p>
                    </div>
                )}
            </SettingsSection>

            <Separator />

            <SettingsSection title="Storage quotas">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                        <Label htmlFor={`${fieldId}-home-data`}>{homeDataLabel} (MB)</Label>
                        <Input
                            id={`${fieldId}-home-data`}
                            type="number"
                            min={QUOTA_MIN_MB}
                            value={current.quotas.homeDataMaxMB}
                            onChange={(e) => updateQuota('homeDataMaxMB', e.target.valueAsNumber)}
                            aria-invalid={homeDataTooSmall || undefined}
                        />
                        {homeDataTooSmall && <FieldError>At least {QUOTA_MIN_MB} MB</FieldError>}
                    </div>
                    <div className="space-y-1.5">
                        <Label htmlFor={`${fieldId}-mount`}>Default mount (MB)</Label>
                        <Input
                            id={`${fieldId}-mount`}
                            type="number"
                            min={QUOTA_MIN_MB}
                            value={current.quotas.defaultMountMaxSizeMB}
                            onChange={(e) => updateQuota('defaultMountMaxSizeMB', e.target.valueAsNumber)}
                            aria-invalid={mountTooSmall || undefined}
                        />
                        {mountTooSmall && <FieldError>At least {QUOTA_MIN_MB} MB</FieldError>}
                    </div>
                    <div className="space-y-1.5">
                        <Label htmlFor={`${fieldId}-upload`}>Max upload (MB)</Label>
                        <Input
                            id={`${fieldId}-upload`}
                            type="number"
                            min={1}
                            max={UPLOAD_CAP_MAX_MB}
                            value={current.quotas.maxUploadSizeMB}
                            onChange={(e) => updateQuota('maxUploadSizeMB', e.target.valueAsNumber)}
                            aria-invalid={uploadOutOfRange || undefined}
                        />
                        {uploadOutOfRange ? (
                            <FieldError>
                                Between 1 and {UPLOAD_CAP_MAX_MB} MB, the largest upload the server takes
                            </FieldError>
                        ) : (
                            <p className="text-xs text-muted-foreground">
                                At most {UPLOAD_CAP_MAX_MB} MB, the largest upload the server takes.
                            </p>
                        )}
                    </div>
                    <div className="space-y-1.5">
                        <Label htmlFor={`${fieldId}-trash`}>Trash retention (days)</Label>
                        <Input
                            id={`${fieldId}-trash`}
                            type="number"
                            min={0}
                            value={current.quotas.trashRetentionDays}
                            onChange={(e) => updateQuota('trashRetentionDays', e.target.valueAsNumber)}
                        />
                        <p className="text-xs text-muted-foreground">
                            0 keeps deleted files until the Trash is emptied.
                        </p>
                    </div>
                </div>
            </SettingsSection>

            <Separator />

            <SettingsSection
                title="Defaults"
                description="The storage type used for user Drives. Changing this only affects new users: existing users will not be migrated to the newly selected storage type."
            >
                <StorageTypePicker
                    storageType={current.defaults.mount.storageType}
                    onStorageTypeChange={(type) =>
                        setDraft((prev) => ({
                            ...prev,
                            defaults: { mount: { ...prev.defaults?.mount, storageType: type } },
                        }))
                    }
                    s3Config={current.defaults.mount.s3Config}
                    onS3ConfigChange={(s3Config) =>
                        setDraft((prev) => ({ ...prev, defaults: { mount: { ...prev.defaults?.mount, s3Config } } }))
                    }
                    checkS3={(config) => s3Check.mutateAsync({ ...config, saved: 'default' })}
                    hardenS3={(config, noncurrentDays) =>
                        s3Harden.mutateAsync({ ...config, noncurrentDays, saved: 'default' })
                    }
                    savedS3={settings.defaults.mount.s3Config}
                />
            </SettingsSection>

            <Separator />

            <SettingsSection
                title="Security log"
                description="Eigen keeps today and this many whole days before it, and deletes older days at the next daily sweep. Backups keep their own copy. Keep at least 90 days to look back at an incident."
            >
                <div className="space-y-1.5">
                    <Label htmlFor={`${fieldId}-log-days`}>Days to keep the security log</Label>
                    <Input
                        id={`${fieldId}-log-days`}
                        type="number"
                        min={SECURITY_LOG_DAYS_MIN}
                        max={SECURITY_LOG_DAYS_MAX}
                        value={Number.isNaN(logDays) ? '' : logDays}
                        onChange={(e) =>
                            setDraft((prev) => ({ ...prev, security: { logDays: e.target.valueAsNumber } }))
                        }
                        aria-invalid={logDaysOutOfRange || undefined}
                        aria-describedby={logDaysOutOfRange ? `${fieldId}-log-days-error` : undefined}
                    />
                    {logDaysOutOfRange && (
                        <FieldError id={`${fieldId}-log-days-error`}>
                            A whole number of days, from {SECURITY_LOG_DAYS_MIN} to {SECURITY_LOG_DAYS_MAX}
                        </FieldError>
                    )}
                </div>
            </SettingsSection>

            <Separator />

            <SettingsSection
                title="Email notifications"
                description="Send email when a notification fires. Anyone with an account gets the in-app notification either way."
            >
                <div className="space-y-3">
                    <SwitchRow
                        label="Email guests when added to share"
                        description="A guest rarely has Eigen open, and one who never signed in has no bell, so email is how they find out."
                        checked={current.notifications.email.guestOnAclAdd}
                        onChange={(v) => updateEmailFlag('guestOnAclAdd', v)}
                    />
                    <SwitchRow
                        label="Email users when added to share"
                        description="They already get a notification in Eigen. Off by default."
                        checked={current.notifications.email.userOnAclAdd}
                        onChange={(v) => updateEmailFlag('userOnAclAdd', v)}
                    />
                    <SwitchRow
                        label="Email guests when assigned a comment or card"
                        description="A guest rarely has Eigen open, and one who never signed in has no bell."
                        checked={current.notifications.email.guestOnAssign}
                        onChange={(v) => updateEmailFlag('guestOnAssign', v)}
                    />
                    <SwitchRow
                        label="Email users when assigned a comment or card"
                        description="They already get a notification in Eigen. Off by default."
                        checked={current.notifications.email.userOnAssign}
                        onChange={(v) => updateEmailFlag('userOnAssign', v)}
                    />
                    <SwitchRow
                        label="Email users for calendar invites"
                        description="An invitation can't wait, and Google Calendar and Outlook email it too."
                        checked={current.notifications.email.userOnCalendarInvite}
                        onChange={(v) => updateEmailFlag('userOnCalendarInvite', v)}
                    />
                    <SwitchRow
                        label="Email owner on access request"
                        description="Reaches an owner who doesn't have Eigen open."
                        checked={current.notifications.email.ownerOnAccessRequest}
                        onChange={(v) => updateEmailFlag('ownerOnAccessRequest', v)}
                    />
                </div>
            </SettingsSection>
        </PageForm>
    );
}

// The settings as the page edits them: the default storage's S3 config as a draft whose blank secret keeps the saved
// one.
function editable({ mail, quotas, defaults, notifications, security }: ServerSettingsView): EditableSettings {
    const { storageType, s3Config } = defaults.mount;
    return {
        mail,
        quotas,
        defaults: { mount: { storageType, s3Config: s3Config && toS3Draft(s3Config) } },
        notifications,
        security,
    };
}

function withDraft(settings: EditableSettings, draft: DeepPartial<EditableSettings>) {
    return {
        mail: { ...settings.mail, ...draft.mail },
        quotas: { ...settings.quotas, ...draft.quotas },
        defaults: {
            mount: {
                storageType: draft.defaults?.mount?.storageType ?? settings.defaults.mount.storageType,
                s3Config: { ...(settings.defaults.mount.s3Config ?? EMPTY_S3), ...draft.defaults?.mount?.s3Config },
            },
        },
        notifications: {
            email: { ...settings.notifications.email, ...draft.notifications?.email },
        },
        security: { ...settings.security, ...draft.security },
    };
}
