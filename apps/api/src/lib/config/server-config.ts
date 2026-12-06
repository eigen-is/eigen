// The deployment's identity, kept in the server data folder: the org and its default team, the auth secret, the mail
// domain, the member domains and whether setup has run. The auth layer, setup and the mail code read it, and ask it
// what an address is, such as a member's or a role mailbox. Its public slice, the org and default team ids included,
// goes to every app through the public config route.

import { randomBytes } from 'node:crypto';
import type { PublicConfig } from '@workspace/lib/types/public';
import type { DeepPartial } from '@workspace/lib/types/util';
import { ROLE_MAILBOX_LOCAL_PARTS } from '@workspace/lib/validation';
import pkg from '../../../../../package.json' with { type: 'json' };
import { JsonStore } from '../core/json-store';
import { LocalFilesystem } from '../core/local-filesystem';
import { getBuildCommit, isMailAppEnabled, isProduction } from './env';
import { getServerDataPath, SERVER_FILES } from './paths';

const VERSION = pkg.version;
const COMMIT = getBuildCommit();
const BUILT_AT: Date | undefined = process.env['EIGEN_BUILT_AT'] ? new Date(process.env['EIGEN_BUILT_AT']) : undefined;

// Identity and secrets for the deployment. The secret is made at first boot and the rest at setup; only orgName and
// memberDomains change after. Runtime-tunable defaults, the storage backend included, live in ServerSettings.
export type ServerConfig = {
    orgName: string;
    orgId: string;
    // The team setup made with the org, which every new user joins.
    defaultTeamId?: string;
    secret: string;
    setupCompleted: boolean;
    setupCompletedAt?: string;
    mailDomain: string;
    // A proven sign-in provider's domain, in lower case, which never leaves. Keyed by domain, because a change merges
    // in key by key, so two additions at once both stay.
    memberDomains: Record<string, true>;
};

const serverFs = new LocalFilesystem(getServerDataPath());
const store = new JsonStore<ServerConfig>(serverFs, SERVER_FILES.config, {
    orgName: '',
    orgId: '',
    secret: '',
    setupCompleted: false,
    mailDomain: '',
    memberDomains: {},
});

export function getServerConfig(): ServerConfig | null {
    const data = store.get();
    if (!data.setupCompleted) return null;
    return data;
}

export async function updateServerConfig(update: DeepPartial<ServerConfig>): Promise<void> {
    await store.set(update);
}

export function getAuthSecret(): string {
    return store.get().secret;
}

export function isSetupRequired(): boolean {
    return !store.get().setupCompleted;
}

// A checkout's dev server runs without DOMAIN.
export function getDomain(): string {
    return process.env['DOMAIN'] || 'localhost';
}

// The origin a production install serves every app from, https://localhost for an install on localhost.
export function getServedOrigin(): string {
    return `https://${getDomain()}`;
}

// The address users reach the server at, for a link that leaves it; a dev server's localhost has none.
export function getPublicOrigin(): string | undefined {
    return getDomain() === 'localhost' ? undefined : getServedOrigin();
}

// The domain of every mail address, the web domain unless MAIL_DOMAIN names another, such as @example.com for a
// server at eigen.example.com.
export function getMailDomain(): string {
    return process.env['MAIL_DOMAIN'] || getDomain();
}

// The mail domain the accounts were made on, when MAIL_DOMAIN now names another one.
export function changedMailDomain(): string | null {
    const recorded = store.get().mailDomain;
    return recorded && recorded.toLowerCase() !== getMailDomain().toLowerCase() ? recorded : null;
}

// The accounts Eigen makes, such as setup's, are on the recorded mail domain, and an address never changes; on another
// one those accounts can't sign in. An account a sign-in provider made is on its domain instead.
export function assertMailDomainUnchanged(): void {
    const recorded = changedMailDomain();
    if (!recorded) return;
    const mismatch = `MAIL_DOMAIN is ${getMailDomain()}, but the accounts Eigen made are on ${recorded}.`;
    if (isProduction()) {
        console.error(mismatch);
        console.error(`Set MAIL_DOMAIN=${recorded} in .env.production and run ./eigen restart.`);
        process.exit(1);
    }
    console.warn(mismatch);
}

// Whether the address is on this server's mail domain, on the `@domain` boundary and in any case. A server that sends
// through a relay may hold no mailbox for it.
export function isInternalAddress(address: string): boolean {
    return address.toLowerCase().endsWith(`@${getMailDomain().toLowerCase()}`);
}

// Whether this server keeps the address's mailbox itself. With hosted mail on, Postfix keeps the mail domain local even
// when it sends through a relay.
export function isHostedAddress(address: string): boolean {
    return isMailAppEnabled() && isInternalAddress(address);
}

// Whether the address can only be a member's, never a guest's, its domain matched exactly. Whether it has a mailbox
// here is isInternalAddress's question, since a member domain can have none.
export function isMemberDomainAddress(address: string): boolean {
    return isInternalAddress(address) || isMemberDomain(addressDomain(address));
}

// Whether a proven sign-in provider's domain made this one a member domain, in lower case as stored.
export function isMemberDomain(domain: string): boolean {
    return Object.hasOwn(store.get().memberDomains, domain);
}

// The part after the last @, in lower case, as member domains and a provider's domain are stored.
export function addressDomain(address: string): string {
    return address.slice(address.lastIndexOf('@') + 1).toLowerCase();
}

// RFC 2142 role mailboxes on this server's mail domain: no user may claim them, mail to them goes to the admins.
export function isRoleAddress(address: string): boolean {
    return isInternalAddress(address) && ROLE_MAILBOX_LOCAL_PARTS.has(address.split('@')[0].toLowerCase());
}

// The name the deployment shows, "Eigen" until setup gives the org one.
export function getOrgName(): string {
    return store.get().orgName || 'Eigen';
}

export function getPublicConfig(): Pick<
    PublicConfig,
    'domain' | 'mailDomain' | 'orgName' | 'orgId' | 'defaultTeamId' | 'version' | 'commit' | 'builtAt'
> {
    const config = store.get();
    return {
        domain: getDomain(),
        mailDomain: getMailDomain(),
        orgName: config.orgName,
        orgId: config.orgId,
        defaultTeamId: config.defaultTeamId,
        version: VERSION,
        commit: COMMIT,
        builtAt: BUILT_AT,
    };
}

await store.load();
// Made at first boot and never changed, so a session signed in right after setup outlives the next restart.
if (!store.get().secret) await store.set({ secret: randomBytes(32).toString('base64') });
