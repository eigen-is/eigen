// The lines of the server's security log, one JSON object per line in a file per UTC day, such as a sign-in with its
// outcome, a person's change to their own password, an admin's action, a password the server removed or a cap that was
// reached. The API's writer stores them, and an admin's read of one day returns them to Admin's Security log page. A
// person is a reference, not an address, unless no account holds the address, such as one on the waitlist.

import type { AssignableRole } from './admin';
import type { BackupLevel, BackupReason } from './backup';
import type { MountStorageType } from './mount';
import type { Reference } from './owner';

// Every kind of line this version writes.
export const SECURITY_LOG_KINDS = [
    'sign-in',
    'own-change',
    'admin',
    'password-removed',
    'cap-reached',
    'started',
] as const;
export type SecurityLogKind = (typeof SECURITY_LOG_KINDS)[number];

// Where a request came from: the client address as the rate limits read it, and the raw User-Agent.
export type SecurityLogClient = { ip: string; browser: string | null };

export type SignInMethod = 'password' | 'totp' | 'backup-code' | 'sso' | 'guest-code' | 'invite';
export type ProtocolRefusal = 'no-account' | 'deactivated' | 'wrong-app-password' | 'app-password-needed';

type SecurityLogSignIn =
    | ({
          kind: 'sign-in';
          via: 'web';
          method: SignInMethod;
          outcome: 'ok';
          who: Reference;
          trustedDevice?: true;
          provider?: string;
      } & SecurityLogClient)
    // The password was right and the account waits for its 2FA code.
    | ({ kind: 'sign-in'; via: 'web'; method: 'password'; outcome: 'code-needed'; who: Reference } & SecurityLogClient)
    // `who` only when the typed address is an account's.
    | ({
          kind: 'sign-in';
          via: 'web';
          method: SignInMethod;
          outcome: 'failed';
          reason: string;
          who?: Reference;
          provider?: string;
      } & SecurityLogClient)
    // `ip` is null for the mail server's own logins, which forward none.
    | {
          kind: 'sign-in';
          via: 'mail' | 'dav';
          outcome: 'failed';
          reason: ProtocolRefusal;
          who?: Reference;
          ip: string | null;
      };

// A signed-in person's change to their own way in. An app password is named by its id, never its key.
type SecurityLogOwnChange = { kind: 'own-change'; who: Reference } & SecurityLogClient &
    (
        | { change: 'password'; signedOutOthers: boolean }
        | { change: 'two-factor-on' }
        | { change: 'two-factor-off' }
        | { change: 'backup-codes' }
        | { change: 'app-password-created'; keyId: string; name: string }
        | { change: 'app-password-changed'; keyId: string; turnedOff: boolean }
        | { change: 'app-password-deleted'; keyId: string }
    );

// A leaf of a saved settings object: its new value when that is a boolean, a number or null, else only that it changed.
export type SettingChanges = Record<string, boolean | number | null | 'changed'>;

// What an admin, the owner, ./eigen or the setup link's holder did, with its target and what changed.
export type SecurityLogAdminChange =
    | { action: 'user.created'; target: Reference; role: AssignableRole; ssoOnly: boolean }
    | { action: 'user.deleted'; target: Reference }
    | { action: 'user.password-reset'; target: Reference }
    | { action: 'user.two-factor-removed'; target: Reference }
    | { action: 'user.signed-out'; target: Reference }
    | { action: 'user.role-changed'; target: Reference; from: AssignableRole; to: AssignableRole; passwordSet: boolean }
    | { action: 'user.sso-allowed'; target: Reference }
    | { action: 'user.deactivated'; target: Reference }
    | { action: 'user.reactivated'; target: Reference }
    | { action: 'team.created'; target: Reference; name: string }
    | { action: 'team.renamed'; target: Reference; name: string }
    | { action: 'team.removed'; target: Reference }
    | { action: 'team.member-added'; target: Reference; member: Reference }
    | { action: 'team.member-removed'; target: Reference; member: Reference }
    | { action: 'team.settings-changed'; target: Reference; changed: SettingChanges }
    // A team's addresses are stored as text, since no account holds them. An alias may have been a former member's.
    | {
          action: 'team.address-changed';
          target: Reference;
          from: string | null;
          to: string | null;
          // Missing on a line written before a team could have a mailbox.
          mailbox?: boolean;
          internalOnly: boolean;
          // The aliases that went when the team's mail was turned off.
          removed?: string[];
      }
    | { action: 'team.address-added'; target: Reference; address: string }
    | { action: 'team.address-removed'; target: Reference; address: string }
    | { action: 'team.mount-added'; target: Reference; mountId: string; name: string; storageType: MountStorageType }
    | { action: 'team.mount-changed'; target: Reference; mountId: string; changed: SettingChanges }
    | { action: 'team.avatar-changed'; target: Reference; removed: boolean }
    | { action: 'settings.changed'; changed: SettingChanges }
    // `target` and `mountId` when the bucket is a team mount's.
    | { action: 'storage.s3-hardened'; bucket: string; endpoint: string; target?: Reference; mountId?: string }
    | { action: 'org.renamed'; from: string; to: string }
    | { action: 'sso.provider-added'; providerId: string; domain: string; issuer: string }
    | { action: 'sso.client-secret-changed'; providerId: string; domain: string }
    | { action: 'sso.provider-removed'; providerId: string; domain: string }
    | { action: 'sso.domain-proven'; providerId: string; domain: string }
    | { action: 'server.setup-completed'; target: Reference }
    | { action: 'server.setup-link-created' }
    | { action: 'server.backup-started'; level: BackupLevel; reason: BackupReason; jobId: string }
    | { action: 'server.archive-deleted'; archive: string }
    | { action: 'server.archive-upload-started'; archive: string }
    // A home's `target` is missing when its owner id, such as the one in an archive's name, is no reference.
    | { action: 'home.backup-started'; target?: Reference; jobId: string }
    | { action: 'home.archive-uploaded'; target?: Reference; archive: string }
    | { action: 'home.archive-downloaded'; target?: Reference; archive: string }
    | { action: 'home.archive-deleted'; target?: Reference; archive: string }
    | { action: 'home.restore-started'; target?: Reference; from: string; jobId: string }
    | { action: 'home.safety-copy-deleted'; target?: Reference; copy: string }
    // A waitlist entry has no account yet to reference, so its address is stored.
    | { action: 'waitlist.accepted'; entryId: string; address: string }
    | { action: 'waitlist.invite-resent'; entryId: string; address: string }
    | { action: 'waitlist.rejected'; entryId: string }
    | { action: 'waitlist.removed'; entryId: string };

// `by` is a member, 'cli' for ./eigen on the server, 'setup' for whoever holds the setup link, or 'scim' for a login
// system that holds the SCIM key.
type SecurityLogAdminAction = { kind: 'admin'; by: Reference | 'cli' | 'setup' | 'scim' } & SecurityLogAdminChange;

// The server took a member's password, and their 2FA with it, since they sign in by SSO: at the first such sign-in, or
// at a start that found an SSO login beside a password.
type SecurityLogPasswordRemoved = { kind: 'password-removed'; target: Reference };

// What a day's counter counts: one way of signing in with one outcome, such as web-totp-failed or mail-failed, or one
// kind of own change.
type SecurityLogCounted =
    | `web-${SignInMethod}-${SecurityLogSignIn['outcome']}`
    | `${Exclude<SecurityLogSignIn['via'], 'web'>}-failed`
    | SecurityLogOwnChange['change'];

// Written once when a day's counter is full, naming the account whose lines it counted. One without `who` is a counter
// everyone shares, such as a channel's failures for addresses no account has or one provider's refused callbacks.
type SecurityLogCapReached = {
    kind: 'cap-reached';
    counted: SecurityLogCounted;
    who?: Reference;
    provider?: string;
    cap: number;
};

// Written at every boot, so a gap in the log reads as a stop or a restore, not as quiet.
type SecurityLogStarted = { kind: 'started'; version: string };

export type SecurityLogEvent =
    | SecurityLogSignIn
    | SecurityLogOwnChange
    | SecurityLogAdminAction
    | SecurityLogPasswordRemoved
    | SecurityLogCapReached
    | SecurityLogStarted;

export type SecurityLogLine = { at: Date } & SecurityLogEvent;

// `lines` is at most a bound's worth from the end of the day, and `matched` counts all of the asked kind, so a cut day
// shows. `failingSinceAt` is when this process's writes began to fail.
export type SecurityLogDay = {
    lines: SecurityLogLine[];
    skipped: number;
    matched: number;
    failingSinceAt: Date | null;
};
