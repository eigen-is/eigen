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
            expect(validateCommand('/dance')).toEqual({ kind: 'builtin-emote', emoteKey: 'dance' });
            expect(validateCommand('/shrug')).toEqual({ kind: 'builtin-emote', emoteKey: 'shrug' });
            expect(validateCommand('/flip')).toEqual({ kind: 'builtin-emote', emoteKey: 'flip' });
        });

        test('accepts emote aliases', () => {
            expect(validateCommand('/lol')).toEqual({ kind: 'builtin-emote', emoteKey: 'laugh' });
            expect(validateCommand('/hi')).toEqual({ kind: 'builtin-emote', emoteKey: 'hello' });
            expect(validateCommand('/sorry')).toEqual({ kind: 'builtin-emote', emoteKey: 'apologize' });
            expect(validateCommand('/doom')).toEqual({ kind: 'builtin-emote', emoteKey: 'threaten' });
        });

        test('accepts targeted emotes at a token', () => {
            expect(validateCommand(`/bow ${anna}`)).toEqual({ kind: 'builtin-emote', emoteKey: 'bow', target: ANNA });
            expect(validateCommand(`/laugh ${jan}`)).toEqual({ kind: 'builtin-emote', emoteKey: 'laugh', target: JAN });
        });

        test('accepts trout at a token', () => {
            expect(validateCommand(`/trout ${anna}`)).toEqual({
                kind: 'builtin-emote',
                emoteKey: 'trout',
                target: ANNA,
            });
        });

        test('accepts help command', () => {
            expect(validateCommand('/help')).toEqual({ kind: 'help' });
        });

        test('accepts custom emote with action', () => {
            expect(validateCommand('/me dances')).toEqual({ kind: 'emote', content: 'dances' });
            expect(validateCommand('/me waves hello')).toEqual({ kind: 'emote', content: 'waves hello' });
        });

        test('accepts whisper to a token with a message', () => {
            expect(validateCommand(`/whisper ${anna} hello there`)).toEqual({
                kind: 'whisper',
                target: ANNA,
                content: 'hello there',
            });
            expect(validateCommand(`/tell ${jan} hi`)).toEqual({ kind: 'whisper', target: JAN, content: 'hi' });
        });

        test('accepts reply with message', () => {
            expect(validateCommand('/reply hello back')).toEqual({ kind: 'reply', content: 'hello back' });
        });

        test('accepts invite with valid email', () => {
            expect(validateCommand('/invite test@example.com')).toEqual({ kind: 'invite', target: 'test@example.com' });
        });

        test('accepts inspect with valid email', () => {
            expect(validateCommand('/inspect test@example.com')).toEqual({
                kind: 'inspect',
                target: 'test@example.com',
            });
            expect(validateCommand('/look user@domain.com')).toEqual({ kind: 'inspect', target: 'user@domain.com' });
        });

        test('accepts whoami', () => {
            expect(validateCommand('/whoami')).toEqual({ kind: 'whoami' });
        });

        test('accepts hide emote', () => {
            expect(validateCommand('/hide')).toEqual({ kind: 'builtin-emote', emoteKey: 'hide' });
            expect(validateCommand(`/hide ${jan}`)).toEqual({ kind: 'builtin-emote', emoteKey: 'hide', target: JAN });
        });
    });

    describe('Invalid Commands', () => {
        test('rejects non-slash commands', () => {
            expect(validateCommand('hello')).toEqual({
                kind: 'error',
                error: 'Command must start with /',
            });
        });

        test('rejects unknown commands', () => {
            expect(validateCommand('/unknown')).toEqual({
                kind: 'error',
                error: 'Unknown command: /unknown',
            });
            expect(validateCommand('/invalidcmd')).toEqual({
                kind: 'error',
                error: 'Unknown command: /invalidcmd',
            });
        });

        test('rejects custom emote without action', () => {
            expect(validateCommand('/me')).toEqual({
                kind: 'error',
                error: '/me requires an action description',
            });
            expect(validateCommand('/me   ')).toEqual({
                kind: 'error',
                error: '/me requires an action description',
            });
        });

        test('rejects whisper without a person and a message', () => {
            expect(validateCommand('/whisper')).toEqual({
                kind: 'error',
                error: '/whisper requires a person and a message',
            });
            expect(validateCommand(`/tell ${anna}`)).toEqual({
                kind: 'error',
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
                expect({ command, kind: result.kind }).toEqual({ command, kind: 'error' });
            }
            expect(validateCommand('/whisper anna@acme.com hello')).toEqual({
                kind: 'error',
                error: 'A whisper names a person picked from the list',
            });
            expect(validateCommand('/bow not-an-email')).toEqual({
                kind: 'error',
                error: 'An emote names a person picked from the list',
            });
        });

        test('an emote with text after its person stays refused', () => {
            expect(validateCommand(`/wave ${anna} everyone`).kind).toBe('error');
        });

        test('rejects reply without message', () => {
            expect(validateCommand('/reply')).toEqual({
                kind: 'error',
                error: '/reply requires a message',
            });
        });

        test('rejects invite without email', () => {
            expect(validateCommand('/invite')).toEqual({
                kind: 'error',
                error: 'invite target cannot be empty',
            });
        });

        test('rejects invite with invalid email', () => {
            expect(validateCommand('/invite invalid-email')).toEqual({
                kind: 'error',
                error: "'invalid-email' is not a valid email address",
            });
        });

        test('rejects inspect without email', () => {
            expect(validateCommand('/inspect')).toEqual({
                kind: 'error',
                error: 'inspect target cannot be empty',
            });
        });

        test('rejects inspect with invalid email', () => {
            expect(validateCommand('/look invalid-email')).toEqual({
                kind: 'error',
                error: "'invalid-email' is not a valid email address",
            });
        });

        test('rejects trout without target', () => {
            expect(validateCommand('/trout')).toEqual({
                kind: 'error',
                error: '/trout requires a target',
            });
        });

        test('rejects whoami with a target', () => {
            expect(validateCommand('/whoami test@example.com')).toEqual({
                kind: 'error',
                error: '/whoami does not accept a target',
            });
        });

        test('rejects target on emotes that do not support targeting', () => {
            expect(validateCommand('/idea test@example.com')).toEqual({
                kind: 'error',
                error: '/idea does not accept a target',
            });
            expect(validateCommand('/flip test@example.com')).toEqual({
                kind: 'error',
                error: '/flip does not accept a target',
            });
        });
    });

    describe('Edge Cases', () => {
        test('handles whitespace correctly', () => {
            expect(validateCommand('  /dance  ')).toEqual({ kind: 'builtin-emote', emoteKey: 'dance' });
            expect(validateCommand('\t/help\n')).toEqual({ kind: 'help' });
        });

        test('handles a guest token with a complex address', () => {
            expect(validateCommand('/whisper <@user.name+tag@sub.domain.co.uk> message')).toEqual({
                kind: 'whisper',
                target: ref('user.name+tag@sub.domain.co.uk'),
                content: 'message',
            });
        });

        test('handles messages with spaces', () => {
            expect(validateCommand(`/whisper ${anna} this is a long message`)).toEqual({
                kind: 'whisper',
                target: ANNA,
                content: 'this is a long message',
            });
            expect(validateCommand('/me does something complicated')).toEqual({
                kind: 'emote',
                content: 'does something complicated',
            });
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
