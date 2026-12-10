// The server's settings, such as the storage quotas, the guest and landing page options and which emails go out,
// kept in a JSON file in the server's data folder. They load once at startup, and routes and background jobs read
// them through getServerSettings; the org owner changes them through the settings route, and a browser reads a view
// without the S3 secrets. A value the file doesn't hold has its default here.

import type { S3Config } from '@workspace/lib/types/mount';
import { EMPTY_S3 } from '@workspace/lib/types/mount';
import type { ServerSettings } from '@workspace/lib/types/settings';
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
});

export function getServerSettings(): ServerSettings {
    return settingsStore.get();
}

// What a browser reads, named group by group: no S3 secret reaches one, the owner's included, and the backups are
// the owner's. The team mount form takes the rest of the default S3 config.
export function serverSettingsView(owner: boolean): ServerSettings {
    const { quotas, defaults, onboarding, guests, landing, notifications, mail, backups, sharing } =
        getServerSettings();
    const { storageType, s3Config } = defaults.mount;
    return {
        quotas,
        defaults: { mount: { storageType, ...(s3Config && { s3Config: withoutSecret(s3Config) }) } },
        onboarding,
        guests,
        landing,
        notifications,
        mail,
        backups: owner
            ? { schedule: backups.schedule, upload: { ...backups.upload, s3: withoutSecret(backups.upload.s3) } }
            : DEFAULT_BACKUPS,
        sharing,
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

function withoutSecret(s3: S3Config): S3Config {
    return { ...s3, secretAccessKey: '' };
}

await settingsStore.load();
