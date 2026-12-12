// The reserved names come in two sets: support, help, info, contact and security a team may take but a person may not,
// and the rest, the role mailboxes among them, nobody may take. A team's local part has a username's format.
import { describe, expect, test } from 'bun:test';
import { reservedLocalPart, validateTeamLocalPart, validateUsername } from '../../validation/username';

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
