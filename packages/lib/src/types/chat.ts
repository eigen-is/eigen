// The chat types the API and the apps share, such as a message with its attachments, a room member
// and the comment index entry that the comments panel shows. A message and a member name their person by
// reference.

import type { DrivePath } from './drive';
import type { AttachmentReference } from './drive-reference';
import type { Reference, ReferenceKind } from './owner';

// New chats go into the folder with this name. It is looked up by name each time, so a user may
// rename, move or delete it.
export const CHATS_FOLDER_NAME = 'chats';

// Who a person chat is with: a member or an outside address. A team chat lives in the team's drive instead.
export const CHAT_MEMBER_KINDS: readonly ReferenceKind[] = ['person', 'email'];

// A chat found by its members. canWrite is true when the caller owns the chat or may write to it.
export type ChatMatch = {
    path: DrivePath;
    canWrite: boolean;
};

export type ChatMessageType = 'message' | 'emote' | 'whisper' | 'system';

export type ChatAttachment = string | AttachmentReference;

export function isAttachmentReference(a: ChatAttachment): a is AttachmentReference {
    return typeof a === 'object' && a.type === 'reference';
}

export type ChatMessage = {
    id: string;
    author: Reference;
    type: ChatMessageType;
    content: string;
    attachments: ChatAttachment[] | null;
    whisperTo: Reference | null;
    replyTo: string | null;
    editedAt: Date | null;
    deletedAt: Date | null;
    createdAt: Date;
};

// The address is the one the lookup shows for the member, which a typed whisper or emote target is matched with.
// A chat slash command as validateCommand reads it. A whisper or an emote names its person by reference, and a local
// command such as /invite by the address as typed.
export type ChatCommand =
    | { kind: 'help' }
    | { kind: 'whoami' }
    | { kind: 'builtin-emote'; emoteKey: string; target?: Reference }
    | { kind: 'emote'; content: string }
    | { kind: 'whisper'; target: Reference; content: string }
    | { kind: 'reply'; content: string }
    | { kind: 'invite'; target: string }
    | { kind: 'inspect'; target: string }
    | { kind: 'error'; error: string };

export type RoomMember = {
    ref: Reference;
    email: string;
    displayName: string;
};

export type CommentEntry = {
    chatName: string;
    status: 'open' | 'resolved';
    resolvedBy: Reference | null;
    resolvedAt: Date | null;
    lastAuthor: Reference | null;
    lastActivityAt: Date | null;
    messageCount: number;
    createdAt: Date;
    assignee: Reference | null;
    title: string | null;
};
