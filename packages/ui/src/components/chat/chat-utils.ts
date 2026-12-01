// Reads what the chat composer holds to decide which people it suggests after a slash command, such as a room member
// for /whisper or a contact for /invite, and which commands name their person with a pill.

import { getEmoteCommand, resolveEmoteKey } from '@workspace/lib/chat';

type SlashTargetContext = {
    query: string;
    mode: 'members' | 'contacts';
    appendSpace: boolean;
    // A whisper or an emote takes the person as a pill; a command that runs here, such as /invite, as their address.
    pill: boolean;
};

export function getSlashTargetQuery(text: string): SlashTargetContext | null {
    const trimmed = text.trimStart();
    if (!trimmed.startsWith('/')) return null;

    const spaceIdx = trimmed.indexOf(' ');
    if (spaceIdx <= 0) return null;

    const cmdWord = trimmed.slice(1, spaceIdx).toLowerCase();
    const rest = trimmed.slice(spaceIdx + 1);
    if (rest.includes(' ')) return null;

    if (cmdWord === 'invite') return { query: rest, mode: 'contacts', appendSpace: false, pill: false };
    // A whisper's text follows its target, and an emote ends with it.
    if (takesPerson(cmdWord)) {
        return { query: rest, mode: 'members', appendSpace: !resolveEmoteKey(cmdWord), pill: true };
    }
    if (cmdWord === 'inspect' || cmdWord === 'look' || cmdWord === 'finger') {
        return { query: rest, mode: 'members', appendSpace: false, pill: false };
    }
    return null;
}

// A whisper, and an emote that can target someone: the commands whose target is always a pill.
export function takesPerson(cmdWord: string): boolean {
    if (cmdWord === 'whisper' || cmdWord === 'tell') return true;
    const emoteKey = resolveEmoteKey(cmdWord);
    const emote = emoteKey ? getEmoteCommand(emoteKey) : undefined;
    return !!(emote?.canTarget || emote?.requiresTarget);
}
