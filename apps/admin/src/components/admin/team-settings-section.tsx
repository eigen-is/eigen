// The settings section of a team's admin page: its name and avatar, whether it has a calendar and a mail address, and
// the quota overrides that raise its members' storage limits above the server's defaults. Edit opens them on a
// PageForm. The avatar saves as it changes; the rest saves through one Save, which toasts once, and a refused save is
// toasted there, or shown under the address when it is taken, and keeps the form open with what was typed. The view
// names the address with the way its mail goes, and says when that mail reaches no member.

import { useCalendars } from '@workspace/lib/calendar';
import { CALENDAR_PERMISSION_LABELS } from '@workspace/lib/constants/calendar';
import { QUOTA_MIN_MB } from '@workspace/lib/constants/settings';
import { useHomeDataLabel, usePublicConfig } from '@workspace/lib/public';
import {
    isTeamAddressTaken,
    useRemoveTeamAvatar,
    useSaveTeamSettings,
    useTeamMembers,
    useTeamSettings,
    useUploadTeamAvatar,
} from '@workspace/lib/team';
import type { OrgTeam } from '@workspace/lib/types/admin';
import type { CalendarItem, CalendarShare } from '@workspace/lib/types/calendar';
import { CALENDAR_SHARE_PERMISSIONS } from '@workspace/lib/types/calendar';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { FIELD_MESSAGES, quotaProblem } from '@workspace/lib/validation';
import { AvatarEditor } from '@workspace/ui/components/avatar-editor';
import { Button } from '@workspace/ui/components/button';
import {
    LoadStatus,
    PageForm,
    SettingRow,
    SettingsRows,
    SettingsSection,
    SwitchRow,
} from '@workspace/ui/components/layout/app';
import { SelectField } from '@workspace/ui/components/select-field';
import { TextField } from '@workspace/ui/components/text-field';
import { UserDetailHero } from '@workspace/ui/components/user';
import { useState } from 'react';
import { DetailRow, DetailRows } from './detail-row';
import type { TeamAddressDraft } from './team-address-fields';
import {
    NO_MEMBERS_NOTE,
    TEAM_MAIL_LABELS,
    TeamAddressFields,
    teamAddressChange,
    teamAddressDraft,
    teamAddressProblem,
} from './team-address-fields';

const CALENDAR_PERMISSION_OPTIONS = CALENDAR_SHARE_PERMISSIONS.map((value) => ({
    value,
    label: CALENDAR_PERMISSION_LABELS[value],
}));

type TeamSettingsSectionProps = {
    team: OrgTeam;
    organizationId: string;
};

// What the form edits, as text where the admin types it.
type TeamSettingsDraft = {
    name: string;
    calendarEnabled: boolean;
    calendarPermission: CalendarShare['permission'];
    notifyMembers: boolean;
    homeDataMaxMB: string;
    mountMaxMB: string;
} & TeamAddressDraft;

export function TeamSettingsSection({ team, organizationId }: TeamSettingsSectionProps) {
    const ownerId = teamOwnerId(team.id);
    // Undefined until the first opening, so Edit takes the focus back after Cancel or Save, not as the page loads.
    const [editing, setEditing] = useState<boolean>();
    // A fresh ?v= on each mount and after each change, so the editor never shows the browser's cached copy of the
    // avatar, which other pages accept for up to a day.
    const freshAvatarUrl = () => `p/avatar/${ownerId}?v=${Date.now()}`;
    const [avatarUrl, setAvatarUrl] = useState(freshAvatarUrl);

    const { data: settings, error: settingsError } = useTeamSettings(team.id);
    const { data: members } = useTeamMembers(team.id);
    const noMembers = members?.length === 0;
    const { data: config } = usePublicConfig();
    // A team address takes mail only while this server hosts mail.
    const mailDomain = config?.mailEnabled ? config.mailDomain : undefined;
    const calendarEnabled = settings?.calendar?.enabled !== false;
    // A team with its calendar off has no calendar list to fetch: the route answers 404.
    const {
        data: calendars,
        isLoading: calendarsLoading,
        error: calendarsError,
    } = useCalendars(ownerId, !!settings && calendarEnabled);
    const homeDataLabel = useHomeDataLabel();

    const savedAddress = teamAddressDraft(settings);
    const { mail } = savedAddress;
    // The list stays cached after the calendar is turned off.
    const defaultCal = calendarEnabled ? calendars?.find((c) => c.isDefault) : undefined;
    const notifyMembers = settings?.notifyMembers !== false;
    const overrides = settings?.memberOverrides;
    const overridesText = [
        overrides?.homeDataMaxMB && `${homeDataLabel}: ${overrides.homeDataMaxMB} MB`,
        overrides?.defaultMountMaxSizeMB && `Mount: ${overrides.defaultMountMaxSizeMB} MB`,
    ]
        .filter(Boolean)
        .join(' · ');
    const calendarPermission = defaultCal?.shares?.find((s) => s.targetId === ownerId)?.permission ?? 'read';

    if (editing) {
        return (
            <TeamSettingsForm
                team={team}
                organizationId={organizationId}
                saved={{
                    name: team.name,
                    calendarEnabled,
                    calendarPermission,
                    notifyMembers,
                    homeDataMaxMB: overrides?.homeDataMaxMB?.toString() ?? '',
                    mountMaxMB: overrides?.defaultMountMaxSizeMB?.toString() ?? '',
                    ...savedAddress,
                }}
                mailDomain={mailDomain}
                noMembers={noMembers}
                hasAliases={!!settings?.aliases.length}
                defaultCalendar={defaultCal}
                avatarUrl={avatarUrl}
                onAvatarChange={() => setAvatarUrl(freshAvatarUrl())}
                onDone={() => setEditing(false)}
            />
        );
    }

    return (
        <>
            <UserDetailHero name={team.name} avatar={avatarUrl} />
            <SettingsSection
                title="Settings"
                action={
                    // The form keeps what it opens with, so it waits for what is saved.
                    <Button
                        autoFocus={editing === false}
                        variant="outline"
                        size="sm"
                        disabled={!settings || calendarsLoading}
                        onClick={() => setEditing(true)}
                    >
                        Edit
                    </Button>
                }
            >
                {settings ? (
                    <DetailRows>
                        <DetailRow
                            label="Calendar"
                            note={
                                calendarEnabled &&
                                !calendars &&
                                calendarsError &&
                                'Could not load what members can do in it.'
                            }
                        >
                            {calendarEnabled ? 'Enabled' : 'Disabled'}
                            {defaultCal && ` (${CALENDAR_PERMISSION_LABELS[calendarPermission]})`}
                        </DetailRow>
                        {mailDomain && (
                            <DetailRow
                                label="Team mail"
                                note={
                                    mail === 'copies' && settings.noMemberMailbox
                                        ? "No active member has a mailbox on this server, so mail to this address goes to the organization's admins."
                                        : mail === 'mailbox' && noMembers && NO_MEMBERS_NOTE
                                }
                            >
                                {settings.address
                                    ? `${settings.address} (${TEAM_MAIL_LABELS[mail]}${settings.internalOnly ? ', internal only' : ''})`
                                    : 'None'}
                            </DetailRow>
                        )}
                        <DetailRow label="Notify members">{notifyMembers ? 'Enabled' : 'Disabled'}</DetailRow>
                        {overridesText && <DetailRow label="Quota overrides">{overridesText}</DetailRow>}
                    </DetailRows>
                ) : (
                    <LoadStatus what="the settings of this team" error={settingsError} />
                )}
            </SettingsSection>
        </>
    );
}

type TeamSettingsFormProps = {
    team: OrgTeam;
    organizationId: string;
    saved: TeamSettingsDraft;
    mailDomain: string | undefined;
    noMembers: boolean;
    hasAliases: boolean;
    defaultCalendar: CalendarItem | undefined;
    avatarUrl: string;
    onAvatarChange: () => void;
    onDone: () => void;
};

function TeamSettingsForm({
    team,
    organizationId,
    saved,
    mailDomain,
    noMembers,
    hasAliases,
    defaultCalendar,
    avatarUrl,
    onAvatarChange,
    onDone,
}: TeamSettingsFormProps) {
    const ownerId = teamOwnerId(team.id);
    const [initial] = useState(saved);
    const [draft, setDraft] = useState(saved);
    // The server's word that an address is taken, kept with the address it was about, so another address drops it.
    const [taken, setTaken] = useState<{ address: string; message: string }>();
    const save = useSaveTeamSettings(team.id, organizationId);
    const uploadAvatar = useUploadTeamAvatar(team.id);
    const removeAvatar = useRemoveTeamAvatar(team.id);
    const homeDataLabel = useHomeDataLabel();

    const update = (patch: Partial<TeamSettingsDraft>) => setDraft((prev) => ({ ...prev, ...patch }));
    const name = draft.name.trim();
    const problems = {
        name: !name && FIELD_MESSAGES.nameMissing,
        homeData: draft.homeDataMaxMB !== '' && quotaProblem(Number(draft.homeDataMaxMB)),
        mount: draft.mountMaxMB !== '' && quotaProblem(Number(draft.mountMaxMB)),
        address: mailDomain && teamAddressProblem(draft),
    };

    const changed = JSON.stringify(draft) !== JSON.stringify(initial);

    const handleSave = async () => {
        if (!changed) {
            onDone();
            return;
        }
        if (Object.values(problems).some(Boolean)) return false;
        const existingShares = (defaultCalendar?.shares ?? []).filter((s) => s.targetId !== ownerId);
        // Members read their team's calendar without a share row, so Viewer drops the team's row.
        const shares =
            draft.calendarPermission === 'read'
                ? existingShares.length > 0
                    ? existingShares
                    : null
                : [...existingShares, { targetId: ownerId, permission: draft.calendarPermission }];
        try {
            await save.mutateAsync({
                address: mailDomain ? teamAddressChange(initial, draft, mailDomain) : undefined,
                name: name !== team.name ? name : undefined,
                calendar:
                    defaultCalendar && draft.calendarEnabled && draft.calendarPermission !== saved.calendarPermission
                        ? { id: defaultCalendar.id, shares }
                        : undefined,
                settings: {
                    calendar: { enabled: draft.calendarEnabled },
                    notifyMembers: draft.notifyMembers,
                    memberOverrides: {
                        homeDataMaxMB: draft.homeDataMaxMB ? Number(draft.homeDataMaxMB) : undefined,
                        defaultMountMaxSizeMB: draft.mountMaxMB ? Number(draft.mountMaxMB) : undefined,
                    },
                },
            });
        } catch (e) {
            // The hook toasted every other failure.
            if (!isTeamAddressTaken(e)) throw e;
            setTaken({ address: draft.address, message: e.message });
            return false;
        }
        onDone();
    };

    return (
        <PageForm changed={changed} onSubmit={handleSave} onCancel={onDone} submitLabel="Save">
            <SettingsSection title="Settings">
                <SettingsRows>
                    <SettingRow label="Picture">
                        <AvatarEditor
                            className="h-24 w-24"
                            name={team.name}
                            avatar={avatarUrl}
                            onUpload={(file) => uploadAvatar.mutate(file, { onSuccess: onAvatarChange })}
                            onRemove={() => removeAvatar.mutate(undefined, { onSuccess: onAvatarChange })}
                        />
                    </SettingRow>
                    <TextField
                        label="Team name"
                        value={draft.name}
                        onChange={(name) => update({ name })}
                        problem={problems.name}
                    />
                    <SwitchRow
                        label="Calendar"
                        description="A calendar the whole team shares."
                        checked={draft.calendarEnabled}
                        onChange={(calendarEnabled) => update({ calendarEnabled })}
                    />
                    {/* Access is saved on the calendar, which a team has once the switch is saved. */}
                    {draft.calendarEnabled && defaultCalendar && (
                        <SelectField
                            label="Member access"
                            description="What members can do in the team calendar."
                            value={draft.calendarPermission}
                            onChange={(calendarPermission) => update({ calendarPermission })}
                            options={CALENDAR_PERMISSION_OPTIONS}
                        />
                    )}
                    {mailDomain && (
                        <TeamAddressFields
                            saved={initial}
                            draft={draft}
                            onChange={update}
                            mailDomain={mailDomain}
                            noMembers={noMembers}
                            hasAliases={hasAliases}
                            taken={taken?.address === draft.address ? taken.message : undefined}
                        />
                    )}
                    <SwitchRow
                        label="Notify members"
                        description="Tell every member when someone asks for access to a file on the team's Drive."
                        checked={draft.notifyMembers}
                        onChange={(notifyMembers) => update({ notifyMembers })}
                    />
                </SettingsRows>
            </SettingsSection>

            <SettingsSection
                title="Quota overrides"
                description="Override server defaults for members of this team. Leave empty to inherit."
            >
                <SettingsRows>
                    <TextField
                        label={`${homeDataLabel} (MB)`}
                        type="number"
                        min={QUOTA_MIN_MB}
                        placeholder="Inherit"
                        value={draft.homeDataMaxMB}
                        onChange={(homeDataMaxMB) => update({ homeDataMaxMB })}
                        error={problems.homeData}
                    />
                    <TextField
                        label="Default mount (MB)"
                        type="number"
                        min={QUOTA_MIN_MB}
                        placeholder="Inherit"
                        value={draft.mountMaxMB}
                        onChange={(mountMaxMB) => update({ mountMaxMB })}
                        error={problems.mount}
                    />
                </SettingsRows>
            </SettingsSection>
        </PageForm>
    );
}
