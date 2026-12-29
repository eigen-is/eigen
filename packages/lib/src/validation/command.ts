// Reads a chat slash command, for the browser and the server alike: which command it is, its person or text, and
// whether it names its target as it must. A command about someone in the chat, such as a whisper, names them by the
// mention token the message box writes, and /invite names a person by their address. It is the one reader of the grammar.

import { getEmoteCommand, resolveEmoteKey } from '../core/chat/emotes';
import type { ChatCommand } from '../types/chat';
import { parseEmailAddress } from './email';
import { readMention } from './mention-token';

// A command and its aliases, which the message box also reads while the user still types.
export const WHISPER_COMMANDS: ReadonlySet<string> = new Set(['whisper', 'tell']);
export const INSPECT_COMMANDS: ReadonlySet<string> = new Set(['inspect', 'look', 'finger']);

export function validateCommand(raw: string): ChatCommand {
    const trimmed = raw.trim();

    if (!trimmed.startsWith('/')) {
        return { kind: 'error', error: 'A command starts with a plain /, with nothing before it' };
    }

    const spaceIdx = trimmed.indexOf(' ');
    const cmdWord = (spaceIdx > 0 ? trimmed.slice(1, spaceIdx) : trimmed.slice(1)).toLowerCase();
    const rest = spaceIdx > 0 ? trimmed.slice(spaceIdx + 1).trim() : '';

    if (cmdWord === 'help' && !rest) return { kind: 'help' };

    if (cmdWord === 'whoami') {
        if (rest) return { kind: 'error', error: '/whoami does not accept a target' };
        return { kind: 'whoami' };
    }

    const emoteKey = resolveEmoteKey(cmdWord);
    if (emoteKey) {
        const cmd = getEmoteCommand(emoteKey);
        if (!cmd) return { kind: 'error', error: `Unknown emote: /${cmdWord}` };

        if (cmd.requiresTarget && !rest) {
            return { kind: 'error', error: `/${cmdWord} requires a target` };
        }
        if (rest && !cmd.canTarget && !cmd.requiresTarget) {
            return { kind: 'error', error: `/${cmdWord} does not accept a target` };
        }
        if (!rest) return { kind: 'builtin-emote', emoteKey };
        const target = readMention(rest);
        if (!target) return { kind: 'error', error: 'An emote names a person picked from the list' };
        return { kind: 'builtin-emote', emoteKey, target };
    }

    if (cmdWord === 'me') {
        if (!rest) return { kind: 'error', error: '/me requires an action description' };
        return { kind: 'emote', content: rest };
    }

    if (WHISPER_COMMANDS.has(cmdWord)) {
        const si = rest.indexOf(' ');
        if (si <= 0) return { kind: 'error', error: `/${cmdWord} requires a person and a message` };
        const target = readMention(rest.slice(0, si));
        if (!target) return { kind: 'error', error: 'A whisper names a person picked from the list' };
        return { kind: 'whisper', target, content: rest.slice(si + 1) };
    }

    if (cmdWord === 'reply') {
        if (!rest) return { kind: 'error', error: '/reply requires a message' };
        return { kind: 'reply', content: rest };
    }

    if (cmdWord === 'invite') {
        if (!rest) return { kind: 'error', error: 'invite target cannot be empty' };
        const target = parseEmailAddress(rest);
        return target ? { kind: 'invite', target } : { kind: 'error', error: `'${rest}' is not a valid email address` };
    }

    if (INSPECT_COMMANDS.has(cmdWord)) {
        const target = readMention(rest);
        if (!target) return { kind: 'error', error: `/${cmdWord} names a person picked from the list` };
        return { kind: 'inspect', target };
    }

    const cmd = trimmed.split(' ')[0];
    return { kind: 'error', error: `Unknown command: ${cmd}\nType /help to see available commands.` };
}
