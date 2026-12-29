// The settings types the API stores and the apps read, such as a user's personal settings, a team's,
// a mount's and the server's, with the answers of the setup and S3 checks and of a Home's size and teams. A
// reader that decides what a missing value means, such as celebrationsOn or themeOf, sits beside its type,
// so the API and every app read it the same way.

import type { APPEARANCE_SIZE_KEYS } from '../constants/appearance';
import type { CalendarItem, CalendarViewMode } from './calendar';
import type { DriveViewPreferences } from './drive-view';
import type { MountStorageType, S3Config, S3ConfigView } from './mount';
import type { Reference } from './owner';

export type MountSettings = {
    storageType: MountStorageType;
    maxSizeMB?: number;
    enabled: boolean;
    name?: string;
    s3Config?: S3Config;
};

export type MountSettingsView = Omit<MountSettings, 's3Config'> & { s3Config?: S3ConfigView };

export type EmailSignature = {
    id: string;
    name: string;
    html: string;
};

// Times are epoch ms: the midnight that starts the first day and the one that ends the last, in the time zone of the
// browser that saved them. Null clears a day.
export type AwayReply = {
    on?: boolean;
    start?: number | null;
    end?: number | null;
    html?: string;
};

export type EmailSettings = {
    signatures?: EmailSignature[];
    keyboardShortcuts?: boolean;
    autoAdvance?: 'older' | 'newer' | 'list';
    awayReply?: AwayReply;
};

// How a reply stands at a moment. Only a running one answers mail.
export function awayReplyState(reply: AwayReply | undefined, now: number): 'off' | 'scheduled' | 'running' | 'ended' {
    if (!reply?.on) return 'off';
    if (reply.end != null && reply.end <= now) return 'ended';
    return reply.start != null && reply.start > now ? 'scheduled' : 'running';
}

// The themes a user picks from, in the order every picker lists them. The bare list is what the settings route
// validates against.
export const USER_THEMES = ['light', 'dark', 'system'] as const;
export type UserTheme = (typeof USER_THEMES)[number];
const THEME_LABELS: Record<UserTheme, string> = { light: 'Light', dark: 'Dark', system: 'System' };
export const THEMES = USER_THEMES.map((value) => ({ value, label: THEME_LABELS[value] }));

export function isUserTheme(value: string): value is UserTheme {
    return THEMES.some((theme) => theme.value === value);
}

export type UserSettings = {
    // Read it through themeOf.
    theme?: UserTheme;
    mounts?: Record<string, MountSettings>;
    email?: EmailSettings;
    // Who got the away reply since it last started over, by their address. Only the server reads it.
    awayTold?: Record<string, true>;
    driveView?: Partial<DriveViewPreferences>;
    chatFilesView?: Partial<DriveViewPreferences>;
    // A finished checklist now and then gets a small burst of confetti. Read it through celebrationsOn.
    celebrations?: boolean;
    docsView?: DocsViewPreferences;
    calendarView?: Partial<Record<CalendarViewLayout, CalendarViewMode>>;
};

// What a user reads of their own settings: the mounts stay on the server, since they may hold a storage secret, and so
// does the list of who got the away reply.
export type UserSettingsView = Omit<UserSettings, 'mounts' | 'awayTold'>;

// A phone and a computer each keep their own Calendar view.
export type CalendarViewLayout = 'desktop' | 'phone';

// How wide a page-less doc draws its text for this user, Google's Text width: the same on every page-less doc they
// open, whatever their collaborators chose. Read it through docsTextWidth.
export const DOCS_TEXT_WIDTHS = ['narrow', 'medium', 'wide', 'full'] as const;
export type DocsTextWidth = (typeof DOCS_TEXT_WIDTHS)[number];

type DocsViewPreferences = { textWidth?: DocsTextWidth };

// Narrow, Google's default, for settings that never chose a width or hold one this build doesn't know.
export function docsTextWidth(settings: UserSettings | undefined): DocsTextWidth {
    return DOCS_TEXT_WIDTHS.find((width) => width === settings?.docsView?.textWidth) ?? 'narrow';
}

// Celebrations are on until the user turns them off, so settings that never mention them have them on.
export function celebrationsOn(settings: UserSettings | undefined): boolean {
    return settings?.celebrations !== false;
}

// Until someone picks a theme, Eigen follows the computer's own setting.
export function themeOf(settings: UserSettings | undefined): UserTheme {
    return settings?.theme ?? 'system';
}

export type TeamSettings = {
    calendar?: {
        enabled?: boolean;
    };
    mounts?: Record<string, MountSettings>;
    memberOverrides?: TeamQuotaOverrides;
    // Missing = on: an access request to the team notifies its members.
    notifyMembers?: boolean;
};

// What a member reads of the team's settings, without the mounts and their storage secrets.
export type TeamSettingsView = Omit<TeamSettings, 'mounts'>;

// A team's mail address, null when the team has none. Its mail lands in a mailbox of the team's own, or as a copy in
// each member's, and internalOnly, which refuses mail from outside the server, goes with the copies alone.
export type TeamAddress = { address: string | null; mailbox: boolean; internalOnly: boolean };

// A team's address with its aliases, sorted, whose mail goes wherever the main address's goes.
export type TeamMail = TeamAddress & { aliases: string[] };

// What a member reads of the team: its settings, its addresses and whether no active member has a mailbox on this
// server, which sends the address's mail to the admins too.
export type TeamSettingsRead = TeamSettingsView & TeamMail & { noMemberMailbox: boolean };

// What a team raises its members' quotas to. An unset field means the team adds nothing.
export type TeamQuotaOverrides = {
    homeDataMaxMB?: number;
    defaultMountMaxSizeMB?: number;
};

export const SERVER_STORAGE_TYPES = ['local-id', 'local-fullnames', 's3'] as const;
export type ServerStorageType = (typeof SERVER_STORAGE_TYPES)[number];

// 'unknown' = the access key cannot read the setting, so nothing may be written blind either.
export type S3VersioningState = 'enabled' | 'suspended' | 'disabled' | 'unknown';

// 'foreign' = a lifecycle configuration exists that Eigen didn't author, so we never rewrite it.
export type S3LifecycleState = 'none' | 'foreign' | 'unknown' | { noncurrentDays: number };

export type S3CheckResult = {
    ok: boolean;
    message: string;
    // Something the bucket lacks that does not stop it from working.
    warning?: string;
    versioning?: S3VersioningState;
    lifecycle?: S3LifecycleState;
};

// Partial application is a first-class outcome: `applied` says what changed, `reason` why a half didn't.
export type S3HardenResult = S3CheckResult & {
    applied: { versioning: boolean; lifecycle: boolean };
    reason?: 'access-denied' | 'not-supported' | 'foreign-lifecycle' | 'error';
};

// The web address and the mail domain come from ./eigen setup; the wizard only shows the mail domain.
export type SetupStatus = { setupRequired: boolean; mailDomain: string };

// The admin account /setup/complete made.
export type SetupResult = { user: { id: string; email: string; name: string } };

export type LandingLink = {
    title: string;
    url: string;
};

export type AppearanceSizes = Record<(typeof APPEARANCE_SIZE_KEYS)[number], number | null>;

// How this server looks. What is empty or null is Eigen's own.
export type ServerAppearance = {
    // Shows in place of "eigen" in the wordmark, after the logo when there is one.
    name: string;
    // A data URL.
    logo: string;
    // As #rrggbb.
    accentColor: string;
    // Every app then wears the accent color instead of its own.
    accentInApps: boolean;
    // Sizes are in px.
    radius: number | null;
    topbarLine: boolean;
    computer: AppearanceSizes;
    phone: AppearanceSizes;
    css: string;
};

export type ServerSettings = {
    quotas: {
        homeDataMaxMB: number;
        defaultMountMaxSizeMB: number;
        maxUploadSizeMB: number;
        trashRetentionDays: number;
    };
    defaults: {
        mount: {
            storageType: ServerStorageType;
            s3Config?: S3Config;
        };
    };
    onboarding: {
        waitlist: {
            enabled: boolean;
        };
        autoAddOwnerContact: boolean;
        welcomeMail: {
            enabled: boolean;
            subject: string;
            body: string;
        };
        inviteEmail: {
            subject: string;
            body: string;
        };
    };
    guests: {
        openSignup: boolean;
        inactivityDays: number;
    };
    landing: {
        links: LandingLink[];
        showInstall: boolean;
    };
    appearance: ServerAppearance;
    notifications: {
        email: {
            guestOnAclAdd: boolean;
            userOnAclAdd: boolean;
            userOnCalendarInvite: boolean;
            ownerOnAccessRequest: boolean;
            guestOnAssign: boolean;
            userOnAssign: boolean;
        };
    };
    mail: {
        // Empty: the organization name.
        senderName: string;
        // Empty: noreply@ the mail domain.
        senderAddress: string;
        // Without hosted mail, whether the relay accepts every address on the mail domain as a sender.
        relaySendsAsUsers: boolean;
    };
    backups: {
        // A Full once per UTC day from `hourUtc`, Full + S3 with `withS3`. Retention keeps `keep` good
        // scheduled archives; manual ones are the owner's to delete.
        schedule: { enabled: boolean; hourUtc: number; withS3: boolean; keep: number };
        // The private bucket archives go to; `keep` is its own count there.
        upload: { enabled: boolean; s3: S3Config; keep: number };
    };
    sharing: {
        // Whether a path may be opened by anyone with its link.
        publicLinks: boolean;
    };
    security: {
        // How many whole days before today the security log keeps.
        logDays: number;
        // An account with a password and no 2FA can only set 2FA up.
        requireTwoFactor: boolean;
    };
};

type ServerBackups = ServerSettings['backups'];
type DefaultMount = ServerSettings['defaults']['mount'];

// What a browser reads of the server settings, each S3 config as its view.
export type ServerSettingsView = Omit<ServerSettings, 'defaults' | 'backups'> & {
    defaults: { mount: Omit<DefaultMount, 's3Config'> & { s3Config?: S3ConfigView } };
    backups: Omit<ServerBackups, 'upload'> & { upload: Omit<ServerBackups['upload'], 's3'> & { s3: S3ConfigView } };
};

// What a save answers: the settings, a notice the owner must read once about what they just saved, and
// what the backup bucket's check warned of.
export type ServerSettingsSaved = ServerSettingsView & { notice?: string; warning?: string };

export type HomeSizeResponse = {
    // The Home's one data budget: mail, contacts and calendar bytes against the ceiling they share.
    homeData: { used: number; max: number };
    drive: { default: { used: number; max: number } };
    total: { used: number; max: number };
};

// A team the signed-in user belongs to, with its enabled mounts and the calendars its home has. A member is named by
// reference, which a picker hands on, with today's address, which is only shown and matched.
export type MyTeam = {
    id: string;
    name: string;
    members: MyTeamMember[];
    mounts: { id: string; name: string; rootPathId: string }[];
    calendars: Pick<CalendarItem, 'id' | 'name' | 'color'>[];
    // The team mailbox's address, null when the team has no mailbox.
    mailAddress: string | null;
    // The team mailbox's aliases, empty when the team has no mailbox.
    mailAliases: string[];
};

export type MyTeamMember = { ref: Reference; email: string; name: string };

export function mapStorageType(type: ServerStorageType): MountSettings['storageType'] {
    switch (type) {
        case 'local-id':
            return 'local-key';
        case 'local-fullnames':
            return 'local';
        case 's3':
            return 's3';
    }
}
