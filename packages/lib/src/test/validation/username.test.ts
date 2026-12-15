// The reserved names come in two sets: support, help, info, contact and security a team may take but a person may not,
// and the rest, the role mailboxes among them, nobody may take. A team's local part has a username's format.
import { describe, expect, test } from 'bun:test';
import {
    reservedLocalPart,
    validateAliasLocalPart,
    validateTeamLocalPart,
    validateUsername,
} from '../../validation/username';

const TEAM_NAMES = ['support', 'help', 'info', 'contact', 'security'];
const BLOCKED_NAMES = ['admin', 'administrator', 'webmaster', 'hostmaster', 'postmaster', 'abuse', 'noreply'];
const INFRASTRUCTURE_NAMES = ['www', 'mail', 'mailer-daemon', 'no-reply', 'root', 'eigen', 'test', 'api'];

describe('the reserved names', () => {
    test('a person may not take support, help, info, contact or security', () => {
        for (const name of TEAM_NAMES) expect(validateUsername(name)).toBe('This username is reserved');
    });

    test('a team may take support, help, info, contact and security', () => {
        for (const name of TEAM_NAMES) expect(validateTeamLocalPart(name)).toBeNull();
    });

    test('nobody may take admin, administrator, webmaster, hostmaster or a role mailbox', () => {
        for (const name of BLOCKED_NAMES) {
            expect(validateUsername(name)).toBe('This username is reserved');
            expect(validateTeamLocalPart(name)).toBe('This address is reserved');
        }
    });

    test('nobody may take an infrastructure or generic name, such as www, mail or mailer-daemon', () => {
        for (const name of INFRASTRUCTURE_NAMES) {
            expect(validateUsername(name)).toBe('This username is reserved');
            expect(validateTeamLocalPart(name)).toBe('This address is reserved');
        }
    });

    test("a team's local part follows the username format, in words about an address", () => {
        expect(validateTeamLocalPart('sales')).toBeNull();
        expect(validateTeamLocalPart('sales.eu-2')).toBeNull();
        expect(validateTeamLocalPart('s')).toBe('The address must be 2-30 characters');
        expect(validateTeamLocalPart('a'.repeat(31))).toBe('The address must be 2-30 characters');
        for (const name of ['Sales', '-sales', 'sales.', 'sa_les']) {
            expect(validateTeamLocalPart(name)).toBe(
                'The address must be lowercase alphanumeric, dots, or hyphens (no leading/trailing dot or hyphen)',
            );
        }
        expect(validateTeamLocalPart('sales..eu')).toBe('The address cannot contain consecutive dots');
        expect(validateUsername('s')).toBe('Username must be 2-30 characters');
    });

    test('reservedLocalPart says everyone for a blocked name and users for the five', () => {
        for (const name of [...BLOCKED_NAMES, ...INFRASTRUCTURE_NAMES])
            expect(reservedLocalPart(name)).toBe('everyone');
        for (const name of TEAM_NAMES) expect(reservedLocalPart(name)).toBe('users');
        expect(reservedLocalPart('ADMIN')).toBe('everyone');
        expect(reservedLocalPart('Support')).toBe('users');
        expect(reservedLocalPart('sales')).toBeNull();
    });
});

// An extra address may have the local parts an account signed in through SSO may, but no leading hyphen, so a leaver's address can pass on.
describe('the local part of an extra address', () => {
    const FORMAT = 'The address may have letters, digits, dots, hyphens and underscores, with dots only between them';

    test('takes letters, digits, underscores, hyphens and dots between them, in any case and from one character', () => {
        for (const name of ['anna_b', 'a', 'x-1', 'Anna_B', 'j.doe', 'a'.repeat(64)])
            expect(validateAliasLocalPart(name)).toBeNull();
    });

    test('takes an underscore at either end and a hyphen at the end', () => {
        for (const name of ['_anna', 'anna_', 'x-']) expect(validateAliasLocalPart(name)).toBeNull();
    });

    test('takes the names a team may have but a person may not', () => {
        for (const name of TEAM_NAMES) expect(validateAliasLocalPart(name)).toBeNull();
    });

    test('refuses the names nobody may have, in any case', () => {
        for (const name of ['admin', 'postmaster', 'webmaster', 'Admin', ...INFRASTRUCTURE_NAMES])
            expect(validateAliasLocalPart(name)).toBe('This address is reserved');
    });

    test('refuses a dot at either end or two in a row, a tag, a quote and a letter past ASCII', () => {
        for (const name of ['.a', 'a.', 'a..b', 'a+b', '"a"', 'ä', 'a b'])
            expect(validateAliasLocalPart(name)).toBe(FORMAT);
    });

    test('refuses a leading hyphen, to which Postfix takes no mail', () => {
        for (const name of ['-', '-press']) {
            expect(validateAliasLocalPart(name)).toBe("The address can't start with a hyphen");
        }
    });

    test('refuses an empty name and one longer than 64 characters', () => {
        expect(validateAliasLocalPart('')).toBe('The address must be 1-64 characters');
        expect(validateAliasLocalPart('a'.repeat(65))).toBe('The address must be 1-64 characters');
    });
});

test('a whole address where only its local part goes is told so, whoever the address is for', () => {
    for (const problem of [validateUsername, validateTeamLocalPart, validateAliasLocalPart]) {
        expect(problem('press@example.com')).toBe('Enter only the part before the @');
    }
});
