// Checks a chat slash command before it is sent, for the browser and the server alike: whether it is a known emote,
// a whisper or a local command, and whether it names its target as it must. A whisper or an emote names a person by
// the mention token the message box writes for them, and a local command such as /invite by a typed address.

import { getEmoteCommand, resolveEmoteKey } from '../core/chat/emotes';
import { validateEmailTarget } from './email';
import { readMention } from './mention-token';

type CommandValidationResult =
    | {
          valid: true;
          kind: 'builtin-emote' | 'emote' | 'whisper' | 'reply' | 'invite' | 'help' | 'inspect' | 'whoami';
      }
    | { valid: false; error: string };

export function validateCommand(raw: string): CommandValidationResult {
    const trimmed = raw.trim();

    if (!trimmed.startsWith('/')) {
        return { valid: false, error: 'Command must start with /' };
    }

    const spaceIdx = trimmed.indexOf(' ');
    const cmdWord = (spaceIdx > 0 ? trimmed.slice(1, spaceIdx) : trimmed.slice(1)).toLowerCase();
    const rest = spaceIdx > 0 ? trimmed.slice(spaceIdx + 1).trim() : '';

    if (cmdWord === 'help' && !rest) return { valid: true, kind: 'help' };

    if (cmdWord === 'whoami') {
        if (rest) return { valid: false, error: '/whoami does not accept a target' };
        return { valid: true, kind: 'whoami' };
    }

    const emoteKey = resolveEmoteKey(cmdWord);
    if (emoteKey) {
        const cmd = getEmoteCommand(emoteKey);
        if (!cmd) return { valid: false, error: `Unknown emote: /${cmdWord}` };

        if (cmd.requiresTarget && !rest) {
            return { valid: false, error: `/${cmdWord} requires a target` };
        }
        if (rest && !cmd.canTarget && !cmd.requiresTarget) {
            return { valid: false, error: `/${cmdWord} does not accept a target` };
        }
        if (rest && !readMention(rest)) return { valid: false, error: 'An emote names a person picked from the list' };
        return { valid: true, kind: 'builtin-emote' };
    }

    if (cmdWord === 'me') {
        if (!rest) return { valid: false, error: '/me requires an action description' };
        return { valid: true, kind: 'emote' };
    }

    if (cmdWord === 'whisper' || cmdWord === 'tell') {
        const si = rest.indexOf(' ');
        if (si <= 0) return { valid: false, error: `/${cmdWord} requires a person and a message` };
        if (!readMention(rest.slice(0, si))) {
            return { valid: false, error: 'A whisper names a person picked from the list' };
        }
        return { valid: true, kind: 'whisper' };
    }

    if (cmdWord === 'reply') {
        if (!rest) return { valid: false, error: '/reply requires a message' };
        return { valid: true, kind: 'reply' };
    }

    if (cmdWord === 'invite') {
        if (!rest) return { valid: false, error: 'invite target cannot be empty' };
        const emailError = validateEmailTarget(rest, 'invite target');
        if (emailError) return { valid: false, error: emailError };
        return { valid: true, kind: 'invite' };
    }

    if (cmdWord === 'inspect' || cmdWord === 'look' || cmdWord === 'finger') {
        if (!rest) return { valid: false, error: 'inspect target cannot be empty' };
        const emailError = validateEmailTarget(rest, 'inspect target');
        if (emailError) return { valid: false, error: emailError };
        return { valid: true, kind: 'inspect' };
    }

    const cmd = trimmed.split(' ')[0];
    return { valid: false, error: `Unknown command: ${cmd}` };
}
