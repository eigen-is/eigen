import { describe, expect, test } from 'bun:test';
import { parseCommand } from '../../core/chat/commands';
import type { Reference } from '../../types/owner';
import { parseReference } from '../../types/owner';
import { formatMention, validateCommand } from '../../validation';

function ref(value: string): Reference {
    const parsed = parseReference(value);
    if (!parsed) throw new Error(`${value} is not a reference`);
    return parsed.ref;
}

// The message box writes the person a whisper or an emote names as a token.
const ANNA = ref('Anna0123456789abcdefABCDEFghijkl');
const JAN = ref('jan@other.org');
const anna = formatMention(ANNA);
const jan = formatMention(JAN);

describe('Command Validation', () => {
    describe('Valid Commands', () => {
        test('accepts built-in emotes', () => {
            expect(validateCommand('/dance')).toEqual({ valid: true, kind: 'builtin-emote' });
            expect(validateCommand('/shrug')).toEqual({ valid: true, kind: 'builtin-emote' });
            expect(validateCommand('/flip')).toEqual({ valid: true, kind: 'builtin-emote' });
        });

        test('accepts emote aliases', () => {
            expect(validateCommand('/lol')).toEqual({ valid: true, kind: 'builtin-emote' });
            expect(validateCommand('/hi')).toEqual({ valid: true, kind: 'builtin-emote' });
            expect(validateCommand('/sorry')).toEqual({ valid: true, kind: 'builtin-emote' });
            expect(validateCommand('/doom')).toEqual({ valid: true, kind: 'builtin-emote' });
        });

        test('accepts targeted emotes at a token', () => {
            expect(validateCommand(`/bow ${anna}`)).toEqual({ valid: true, kind: 'builtin-emote' });
            expect(validateCommand(`/laugh ${jan}`)).toEqual({ valid: true, kind: 'builtin-emote' });
        });

        test('accepts trout at a token', () => {
            expect(validateCommand(`/trout ${anna}`)).toEqual({ valid: true, kind: 'builtin-emote' });
        });

        test('accepts help command', () => {
            expect(validateCommand('/help')).toEqual({ valid: true, kind: 'help' });
        });

        test('accepts custom emote with action', () => {
            expect(validateCommand('/me dances')).toEqual({ valid: true, kind: 'emote' });
            expect(validateCommand('/me waves hello')).toEqual({ valid: true, kind: 'emote' });
        });

        test('accepts whisper to a token with a message', () => {
            expect(validateCommand(`/whisper ${anna} hello there`)).toEqual({ valid: true, kind: 'whisper' });
            expect(validateCommand(`/tell ${jan} hi`)).toEqual({ valid: true, kind: 'whisper' });
        });

        test('accepts reply with message', () => {
            expect(validateCommand('/reply hello back')).toEqual({ valid: true, kind: 'reply' });
        });

        test('accepts invite with valid email', () => {
            expect(validateCommand('/invite test@example.com')).toEqual({ valid: true, kind: 'invite' });
        });

        test('accepts inspect with valid email', () => {
            expect(validateCommand('/inspect test@example.com')).toEqual({ valid: true, kind: 'inspect' });
            expect(validateCommand('/look user@domain.com')).toEqual({ valid: true, kind: 'inspect' });
        });

        test('accepts whoami', () => {
            expect(validateCommand('/whoami')).toEqual({ valid: true, kind: 'whoami' });
        });

        test('accepts hide emote', () => {
            expect(validateCommand('/hide')).toEqual({ valid: true, kind: 'builtin-emote' });
            expect(validateCommand(`/hide ${jan}`)).toEqual({ valid: true, kind: 'builtin-emote' });
        });
    });

    describe('Invalid Commands', () => {
        test('rejects non-slash commands', () => {
            expect(validateCommand('hello')).toEqual({
                valid: false,
                error: 'Command must start with /',
            });
        });

        test('rejects unknown commands', () => {
            expect(validateCommand('/unknown')).toEqual({
                valid: false,
                error: 'Unknown command: /unknown',
            });
            expect(validateCommand('/invalidcmd')).toEqual({
                valid: false,
                error: 'Unknown command: /invalidcmd',
            });
        });

        test('rejects custom emote without action', () => {
            expect(validateCommand('/me')).toEqual({
                valid: false,
                error: '/me requires an action description',
            });
            expect(validateCommand('/me   ')).toEqual({
                valid: false,
                error: '/me requires an action description',
            });
        });

        test('rejects whisper without a person and a message', () => {
            expect(validateCommand('/whisper')).toEqual({
                valid: false,
                error: '/whisper requires a person and a message',
            });
            expect(validateCommand(`/tell ${anna}`)).toEqual({
                valid: false,
                error: '/tell requires a person and a message',
            });
        });

        test('rejects a whisper or an emote at an address, a name or anything but one token', () => {
            for (const command of [
                '/whisper anna@acme.com hello',
                '/whisper invalid-email hello',
                '/bow anna@acme.com',
                '/trout invalid-email',
                `/wave ${anna}${jan}`,
            ]) {
                const result = validateCommand(command);
                expect({ command, valid: result.valid }).toEqual({ command, valid: false });
            }
            expect(validateCommand('/whisper anna@acme.com hello')).toEqual({
                valid: false,
                error: 'A whisper names a person picked from the list',
            });
            expect(validateCommand('/bow not-an-email')).toEqual({
                valid: false,
                error: 'An emote names a person picked from the list',
            });
        });

        test('an emote with text after its person stays refused', () => {
            expect(validateCommand(`/wave ${anna} everyone`).valid).toBe(false);
        });

        test('rejects reply without message', () => {
            expect(validateCommand('/reply')).toEqual({
                valid: false,
                error: '/reply requires a message',
            });
        });

        test('rejects invite without email', () => {
            expect(validateCommand('/invite')).toEqual({
                valid: false,
                error: 'invite target cannot be empty',
            });
        });

        test('rejects invite with invalid email', () => {
            expect(validateCommand('/invite invalid-email')).toEqual({
                valid: false,
                error: "'invalid-email' is not a valid email address",
            });
        });

        test('rejects inspect without email', () => {
            expect(validateCommand('/inspect')).toEqual({
                valid: false,
                error: 'inspect target cannot be empty',
            });
        });

        test('rejects inspect with invalid email', () => {
            expect(validateCommand('/look invalid-email')).toEqual({
                valid: false,
                error: "'invalid-email' is not a valid email address",
            });
        });

        test('rejects trout without target', () => {
            expect(validateCommand('/trout')).toEqual({
                valid: false,
                error: '/trout requires a target',
            });
        });

        test('rejects whoami with a target', () => {
            expect(validateCommand('/whoami test@example.com')).toEqual({
                valid: false,
                error: '/whoami does not accept a target',
            });
        });

        test('rejects target on emotes that do not support targeting', () => {
            expect(validateCommand('/idea test@example.com')).toEqual({
                valid: false,
                error: '/idea does not accept a target',
            });
            expect(validateCommand('/flip test@example.com')).toEqual({
                valid: false,
                error: '/flip does not accept a target',
            });
        });
    });

    describe('Edge Cases', () => {
        test('handles whitespace correctly', () => {
            expect(validateCommand('  /dance  ')).toEqual({ valid: true, kind: 'builtin-emote' });
            expect(validateCommand('\t/help\n')).toEqual({ valid: true, kind: 'help' });
        });

        test('handles a guest token with a complex address', () => {
            expect(validateCommand('/whisper <@user.name+tag@sub.domain.co.uk> message')).toEqual({
                valid: true,
                kind: 'whisper',
            });
        });

        test('handles messages with spaces', () => {
            expect(validateCommand(`/whisper ${anna} this is a long message`)).toEqual({
                valid: true,
                kind: 'whisper',
            });
            expect(validateCommand('/me does something complicated')).toEqual({ valid: true, kind: 'emote' });
        });
    });

    describe('parseCommand', () => {
        test('a whisper and an emote name their person by the reference in the token', () => {
            expect(parseCommand(`/whisper ${anna} hello there`)).toEqual({
                kind: 'whisper',
                target: ANNA,
                content: 'hello there',
            });
            expect(parseCommand(`/wave ${jan}`)).toEqual({ kind: 'builtin-emote', emoteKey: 'wave', target: JAN });
            expect(parseCommand('/wave')).toEqual({ kind: 'builtin-emote', emoteKey: 'wave' });
        });

        test('a whisper at an address is an error', () => {
            expect(parseCommand('/whisper anna@acme.com hello').kind).toBe('error');
        });
    });
});
