// The server's settings, such as the storage quotas, the guest and landing page options, which emails go out and how
// long the security log is kept, in a JSON file in the server's data folder. They load once at startup, and routes and
// background jobs read them through getServerSettings; the org owner changes them through the settings route, and a
// browser reads a view without the S3 secrets. A value the file doesn't hold has its default here.

import { DEFAULT_APPEARANCE } from '@workspace/lib/constants/appearance';
import type { S3Config } from '@workspace/lib/types/mount';
import { EMPTY_S3, s3ConfigView } from '@workspace/lib/types/mount';
import type { ServerSettings, ServerSettingsView } from '@workspace/lib/types/settings';
import type { DeepPartial } from '@workspace/lib/types/util';
import { JsonStore } from '../core/json-store';
import { LocalFilesystem } from '../core/local-filesystem';
import { isDemo } from './env';
import { getServerDataPath, SERVER_FILES } from './paths';

// A server with no backup set up, and what an admin who is not the owner reads of the backup settings.
const DEFAULT_BACKUPS: ServerSettings['backups'] = {
    schedule: { enabled: false, hourUtc: 2, withS3: false, keep: 7 },
    upload: { enabled: false, s3: EMPTY_S3, keep: 30 },
};

const serverFs = new LocalFilesystem(getServerDataPath());
const settingsStore = new JsonStore<ServerSettings>(serverFs, SERVER_FILES.settings, {
    quotas: {
        homeDataMaxMB: 100,
        defaultMountMaxSizeMB: 500,
        maxUploadSizeMB: 35,
        trashRetentionDays: 30,
    },
    defaults: {
        mount: {
            storageType: 'local-fullnames',
        },
    },
    onboarding: {
        waitlist: {
            enabled: false,
        },
        autoAddOwnerContact: false,
        welcomeMail: {
            enabled: true,
            subject: 'Welcome to {orgName}!',
            body: '<p>Hi {name},</p><p>Welcome to your new workspace: a self-hosted alternative to Google Workspace. Simple and secure. You control your data.</p>',
        },
        inviteEmail: {
            subject: "You're invited to {orgName}",
            body: '<p>Hi!</p><p>You\'ve been invited to join {orgName} at {domain}.</p><p><a href="{inviteLink}">Create your account</a></p><p>This link expires in 7 days.</p>',
        },
    },
    guests: {
        openSignup: true,
        inactivityDays: 7,
    },
    landing: {
        links: [],
        showInstall: false,
    },
    appearance: DEFAULT_APPEARANCE,
    notifications: {
        email: {
            guestOnAclAdd: true,
            userOnAclAdd: false,
            userOnCalendarInvite: true,
            ownerOnAccessRequest: true,
            guestOnAssign: true,
            userOnAssign: false,
        },
    },
    mail: {
        senderName: '',
        senderAddress: '',
        relaySendsAsUsers: false,
    },
    backups: DEFAULT_BACKUPS,
    sharing: {
        publicLinks: true,
    },
    security: {
        logDays: 90,
        requireTwoFactor: false,
    },
});

export function getServerSettings(): ServerSettings {
    return settingsStore.get();
}

// What a browser reads, named group by group: each S3 config as its view, the owner's included, and the backups are
// the owner's.
export function serverSettingsView(owner: boolean): ServerSettingsView {
    const {
        quotas,
        defaults,
        onboarding,
        guests,
        landing,
        appearance,
        notifications,
        mail,
        backups,
        sharing,
        security,
    } = getServerSettings();
    const { storageType, s3Config } = defaults.mount;
    const { schedule, upload } = owner ? backups : DEFAULT_BACKUPS;
    return {
        quotas,
        defaults: { mount: { storageType, ...(s3Config && { s3Config: s3ConfigView(s3Config) }) } },
        onboarding,
        guests,
        landing,
        appearance,
        notifications,
        mail,
        backups: { schedule, upload: { enabled: upload.enabled, s3: s3ConfigView(upload.s3), keep: upload.keep } },
        sharing,
        security,
    };
}

export async function updateServerSettings(update: DeepPartial<ServerSettings>): Promise<void> {
    await settingsStore.set(update);
}

export function getMaxUploadSize(): number {
    return getServerSettings().quotas.maxUploadSizeMB * 1024 * 1024;
}

export function getS3Config(): S3Config | undefined {
    return getServerSettings().defaults.mount.s3Config;
}

// Never on a demo server, where anyone can upload.
export function arePublicLinksEnabled(): boolean {
    return getServerSettings().sharing.publicLinks && !isDemo();
}

await settingsStore.load();
