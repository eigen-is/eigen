// The admin's Server settings page, in sections such as the organization's name, the sender of the server's mail,
// the storage quotas and defaults, whether 2FA is required, how long the security log is kept, and the email
// notifications. Its changes collect in drafts on a PageForm. Once every field is valid, Save writes the ones that
// changed in one save and says once that the page saved.

import { getSpaceAppUrl } from '@workspace/lib/api';
import { useTwoFactorEnabled } from '@workspace/lib/auth';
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
    useServerStatus,
} from '@workspace/lib/settings';
import { EMPTY_S3, isS3ConfigValid, toS3Draft } from '@workspace/lib/types/mount';
import type { ServerSettings, ServerSettingsView } from '@workspace/lib/types/settings';
import type { DeepPartial } from '@workspace/lib/types/util';
import {
    EMAIL_MAX_LENGTH,
    FIELD_MESSAGES,
    quotaProblem,
    validateEmailAddress,
    wholeNumberProblem,
} from '@workspace/lib/validation';
import { Button } from '@workspace/ui/components/button';
import {
    LoadingState,
    PageForm,
    SettingRow,
    SettingsRows,
    SettingsSection,
    SwitchRow,
} from '@workspace/ui/components/layout/app';
import { NumberField } from '@workspace/ui/components/number-field';
import { TextField } from '@workspace/ui/components/text-field';
import { useState } from 'react';
import { usePageDraft } from './hooks/use-page-draft';
import { ServerSettingsLoaded } from './server-settings-loaded';
import { ServerStatusSection } from './server-status-section';
import { StorageTypePicker } from './storage-type-picker';

type PublicConfig = NonNullable<ReturnType<typeof usePublicConfig>['data']>;
type EditableSettings = Pick<ServerSettings, 'mail' | 'quotas' | 'defaults' | 'notifications' | 'security'>;

export function ServerSettingsPage() {
    const { data: config } = usePublicConfig();

    if (!config) return <LoadingState />;
    return (
        <ServerSettingsLoaded>
            {(settings) => <ServerSettingsForm settings={settings} config={config} />}
        </ServerSettingsLoaded>
    );
}

function ServerSettingsForm({ settings, config }: { settings: ServerSettingsView; config: PublicConfig }) {
    const s3Check = useCheckS3Connection();
    const s3Harden = useHardenS3Bucket();
    const homeDataLabel = useHomeDataLabel();
    const mailEnabled = useMailEnabled();
    const save = useSaveServerSettingsPage(config.orgId);
    const sendTestMail = useSendTestMail();
    const { data: status } = useServerStatus();
    const { data: twoFactorEnabled } = useTwoFactorEnabled();

    const {
        draft,
        setDraft,
        current,
        loaded,
        changed: settingsChanged,
        reset,
    } = usePageDraft(editable(settings), withDraft);
    const [orgNameDraft, setOrgNameDraft] = useState<string | null>(null);

    const orgName = orgNameDraft ?? config.orgName;
    const updateQuota = (key: keyof ServerSettings['quotas'], value: number) =>
        setDraft((prev) => ({ ...prev, quotas: { ...prev.quotas, [key]: value } }));

    const updateEmailFlag = (key: keyof ServerSettings['notifications']['email'], value: boolean) => {
        setDraft((prev) => ({
            ...prev,
            notifications: { email: { ...prev.notifications?.email, [key]: value } },
        }));
    };

    const updateMail = (patch: Partial<ServerSettings['mail']>) =>
        setDraft((prev) => ({ ...prev, mail: { ...prev.mail, ...patch } }));

    const updateSecurity = (patch: Partial<ServerSettings['security']>) =>
        setDraft((prev) => ({ ...prev, security: { ...prev.security, ...patch } }));

    const orgNameChanged = orgName !== config.orgName;
    // The test mail goes out from the saved sender, so an unsaved one would test the wrong thing.
    const senderChanged = orgNameChanged || JSON.stringify(current.mail) !== JSON.stringify(loaded.mail);
    // A server without mailboxes sends its mail through the relay named at setup, if there is one. The status says
    // which, so relayHost is undefined until it loads.
    const relayHost = status?.relayHost;
    const mailOff = !mailEnabled && relayHost === null;
    const { senderAddress } = current.mail;
    const { homeDataMaxMB, defaultMountMaxSizeMB, maxUploadSizeMB, trashRetentionDays } = current.quotas;
    const { logDays } = current.security;
    const problems = {
        orgName: !orgName.trim() && FIELD_MESSAGES.nameMissing,
        senderAddress: senderAddress !== '' && !validateEmailAddress(senderAddress) && FIELD_MESSAGES.invalidEmail,
        homeData: quotaProblem(homeDataMaxMB),
        mount: quotaProblem(defaultMountMaxSizeMB),
        upload: !(maxUploadSizeMB >= 1 && maxUploadSizeMB <= UPLOAD_CAP_MAX_MB) && `Use 1 to ${UPLOAD_CAP_MAX_MB} MB`,
        trash: wholeNumberProblem(trashRetentionDays, 0),
        logDays: wholeNumberProblem(logDays, SECURITY_LOG_DAYS_MIN, SECURITY_LOG_DAYS_MAX),
    };
    const { storageType, s3Config } = current.defaults.mount;
    const s3Invalid = storageType === 's3' && !isS3ConfigValid(s3Config, settings.defaults.mount.s3Config);

    const handleSave = async () => {
        if (Object.values(problems).some(Boolean) || s3Invalid) return false;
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
                <SettingsRows>
                    <TextField
                        label="Organization name"
                        maxLength={ORG_NAME_MAX_LENGTH}
                        value={orgName}
                        onChange={setOrgNameDraft}
                        problem={problems.orgName}
                    />
                </SettingsRows>
            </SettingsSection>

            <ServerStatusSection domain={config.domain} mailDomain={config.mailDomain} />

            <SettingsSection
                title="Mail"
                description="The sender of the notifications, codes and invitations this server sends. Leave a field empty for the default shown."
            >
                <SettingsRows>
                    <TextField
                        label="Sender name"
                        maxLength={SENDER_NAME_MAX_LENGTH}
                        placeholder={orgName}
                        value={current.mail.senderName}
                        onChange={(senderName) => updateMail({ senderName })}
                    />
                    <TextField
                        label="Sender address"
                        type="email"
                        maxLength={EMAIL_MAX_LENGTH}
                        placeholder={defaultSenderAddress(config.mailDomain)}
                        value={senderAddress}
                        onChange={(address) => updateMail({ senderAddress: address.trim() })}
                        error={problems.senderAddress}
                    />
                    {relayHost && (
                        <SwitchRow
                            label="Relay sends as users"
                            description={`Your relay allows sending from any address at ${config.mailDomain}. Off, mail on a user's behalf goes out as 'Name via ${orgName}' from the sender address.`}
                            checked={current.mail.relaySendsAsUsers}
                            onChange={(relaySendsAsUsers) => updateMail({ relaySendsAsUsers })}
                        />
                    )}
                    {!mailOff && (
                        <SettingRow
                            label="Test mail"
                            description={
                                senderChanged ? 'Save first: the test uses the saved sender.' : 'Sends one mail to you.'
                            }
                        >
                            <Button
                                variant="outline"
                                onClick={() => sendTestMail.mutate()}
                                pending={sendTestMail.isPending}
                                disabled={senderChanged}
                            >
                                Send test mail
                            </Button>
                        </SettingRow>
                    )}
                </SettingsRows>
                {mailOff && (
                    <p className="text-sm text-muted-foreground">
                        Mail is off: this server hosts no mailboxes and has no relay, so it sends no email.
                    </p>
                )}
            </SettingsSection>

            <SettingsSection title="Storage quotas">
                <SettingsRows>
                    <NumberField
                        label={`${homeDataLabel} (MB)`}
                        min={QUOTA_MIN_MB}
                        value={homeDataMaxMB}
                        onChange={(value) => updateQuota('homeDataMaxMB', value)}
                        problem={problems.homeData}
                    />
                    <NumberField
                        label="Default mount (MB)"
                        min={QUOTA_MIN_MB}
                        value={defaultMountMaxSizeMB}
                        onChange={(value) => updateQuota('defaultMountMaxSizeMB', value)}
                        problem={problems.mount}
                    />
                    <NumberField
                        label="Max upload (MB)"
                        min={1}
                        max={UPLOAD_CAP_MAX_MB}
                        value={maxUploadSizeMB}
                        onChange={(value) => updateQuota('maxUploadSizeMB', value)}
                        description={`At most ${UPLOAD_CAP_MAX_MB} MB, the largest upload the server takes.`}
                        problem={problems.upload}
                    />
                    <NumberField
                        label="Trash retention (days)"
                        min={0}
                        value={trashRetentionDays}
                        onChange={(value) => updateQuota('trashRetentionDays', value)}
                        description="0 keeps deleted files until the Trash is emptied."
                        problem={problems.trash}
                    />
                </SettingsRows>
            </SettingsSection>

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

            <SettingsSection title="Sign-in">
                <SettingsRows>
                    {twoFactorEnabled === false ? (
                        <SettingRow
                            label="Require two-factor authentication"
                            description="Turn it on for your own account first."
                        >
                            <Button variant="outline" asChild>
                                <a href={getSpaceAppUrl('security/2fa')}>Set up two-factor authentication</a>
                            </Button>
                        </SettingRow>
                    ) : (
                        <SwitchRow
                            label="Require two-factor authentication"
                            description="Whoever signs in with a password and has no 2FA must set it up before they can go on, also in browsers signed in now. The 2FA column under Users shows who that is. Guests and people who sign in with SSO are not asked."
                            checked={current.security.requireTwoFactor}
                            onChange={(requireTwoFactor) => updateSecurity({ requireTwoFactor })}
                        />
                    )}
                </SettingsRows>
            </SettingsSection>

            <SettingsSection
                title="Security log"
                description="Eigen keeps today and this many whole days before it, and deletes older days at the next daily sweep. Backups keep their own copy. Keep at least 90 days to look back at an incident."
            >
                <SettingsRows>
                    <NumberField
                        label="Days to keep the security log"
                        min={SECURITY_LOG_DAYS_MIN}
                        max={SECURITY_LOG_DAYS_MAX}
                        value={logDays}
                        onChange={(logDays) => updateSecurity({ logDays })}
                        problem={problems.logDays}
                    />
                </SettingsRows>
            </SettingsSection>

            <SettingsSection
                title="Email notifications"
                description="Send email when a notification fires. Anyone with an account gets the in-app notification either way."
            >
                <SettingsRows>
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
                </SettingsRows>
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
