// Which local parts an address on the mail domain may have, for a person's username, a team's address and an extra
// address. Some names are reserved: the ones teams want most a team may take but a person may not, and the rest nobody
// may take. Forms check a name before sending it, and the server checks it again, such as at setup and on the waitlist.

import { PLAIN_LOCAL_PART } from './email';

// RFC 2142 role mailboxes: unclaimable, and mail to them fans out to every org admin. Spread into
// BLOCKED_LOCAL_PARTS below so the two can never drift.
export const ROLE_MAILBOX_LOCAL_PARTS = new Set(['postmaster', 'abuse', 'noreply']);

const TEAM_LOCAL_PARTS = new Set(['support', 'help', 'info', 'contact', 'security']);

// The names certificate authorities mail to prove a domain are among these, so no account or team may receive there.
const BLOCKED_LOCAL_PARTS = new Set([
    // System/admin
    'admin',
    'administrator',
    'root',
    'superuser',
    'sysadmin',
    // Email standards
    ...ROLE_MAILBOX_LOCAL_PARTS,
    'webmaster',
    'hostmaster',
    'mailer-daemon',
    'no-reply',
    // Protocols/infra
    'www',
    'ftp',
    'mail',
    'smtp',
    'imap',
    'pop',
    'caldav',
    'carddav',
    // Brand
    'eigen',
    // Generic
    'system',
    'daemon',
    'nobody',
    'test',
    'demo',
    'guest',
    'user',
    'api',
]);

const HAS_DOMAIN = 'Enter only the part before the @';

const USERNAME_REGEX = /^[a-z0-9][a-z0-9.-]*[a-z0-9]$/;

// An extra address takes the local parts an SSO account may have, so a leaver's address can serve a team once the
// account is deleted, but no leading hyphen, since Postfix refuses mail to one.
const ALIAS_LOCAL_PART_REGEX = new RegExp(`^${PLAIN_LOCAL_PART}$`);

// RFC 5321's limit on a local part.
export const ALIAS_LOCAL_PART_MAX_LENGTH = 64;

export function reservedLocalPart(localPart: string): 'everyone' | 'users' | null {
    const name = localPart.toLowerCase();
    if (BLOCKED_LOCAL_PARTS.has(name)) return 'everyone';
    return TEAM_LOCAL_PARTS.has(name) ? 'users' : null;
}

export function validateUsername(username: string): string | null {
    return formatProblem(username, 'Username') ?? (reservedLocalPart(username) ? 'This username is reserved' : null);
}

export function validateTeamLocalPart(localPart: string): string | null {
    const problem = formatProblem(localPart, 'The address');
    return problem ?? (reservedLocalPart(localPart) === 'everyone' ? 'This address is reserved' : null);
}

export function validateAliasLocalPart(localPart: string): string | null {
    if (localPart.includes('@')) return HAS_DOMAIN;
    const name = localPart.toLowerCase();
    if (name.length === 0 || name.length > ALIAS_LOCAL_PART_MAX_LENGTH) {
        return `The address must be 1-${ALIAS_LOCAL_PART_MAX_LENGTH} characters`;
    }
    if (!ALIAS_LOCAL_PART_REGEX.test(name)) {
        return 'The address may have letters, digits, dots, hyphens and underscores, with dots only between them';
    }
    if (name.startsWith('-')) return "The address can't start with a hyphen";
    return reservedLocalPart(name) === 'everyone' ? 'This address is reserved' : null;
}

function formatProblem(name: string, subject: 'Username' | 'The address'): string | null {
    if (name.includes('@')) return HAS_DOMAIN;
    if (name.length < 2 || name.length > 30) return `${subject} must be 2-30 characters`;
    if (!USERNAME_REGEX.test(name)) {
        return `${subject} must be lowercase alphanumeric, dots, or hyphens (no leading/trailing dot or hyphen)`;
    }
    if (name.includes('..')) return `${subject} cannot contain consecutive dots`;
    return null;
}
