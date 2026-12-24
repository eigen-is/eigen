// What a line of the security log says in plain words, such as "Signed in with a 2FA code" or "Added Bob to Support",
// and who it says did it, for the Security log page's rows and its open line. The people a line names come in as
// references, which the page turns into names.

import type { Reference } from '@workspace/lib/types/owner';
import { parseReference } from '@workspace/lib/types/owner';
import type {
    ProtocolRefusal,
    ProtocolVia,
    SecurityLogLine,
    SettingChanges,
    SignInMethod,
} from '@workspace/lib/types/security-log';

type NameOf = (ref: Reference) => string;
type LineOf<K extends SecurityLogLine['kind']> = Extract<SecurityLogLine, { kind: K }>;

const METHODS: Record<SignInMethod, string> = {
    password: 'a password',
    totp: 'a 2FA code',
    'backup-code': 'a recovery code',
    sso: 'single sign-on',
    'guest-code': 'a guest code',
    invite: 'an invitation',
};

const CHANNELS: Record<ProtocolVia, string> = { mail: 'Mail', dav: 'Calendar, contacts or file' };

const REFUSALS: Record<ProtocolRefusal, string> = {
    'no-account': 'no account',
    deactivated: 'the account is deactivated',
    'wrong-app-password': 'wrong app password',
    'app-password-needed': 'needs an app password',
};

// A web sign-in's counter is web-<method>-<outcome>, such as web-totp-failed.
const OUTCOMES: Record<Extract<LineOf<'sign-in'>, { via: 'web' }>['outcome'], [string, string]> = {
    ok: ['sign-ins', ''],
    'code-needed': ['sign-ins', ' waiting for a 2FA code'],
    failed: ['failed sign-ins', ''],
};

const OWN_CHANGES: Record<LineOf<'own-change'>['change'], string> = {
    password: 'password changes',
    'two-factor-on': 'turning on 2FA',
    'two-factor-off': 'turning off 2FA',
    'backup-codes': 'new recovery codes',
    'app-password-created': 'new app passwords',
    'app-password-changed': 'app password changes',
    'app-password-deleted': 'deleted app passwords',
};

export function describeLine(line: SecurityLogLine, nameOf: NameOf): string {
    switch (line.kind) {
        case 'sign-in':
            return describeSignIn(line);
        case 'own-change':
            return describeOwnChange(line);
        case 'admin':
            return describeAdminAction(line, nameOf);
        case 'password-removed':
            return `Removed the password of ${nameOf(line.target)}, who signs in with SSO`;
        case 'cap-reached':
            return `Daily limit of ${line.cap.toLocaleString()} lines reached for ${describeCounted(line)}; no more today`;
        case 'started':
            return `Eigen ${line.version} started`;
    }
}

// Who did what the line says: a member, ./eigen, the setup link's holder, the login system, or the server itself.
export function lineActor(line: SecurityLogLine, nameOf: NameOf): string {
    if (line.kind === 'admin') {
        if (line.by === 'cli') return './eigen on the server';
        if (line.by === 'setup') return 'The setup link';
        if (line.by === 'scim') return 'The login system (SCIM)';
        return nameOf(line.by);
    }
    if (line.kind === 'sign-in' || line.kind === 'own-change') {
        return line.who ? nameOf(line.who) : 'An address with no account';
    }
    if (line.kind === 'cap-reached' && line.who) return nameOf(line.who);
    return 'Server';
}

// Every person or team a line names, so the page can ask for their names at once. A value that is no reference, such
// as ./eigen's `cli`, names no one.
export function lineReferences(line: SecurityLogLine): Reference[] {
    const values = [
        'who' in line ? line.who : undefined,
        'by' in line ? line.by : undefined,
        'target' in line ? line.target : undefined,
        'member' in line ? line.member : undefined,
    ];
    return values.flatMap((value) => (value ? (parseReference(value)?.ref ?? []) : []));
}

function describeSignIn(line: LineOf<'sign-in'>): string {
    if (line.via !== 'web') return `${CHANNELS[line.via]} sign-in refused: ${REFUSALS[line.reason]}`;
    switch (line.outcome) {
        case 'ok':
            return `Signed in with ${signInMethod(line.method, line.provider)}${line.trustedDevice ? ' (trusted browser)' : ''}`;
        case 'code-needed':
            return 'Right password, 2FA code pending';
        case 'failed':
            return `Sign-in with ${signInMethod(line.method, line.provider)} failed`;
    }
}

function signInMethod(method: SignInMethod, provider: string | undefined): string {
    return method === 'sso' && provider ? `${METHODS.sso} (${provider})` : METHODS[method];
}

// What a full counter counted: one way of signing in with one outcome, or one kind of own change. A web counter's name
// is a string, so its method is found by matching, which TypeScript can't prove always succeeds.
function describeCounted({ counted, provider }: LineOf<'cap-reached'>): string {
    if (counted === 'mail-failed' || counted === 'dav-failed') {
        return `refused ${CHANNELS[counted === 'mail-failed' ? 'mail' : 'dav'].toLowerCase()} sign-ins`;
    }
    if (isKeyOf(OWN_CHANGES, counted)) return OWN_CHANGES[counted];
    for (const [outcome, [words, after]] of Object.entries(OUTCOMES)) {
        const method = counted.slice('web-'.length, -outcome.length - 1);
        if (counted.endsWith(`-${outcome}`) && isKeyOf(METHODS, method)) {
            return `${words} with ${signInMethod(method, provider)}${after}`;
        }
    }
    throw new Error(`The counter ${counted} names no way of signing in`);
}

function describeOwnChange(line: LineOf<'own-change'>): string {
    switch (line.change) {
        case 'password':
            return `Changed their password${line.signedOutOthers ? ' and signed out their other browsers' : ''}`;
        case 'two-factor-on':
            return 'Turned on 2FA';
        case 'two-factor-off':
            return 'Turned off 2FA';
        case 'backup-codes':
            return 'Made new recovery codes';
        case 'app-password-created':
            return `Created the app password “${line.name}”`;
        case 'app-password-changed':
            return line.turnedOff ? 'Turned off an app password' : 'Changed an app password';
        case 'app-password-deleted':
            return 'Deleted an app password';
    }
}

function describeAdminAction(line: LineOf<'admin'>, nameOf: NameOf): string {
    switch (line.action) {
        case 'user.created':
            return `Created ${nameOf(line.target)} as ${line.role}${line.ssoOnly ? ', SSO only' : ''}`;
        case 'user.deleted':
            return `Deleted ${nameOf(line.target)}`;
        case 'user.password-reset':
            return `Reset the password of ${nameOf(line.target)}`;
        case 'user.two-factor-removed':
            return `Removed 2FA from ${nameOf(line.target)}`;
        case 'user.signed-out':
            return `Signed ${nameOf(line.target)} out everywhere`;
        case 'user.deactivated':
            return `Deactivated ${nameOf(line.target)}`;
        case 'user.reactivated':
            return `Reactivated ${nameOf(line.target)}`;
        case 'user.role-changed':
            return `Changed the role of ${nameOf(line.target)} from ${line.from} to ${line.to}`;
        case 'user.sso-allowed':
            return `Let ${nameOf(line.target)} sign in with SSO`;
        case 'team.created':
            return `Created the team ${line.name}`;
        case 'team.renamed':
            return `Renamed ${nameOf(line.target)} to ${line.name}`;
        case 'team.removed':
            return `Removed the team ${nameOf(line.target)}`;
        case 'team.member-added':
            return `Added ${nameOf(line.member)} to ${nameOf(line.target)}`;
        case 'team.member-removed':
            return `Removed ${nameOf(line.member)} from ${nameOf(line.target)}`;
        case 'team.settings-changed':
            return `Changed the settings of ${nameOf(line.target)}: ${paths(line.changed)}`;
        case 'team.address-changed': {
            const team = nameOf(line.target);
            if (!line.to) {
                const aliases = line.removed ? ` and its email aliases: ${line.removed.join(', ')}` : '';
                return `Removed the address of ${team}${aliases}`;
            }
            const kind = line.mailbox
                ? 'team mailbox'
                : `copy to every member, ${line.internalOnly ? 'internal only' : 'from anyone'}`;
            if (!line.from) return `Gave ${team} the address ${line.to} (${kind})`;
            if (line.from === line.to) return `Changed the mail of ${team}: ${kind}`;
            return `Changed the address of ${team} from ${line.from} to ${line.to} (${kind})`;
        }
        case 'team.address-added':
            return `Gave ${nameOf(line.target)} the email alias ${line.address}`;
        case 'team.address-removed':
            return `Removed the email alias ${line.address} of ${nameOf(line.target)}`;
        case 'team.mount-added':
            return `Added the drive ${line.name} to ${nameOf(line.target)}`;
        case 'team.mount-changed':
            return `Changed a drive of ${nameOf(line.target)}: ${paths(line.changed)}`;
        case 'team.avatar-changed':
            return `${line.removed ? 'Removed' : 'Changed'} the picture of ${nameOf(line.target)}`;
        case 'settings.changed':
            return `Changed server settings: ${paths(line.changed)}`;
        case 'storage.s3-hardened':
            return `Hardened the bucket ${line.bucket}`;
        case 'org.renamed':
            return `Renamed the organization from ${line.from} to ${line.to}`;
        case 'sso.provider-added':
            return `Added the sign-in provider for ${line.domain}`;
        case 'sso.client-secret-changed':
            return `Changed the client secret for ${line.domain}`;
        case 'sso.provider-removed':
            return `Removed the sign-in provider for ${line.domain}`;
        case 'sso.domain-proven':
            return `Proved the domain ${line.domain}`;
        case 'server.setup-completed':
            return `Completed setup as ${nameOf(line.target)}`;
        case 'server.setup-link-created':
            return 'Made a setup link';
        case 'server.backup-started':
            return `Started a ${line.level === 'full-s3' ? 'full + S3' : 'full'} server backup`;
        case 'server.archive-deleted':
            return `Deleted the server archive ${line.archive}`;
        case 'server.archive-upload-started':
            return `Started uploading ${line.archive}`;
        case 'home.backup-started':
            return `Started a backup${line.target ? ` of ${nameOf(line.target)}` : ''}`;
        case 'home.archive-uploaded':
            return `Uploaded an archive${line.target ? ` for ${nameOf(line.target)}` : ''}`;
        case 'home.archive-downloaded':
            return `Downloaded the archive ${line.archive}${line.target ? ` of ${nameOf(line.target)}` : ''}`;
        case 'home.archive-deleted':
            return `Deleted the archive ${line.archive}${line.target ? ` of ${nameOf(line.target)}` : ''}`;
        case 'home.restore-started':
            return `Started restoring ${line.target ? nameOf(line.target) : 'a home'} from ${line.from}`;
        case 'home.safety-copy-deleted':
            return `Deleted a safety copy${line.target ? ` of ${nameOf(line.target)}` : ''}`;
        case 'waitlist.accepted':
            return `Accepted ${line.address} from the waitlist`;
        case 'waitlist.invite-resent':
            return `Resent the invite to ${line.address}`;
        case 'waitlist.rejected':
            return 'Rejected a waitlist entry';
        case 'waitlist.removed':
            return 'Deleted a waitlist entry';
    }
}

function paths(changed: SettingChanges): string {
    return Object.keys(changed).join(', ');
}

function isKeyOf<T extends object>(names: T, value: string): value is Extract<keyof T, string> {
    return Object.hasOwn(names, value);
}
