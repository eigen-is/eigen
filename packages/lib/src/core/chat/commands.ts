// The slash commands of the chat composer: the list the suggestion popup shows, which commands need a space after
// them, which text is a command at all, and which side runs a command validateCommand has read. getLocalCommand picks
// those the browser runs, such as /help and /whoami, and parseCommand those stored as messages, such as /whisper,
// which the server reads as they are posted.

import type { ChatCommand } from '../../types/chat';
import { validateCommand } from '../../validation';
import { EMOTE_COMMANDS, getEmoteCommand, resolveEmoteKey } from './emotes';

export { getEmoteCommand, resolveEmoteKey };

export const SLASH_COMMANDS = [
    '/help',
    '/inspect',
    '/look',
    '/finger',
    '/whoami',
    '/me',
    '/invite',
    '/whisper',
    '/tell',
    '/reply',
    ...EMOTE_COMMANDS.flatMap((c) => [`/${c.key}`, ...(c.aliases ?? []).map((a) => `/${a}`)]),
];

// The suggestion popup lists the commands people use most first, then the emotes alphabetically.
export const COMMANDS_HELP = [
    { cmd: '/help', desc: 'List of available slash commands' },
    { cmd: '/whisper, /tell [User] [Message]', desc: 'Send private message' },
    { cmd: '/reply [Message]', desc: 'Reply to the last whisper' },
    { cmd: '/invite [User]', desc: 'Invite user to the room' },
    { cmd: '/inspect, /look, /finger [User]', desc: 'Inspect a user' },
    { cmd: '/whoami', desc: 'Inspect yourself' },
    { cmd: '/me [action]', desc: 'Perform a custom emote' },
    ...[...EMOTE_COMMANDS]
        .sort((a, b) => a.key.localeCompare(b.key))
        .map((c) => ({
            cmd: c.aliases ? `/${c.key}, ${c.aliases.map((a) => `/${a}`).join(', ')}` : `/${c.key}`,
            desc: c.desc,
        })),
];

// A command that needs no argument can be sent as soon as it is picked.
const noSpaceCommands = new Set([
    '/help',
    '/whoami',
    ...EMOTE_COMMANDS.filter((c) => !c.requiresTarget).flatMap((c) => [
        `/${c.key}`,
        ...(c.aliases ?? []).map((a) => `/${a}`),
    ]),
]);

export function commandNeedsSpace(command: string): boolean {
    return !noSpaceCommands.has(command);
}

// Such text is run or refused, and never stored as a plain message, which the whole chat would read.
export function isCommand(raw: string): boolean {
    return raw.trim().startsWith('/');
}

type LocalCommand = Extract<ChatCommand, { kind: 'help' | 'whoami' | 'inspect' | 'invite' | 'reply' | 'error' }>;

// A command that never reaches the server, or the error of any command; null for plain text and a stored command.
export function getLocalCommand(raw: string): LocalCommand | null {
    if (!isCommand(raw)) return null;
    const command = validateCommand(raw);
    switch (command.kind) {
        case 'builtin-emote':
        case 'emote':
        case 'whisper':
            return null;
        default:
            return command;
    }
}

type ParsedCommand = Extract<ChatCommand, { kind: 'builtin-emote' | 'emote' | 'whisper' | 'error' }>;

// A command that runs in the browser never reaches the server, so here it is unknown.
export function parseCommand(raw: string): ParsedCommand {
    const command = validateCommand(raw);
    switch (command.kind) {
        case 'builtin-emote':
        case 'emote':
        case 'whisper':
        case 'error':
            return command;
        default:
            return { kind: 'error', error: 'Unknown command' };
    }
}

export function isUnknownCommand(raw: string): boolean {
    return isCommand(raw) && !SLASH_COMMANDS.includes(raw.trim().split(' ')[0].toLowerCase());
}
