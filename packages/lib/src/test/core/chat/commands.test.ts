import { expect, test } from 'bun:test';
import { getLocalCommand, isCommand, parseCommand } from '../../../core/chat/commands';
import type { Reference } from '../../../types/owner';
import { parseReference } from '../../../types/owner';
import { formatMention } from '../../../validation';

function ref(value: string): Reference {
    const parsed = parseReference(value);
    if (!parsed) throw new Error(`${value} is not a reference`);
    return parsed.ref;
}

const ANNA = ref('Anna0123456789abcdefABCDEFghijkl');
const anna = formatMention(ANNA);

test('a command the browser runs is unknown to the server, and the browser runs it', () => {
    for (const raw of ['/help', '/whoami', '/invite jan@other.org', `/inspect ${anna}`, '/reply see you']) {
        expect(parseCommand(raw)).toEqual({ kind: 'error', error: 'Unknown command' });
        expect(getLocalCommand(raw)?.kind).not.toBe('error');
    }
    expect(getLocalCommand('/invite jan@other.org')).toEqual({ kind: 'invite', target: 'jan@other.org' });
    expect(getLocalCommand('/reply see you')).toEqual({ kind: 'reply', content: 'see you' });
});

test('a command the server stores is not run in the browser', () => {
    for (const raw of [`/whisper ${anna} hi`, '/me waves', `/wave ${anna}`]) {
        expect(getLocalCommand(raw)).toBeNull();
        expect(parseCommand(raw).kind).not.toBe('error');
    }
    expect(parseCommand(`/whisper ${anna} hi`)).toEqual({ kind: 'whisper', target: ANNA, content: 'hi' });
});

test('plain text is no command, and an unknown word is an error on both sides', () => {
    expect(getLocalCommand('hello')).toBeNull();
    expect(parseCommand('/nonsense').kind).toBe('error');
    expect(getLocalCommand('/nonsense')?.kind).toBe('error');
});

test('text that starts with a slash is a command on both sides, whatever nobody sees before it', () => {
    for (const before of ['', ' ', '\n', '\t ', '\u00a0', '\u200b', '\ufeff', '\u200e \u2060', '\u0000', '\ufe0f']) {
        expect({ before, is: isCommand(`${before}/whisper`) }).toEqual({ before, is: true });
    }
    for (const plain of [
        '',
        ' ',
        '\u200b',
        'and/or',
        'see /help',
        '\u200fsee /help',
        '\u{1f468}\u200d\u{1f469}/help',
    ]) {
        expect({ plain, is: isCommand(plain) }).toEqual({ plain, is: false });
    }
    expect(getLocalCommand(' \n/help')).toEqual({ kind: 'help' });
    expect(parseCommand(` \n/whisper ${anna} hi`)).toEqual({ kind: 'whisper', target: ANNA, content: 'hi' });
});

test('a command neither side can read is refused on both, with how to write it', () => {
    for (const raw of [`\u200b/whisper ${anna} hi`, `\uff0fwhisper ${anna} hi`]) {
        const refused = { kind: 'error', error: 'A command starts with a plain /, with nothing before it' } as const;
        expect(getLocalCommand(raw)).toEqual(refused);
        expect(parseCommand(raw)).toEqual(refused);
    }
});

test('a command word in capitals reads as the command', () => {
    expect(parseCommand('/ME waves')).toEqual({ kind: 'emote', content: 'waves' });
    expect(getLocalCommand('/Invite jan@other.org')).toEqual({ kind: 'invite', target: 'jan@other.org' });
});
