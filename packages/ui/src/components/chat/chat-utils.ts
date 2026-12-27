// Reads what the chat composer holds to decide which people it suggests after a slash command, such as a room member
// for /whisper or a contact for /invite, which commands name someone in the chat, and whether the text is a whisper.

import { getEmoteCommand, resolveEmoteKey } from '@workspace/lib/chat';

const WHISPER_COMMANDS = new Set(['whisper', 'tell']);
const INSPECT_COMMANDS = new Set(['inspect', 'look', 'finger']);

type SlashTargetContext = {
    query: string;
    // Someone in the chat goes in as a pill, a contact as their address.
    mode: 'members' | 'contacts';
    appendSpace: boolean;
};

export function getSlashTargetQuery(text: string): SlashTargetContext | null {
    const trimmed = text.trimStart();
    if (!trimmed.startsWith('/')) return null;

    const spaceIdx = trimmed.indexOf(' ');
    if (spaceIdx <= 0) return null;

    const cmdWord = trimmed.slice(1, spaceIdx).toLowerCase();
    const rest = trimmed.slice(spaceIdx + 1);
    if (rest.includes(' ')) return null;

    if (cmdWord === 'invite') return { query: rest, mode: 'contacts', appendSpace: false };
    // A whisper's text follows its target, and the other commands end with it.
    if (takesPerson(cmdWord)) return { query: rest, mode: 'members', appendSpace: WHISPER_COMMANDS.has(cmdWord) };
    return null;
}

// The commands about someone in the chat, whose target is always a pill.
export function takesPerson(cmdWord: string): boolean {
    if (WHISPER_COMMANDS.has(cmdWord) || INSPECT_COMMANDS.has(cmdWord)) return true;
    const emoteKey = resolveEmoteKey(cmdWord);
    const emote = emoteKey ? getEmoteCommand(emoteKey) : undefined;
    return !!(emote?.canTarget || emote?.requiresTarget);
}

// A /reply is a whisper too, to whoever whispered last.
export function isWhisper(text: string): boolean {
    const [command] = text.trim().toLowerCase().split(' ');
    return command === '/reply' || (command.startsWith('/') && WHISPER_COMMANDS.has(command.slice(1)));
}
