// Reads a chat slash command, for the browser and the server alike: which command it is, its person or text, and
// whether it names its target as it must. A whisper or an emote names a person by the mention token the message box
// writes for them, and a local command such as /invite by a typed address. It is the one reader of the grammar.

import { getEmoteCommand, resolveEmoteKey } from '../core/chat/emotes';
import type { ChatCommand } from '../types/chat';
import { validateEmailTarget } from './email';
import { readMention } from './mention-token';

export function validateCommand(raw: string): ChatCommand {
    const trimmed = raw.trim();

    if (!trimmed.startsWith('/')) {
        return { kind: 'error', error: 'Command must start with /' };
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

    if (cmdWord === 'whisper' || cmdWord === 'tell') {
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
        const emailError = validateEmailTarget(rest, 'invite target');
        if (emailError) return { kind: 'error', error: emailError };
        return { kind: 'invite', target: rest };
    }

    if (cmdWord === 'inspect' || cmdWord === 'look' || cmdWord === 'finger') {
        if (!rest) return { kind: 'error', error: 'inspect target cannot be empty' };
        const emailError = validateEmailTarget(rest, 'inspect target');
        if (emailError) return { kind: 'error', error: emailError };
        return { kind: 'inspect', target: rest };
    }

    const cmd = trimmed.split(' ')[0];
    return { kind: 'error', error: `Unknown command: ${cmd}` };
}
