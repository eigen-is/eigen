// One chat room: a .eigenchat file in Drive, which is a standalone chat or a comment thread inside a document.
// Drive opens a room for each chat request, such as a post or an edit. The room stores, edits and deletes messages,
// keeps a comment thread's row in the document's comment index up to date, and after a post notifies the people it
// concerns, such as those mentioned and the file's watchers.

import { isCommand, parseCommand } from '@workspace/lib/chat/commands';
import { builtInEmote, emoteSentence } from '@workspace/lib/chat/format-preview';
import { chatActivityTag, chatMentionTag } from '@workspace/lib/notification/tags';
import type { ChatAttachment, ChatMessage } from '@workspace/lib/types/chat';
import type { DrivePath } from '@workspace/lib/types/drive';
import { stripEigenExtension } from '@workspace/lib/types/drive';
import type { Caller, EffectiveMember } from '@workspace/lib/types/drive-access';
import { isReference, readerRefs } from '@workspace/lib/types/drive-access';
import type { NotificationPersistInput } from '@workspace/lib/types/notification';
import type { Reference } from '@workspace/lib/types/owner';
import type { SSEventChat } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { cutOnTokenEdge, findMentions, formatMention, truncateText } from '@workspace/lib/validation';
import type { SQL } from 'drizzle-orm';
import { and, eq, ne, sql } from 'drizzle-orm';
import type { BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite';
import { ApiError } from '../core/errors';
import type { Drive } from '../drive';
import { broadcastToOwnerAndMembers, loadedReaders } from '../drive/sse-events';
import { deleteForGood } from '../drive/trash';
import type { Home } from '../home';
import { pushToHomes } from '../home/home-relay';
import type { Mount } from '../mount';
import { CONTAINER_DATA_DB, CONTAINER_MEDIA_FOLDER } from '../mount/container-dbs';
import type { User } from '../user';
import { referenceOfUser, resolveReference } from '../user/references';
import type { CommentIndex } from './comment-index';
import { RECENT_TEXT_MAX_LENGTH, withCommentIndex } from './comment-index';
import { CHAT_ROOM_DB_CONFIG } from './db-config';
import * as schema from './schema';
import { searchableMessageText, searchNames } from './search-text';
import { broadcastCommentIndexUpdated, buildChatEvent } from './sse-events';

const NOT_IN_CHAT = 'A message names only people in this chat';

export class ChatRoom {
    private constructor(
        private readonly drive: Drive,
        private readonly home: Home,
        public readonly path: DrivePath,
        private readonly dataDbId: string,
        // The document a comment thread belongs to. A chat on its own has none.
        public readonly containerPath: DrivePath | null,
    ) {}

    public static async create(drive: Drive, mount: Mount, roomId: string): Promise<void> {
        // The databases are set up in one step that cleans up after itself. A storage failure then leaves
        // no data.db row without a database, which would make every later init answer 503.
        await drive.provisionManagedDbs(mount.id, roomId, [{ name: CONTAINER_DATA_DB, config: CHAT_ROOM_DB_CONFIG }]);
        await mount.createFolder(roomId, CONTAINER_MEDIA_FOLDER);
    }

    // Finds the room's data.db. It opens nothing: each method below opens data.db for its own queries.
    public static async open(drive: Drive, home: Home, path: DrivePath): Promise<ChatRoom> {
        const dataDb = await drive.getChildByName(path.mountId, path.id, CONTAINER_DATA_DB);
        // A copy makes the room before it copies data.db into it. A request in between gets a 503 and
        // tries again, the same as a collab document.
        if (!dataDb) throw new ApiError(503, `${path.name} has no data.db yet`);
        const containerPath = await drive.findContainerPath(path.mountId, path.parentId ?? '');
        return new ChatRoom(drive, home, path, dataDb.id, containerPath);
    }

    public async postMessage(
        author: User,
        content: string,
        type: ChatMessage['type'] = 'message',
        whisperTo?: string,
        replyTo?: string,
        attachments?: ChatAttachment[],
    ): Promise<ChatMessage> {
        const actor = referenceOfUser(author);
        if (type === 'message' && isCommand(content)) {
            const command = parseCommand(content);
            switch (command.kind) {
                case 'builtin-emote':
                    type = 'emote';
                    content = command.target ? `$${command.emoteKey}:${command.target}` : `$${command.emoteKey}`;
                    break;
                case 'emote':
                    type = 'emote';
                    content = command.content;
                    break;
                case 'whisper':
                    type = 'whisper';
                    whisperTo = command.target;
                    content = command.content;
                    break;
                case 'error':
                    throw new ApiError(400, command.error);
            }
        }
        // Everyone would read text meant for one person that is no whisper, and nobody a whisper without a reader.
        if ((type === 'whisper') !== (whisperTo !== undefined)) {
            throw new ApiError(400, 'A whisper names one person, and no other message does');
        }
        // Every member can open the room's media folder, so a file would not stay between the two.
        if (type === 'whisper' && attachments && attachments.length > 0) {
            throw new ApiError(400, "A whisper can't carry files");
        }

        // Each getEffectiveMembers walks the whole chain of ACLs and teams. So the members are read once
        // here, and the targets, the event, the comment index and the notifications below all use them.
        const members = await this.drive.getEffectiveMembers(this.path.mountId, this.path.id);
        const memberRefs = peopleInChat(members);

        // A typed address is never looked up, so only the reference the chat holds for a member names them. A preview
        // reads any text in an emote's wire form as an emote, so such a target is checked whatever the type.
        const targets = [whisperTo, builtInEmote(content)?.target];
        const mentions = findMentions(content).map((mention) => mention.ref);
        if ([...mentions, ...targets].some((ref) => ref !== undefined && !memberRefs.has(ref))) {
            throw new ApiError(400, NOT_IN_CHAT);
        }
        const reader = members.find((member) => member.ref === whisperTo)?.ref ?? null;

        const message: ChatMessage = {
            id: crypto.randomUUID(),
            author: actor,
            type,
            content,
            attachments: attachments && attachments.length > 0 ? attachments : null,
            whisperTo: reader,
            replyTo: replyTo ?? null,
            editedAt: null,
            createdAt: new Date(),
        };

        // The participants are read in the same call, so a post opens data.db once.
        const participantRows = await this.withDb(async (db) => {
            await db.insert(schema.messages).values(message);
            if (type !== 'message' && type !== 'emote') return [];
            return db.selectDistinct({ author: schema.messages.author }).from(schema.messages).all();
        });

        // A system message notifies nobody, and its event reaches only the owner's tabs. No route can post
        // one, so no other tab misses such an event.
        this.broadcastMessageEvent(SSEventType.CHAT_MESSAGE_POSTED, type === 'system' ? [] : members);

        if (type !== 'whisper') {
            await this.updateCommentIndex(async (index) => {
                await index.ensureComment(this.path.name);
                await index.updateActivity(this.path.name, actor);
            }, members);
        }

        if (type !== 'system') {
            const displayName = stripEigenExtension(this.containerPath?.name ?? this.path.name);
            const targetPath = this.containerPath ?? this.path;
            // An embedded chat notifies about the container, naming the comment thread inside it.
            const thread = {
                ownerId: targetPath.ownerId,
                mountId: targetPath.mountId,
                pathId: targetPath.id,
                chatName: this.containerPath ? this.path.name : undefined,
            };
            const cut = cutOnTokenEdge(content, 100);
            const body = cut === content ? content : `${cut}...`;

            // The deliveries open each recipient's home, so they run after the post answers.
            const notify = (userIds: string[], notification: NotificationPersistInput) => {
                pushToHomes(userIds, { type: 'notification', notification });
            };
            // The message is stored already, so a failed lookup costs only that notification: it is logged, and the
            // post still answers.
            const accountsOf = (ref: Reference) =>
                resolveReference(ref).catch((error: unknown) => {
                    console.error(`Failed to look up ${ref} for a chat notification:`, error);
                    return [];
                });

            // A mentioned person hears about the message once, as a mention. So the activity notifications below
            // skip everyone in this set.
            const mentioned = new Set(type === 'whisper' ? [] : mentions.filter((ref) => ref !== actor));
            // Everyone the notifications below reach, so the watchers skip them.
            const notified = new Set<Reference>();
            if (mentioned.size > 0) {
                const mentionTitle = `${author.name} mentioned you in "${displayName}"`;
                await Promise.all(
                    [...mentioned].map(async (ref) => {
                        const accounts = await accountsOf(ref);
                        if (accounts.length === 0) return;
                        notified.add(ref);
                        // Each mention carries its own tag, so each one is its own delivery.
                        notify(
                            accounts.map((account) => account.id),
                            this.containerPath
                                ? {
                                      type: 'mention-comment',
                                      actor,
                                      title: mentionTitle,
                                      body,
                                      tag: chatMentionTag(thread, ref),
                                      details: { pathType: this.containerPath.type },
                                  }
                                : {
                                      type: 'mention-chat',
                                      actor,
                                      title: mentionTitle,
                                      body,
                                      tag: chatMentionTag(thread, ref),
                                  },
                        );
                    }),
                );
            }

            const activity: NotificationPersistInput = this.containerPath
                ? {
                      type: 'comment-reply',
                      actor,
                      title: `${author.name} commented on "${displayName}"`,
                      body,
                      tag: chatActivityTag(thread),
                      details: { pathType: this.containerPath.type },
                  }
                : {
                      type: 'chat-message',
                      actor,
                      title: `New message from ${author.name} in "${displayName}"`,
                      body,
                      tag: chatActivityTag(thread),
                  };

            if (type === 'whisper' && reader && reader !== actor) {
                notify(
                    (await accountsOf(reader)).map((account) => account.id),
                    activity,
                );
            } else if (type === 'message' || type === 'emote') {
                const participants = new Set<Reference>(participantRows.map((row) => row.author));
                participants.add(referenceOfUser(this.home.user));
                participants.delete(actor);

                // Someone who wrote here once and has no access now is no participant, and nor is an address left
                // in old data, which no member holds.
                const reached = await Promise.all(
                    [...participants].map(async (ref) => {
                        if (mentioned.has(ref) || !memberRefs.has(ref)) return [];
                        const accounts = await accountsOf(ref);
                        if (accounts.length > 0) notified.add(ref);
                        return accounts.map((account) => account.id);
                    }),
                );
                notify(reached.flat(), activity);
            }

            // A whisper is private to its reader, so it never reaches the history.
            if (type !== 'whisper') {
                await this.drive.recordFileEvent(
                    targetPath.mountId,
                    targetPath.id,
                    author,
                    {
                        eventType: 'commented',
                        details: { preview: cutOnTokenEdge(content, 80), chatName: this.path.name },
                    },
                    { notified },
                );
            }
        }

        return message;
    }

    // A page of messages in reading order: the newest, those before a message, or those after it. One that is gone, such
    // as a message just deleted that a tab still holds, is a 404: an empty answer would read as the end of the chat.
    public async getMessagesForUser(
        viewer: Caller,
        limit: number,
        cursor?: { before: string } | { after: string },
    ): Promise<ChatMessage[]> {
        const rows = await this.withDb(async (db) => {
            const newest = (where?: SQL) =>
                db
                    .select()
                    .from(schema.messages)
                    .where(where)
                    .orderBy(...schema.NEWEST_FIRST)
                    .limit(limit)
                    .all()
                    .reverse();
            if (!cursor) return newest();
            const anchor = await db
                .select({ createdAt: schema.messages.createdAt, rowid: sql<number>`rowid` })
                .from(schema.messages)
                .where(eq(schema.messages.id, 'after' in cursor ? cursor.after : cursor.before))
                .get();
            if (!anchor) throw new ApiError(404, 'Message not found');
            if ('before' in cursor) return newest(schema.olderThan(anchor));
            return db
                .select()
                .from(schema.messages)
                .where(schema.newerThan(anchor))
                .orderBy(...schema.OLDEST_FIRST)
                .limit(limit)
                .all();
        });

        // The server names each person by a mention token, which the browser shows by name like any other.
        const isViewer = (ref: Reference) => isReference(ref, viewer);
        return rows.map((row) => {
            if (row.type === 'whisper') {
                const reader = row.whisperTo ? formatMention(row.whisperTo) : 'someone';
                if (isViewer(row.author)) {
                    return { ...row, content: `whispers to ${reader}: ${row.content}` };
                }
                if (row.whisperTo && isViewer(row.whisperTo)) {
                    return { ...row, content: `whispers to you: ${row.content}` };
                }
                return {
                    ...row,
                    content: `whispers to ${reader}: [a few hushed words]`,
                    whisperTo: null,
                    attachments: null,
                };
            }
            if (row.type === 'emote') {
                return { ...row, content: emoteSentence(row.content, row.author, isViewer) };
            }
            return row;
        });
    }

    public async editMessage(messageId: string, content: string, editor: Caller): Promise<ChatMessage> {
        // An edit runs no command, so the whole chat would read what was meant as a whisper.
        if (isCommand(content)) {
            throw new ApiError(400, "An edited message can't start with a slash. Send a command as a new message.");
        }
        const now = new Date();
        const members = await this.drive.getEffectiveMembers(this.path.mountId, this.path.id);
        const memberRefs = peopleInChat(members);
        const isMessage = eq(schema.messages.id, messageId);
        const existing = await this.withDb(async (db) => {
            // No await until the write, so no delete lands in between.
            const existing = db.select().from(schema.messages).where(isMessage).get();
            if (!existing || !isReference(existing.author, editor)) {
                throw new ApiError(404, 'Message not found or not owned');
            }
            // An emote or a whisper names its target in what is stored, so an edit could retarget it unchecked.
            if (existing.type !== 'message') throw new ApiError(400, 'Only a plain message can be edited');
            // A person the message names already stays as they are, a former member included, so only a new one
            // must be in the chat now.
            const kept = new Set(findMentions(existing.content).map((mention) => mention.ref));
            if (findMentions(content).some(({ ref }) => !kept.has(ref) && !memberRefs.has(ref))) {
                throw new ApiError(400, NOT_IN_CHAT);
            }
            db.update(schema.messages).set({ content, editedAt: now }).where(isMessage).run();
            return existing;
        });

        this.broadcastMessageEvent(SSEventType.CHAT_MESSAGE_EDITED, members);
        await this.updateCommentIndex((index) => index.updateActivity(this.path.name, existing.author, false), members);
        return { ...existing, content, editedAt: now };
    }

    public async deleteMessage(messageId: string, deleter: Caller): Promise<void> {
        const isMessage = eq(schema.messages.id, messageId);
        const { existing, unnamed } = await this.withDb(async (db) => {
            // No await until the delete, so of two at once the second finds no message and lowers no count.
            const existing = db.select().from(schema.messages).where(isMessage).get();
            if (!existing || !isReference(existing.author, deleter)) {
                throw new ApiError(404, 'Message not found or not owned');
            }
            db.delete(schema.messages).where(isMessage).run();
            // Anyone who may post can name any file here, so a file goes only once no message names it.
            return { existing, unnamed: unnamedFiles(db, existing.attachments ?? []) };
        });

        if (unnamed.length > 0) {
            // An attachment is a file name in this chat's own media folder. It is looked up only there, so a
            // crafted name can't delete another path of the owner's. It goes for good, like the message.
            const { mount } = await this.drive.resolveFile(this.path.mountId, this.path.id);
            const mediaFolder = await mount.getChildByName(this.path.id, CONTAINER_MEDIA_FOLDER);
            if (mediaFolder) {
                for (const name of unnamed) {
                    const media = await mount.getChildByName(mediaFolder.id, name);
                    // The lookup ignores case, so a name in another spelling finds a file the query did not ask about.
                    if (media?.name === name) await deleteForGood(this.drive, mount, media);
                }
            }
        }

        const members = await this.drive.getEffectiveMembers(this.path.mountId, this.path.id);
        this.broadcastMessageEvent(SSEventType.CHAT_MESSAGE_DELETED, members);

        if (existing.type !== 'whisper') {
            await this.updateCommentIndex((index) => index.decrementCount(this.path.name), members);
        }
    }

    public async namesFile(name: string): Promise<boolean> {
        return this.withDb(async (db) => unnamedFiles(db, [name]).length === 0);
    }

    // Sends the event to the tabs of the owner and of every effective member. Nobody waits for it, so a failure is
    // logged and never breaks the change.
    private broadcastMessageEvent(type: SSEventChat['type'], members: readonly EffectiveMember[]): void {
        const event = buildChatEvent(type, {
            chatId: this.path.id,
            ownerId: this.path.ownerId,
            mountId: this.path.mountId,
        });
        const readers = loadedReaders(this.path.ownerId, readerRefs(members));
        broadcastToOwnerAndMembers(this.path.ownerId, readers, event).catch((error: unknown) => {
            console.error('Failed to broadcast a chat event:', error);
        });
    }

    // Runs every query of one call on data.db, held open for just that long. The callers read all
    // they need inside fn, so nothing in fn waits on another lock or opens data.db a second time.
    private async withDb<T>(fn: (db: BunSQLiteDatabase<typeof schema>) => Promise<T>): Promise<T> {
        return this.drive.withDatabase(this.path.mountId, CHAT_ROOM_DB_CONFIG, this.dataDbId, (managed) =>
            fn(managed.db),
        );
    }

    // Applies fn to the thread's row in the document's comment index, and writes the thread's newest
    // text. A chat on its own has no index.
    private async updateCommentIndex(
        fn: (index: CommentIndex) => Promise<void>,
        members: readonly EffectiveMember[],
    ): Promise<void> {
        if (!this.containerPath) return;
        try {
            await withCommentIndex(this.drive, this.containerPath.mountId, this.containerPath.id, async (index) => {
                await fn(index);
                // The text is read again right before it is written. Of two posts at once, the one that
                // writes last then also writes the text that holds both.
                const recentText = await this.withDb(buildRecentText);
                await index.setRecentText(this.path.name, recentText);
            });

            broadcastCommentIndexUpdated(
                this.drive,
                this.path.ownerId,
                this.path.mountId,
                this.containerPath.id,
                members,
            ).catch((error: unknown) => console.error('Failed to broadcast the comment index:', error));
        } catch (error) {
            console.error('Failed to update comment index:', error);
        }
    }
}

// No message names or tells a member who can't read the chat.
function peopleInChat(members: readonly EffectiveMember[]): ReadonlySet<string> {
    return new Set(readerRefs(members));
}

// The file names among the attachments that no message names, in exactly that spelling.
function unnamedFiles(db: BunSQLiteDatabase<typeof schema>, attachments: readonly ChatAttachment[]): string[] {
    const rows = db.all<{ name: string }>(sql`
        SELECT value AS name FROM json_each(${JSON.stringify(attachments)})
        WHERE type = 'text' AND value NOT IN (
            SELECT attachment.value FROM ${schema.messages}, json_each(${schema.messages.attachments}) AS attachment
        )
    `);
    return rows.map((row) => row.name);
}

// The newest text of the thread, newest first, for the comment index. It is built again in full on
// every write, so a deleted message leaves it and an edit never shows twice. Threads are short.
async function buildRecentText(db: BunSQLiteDatabase<typeof schema>): Promise<string> {
    const rows = await db
        .select({
            type: schema.messages.type,
            content: schema.messages.content,
            author: schema.messages.author,
        })
        .from(schema.messages)
        .where(and(schema.SEARCHABLE_MESSAGES, ne(schema.messages.content, '')))
        .orderBy(...schema.NEWEST_FIRST)
        // Every row adds at least one character, because empty messages are left out above. So this
        // many rows always fill the cap, and the query needn't read the whole thread.
        .limit(RECENT_TEXT_MAX_LENGTH)
        .all();
    const nameOf = searchNames();
    let text = '';
    for (const row of rows) {
        const content = await searchableMessageText(row, nameOf);
        text = text ? `${text}\n${content}` : content;
        if (text.length >= RECENT_TEXT_MAX_LENGTH) break;
    }
    return truncateText(text, RECENT_TEXT_MAX_LENGTH);
}
