// A chat's body for Drive's content search: its newest messages as plain text, one line per message, each
// line starting with its author's name. The content reindex queue reads it when a chat file is due, the way it
// extracts any other document. It holds the chat's data.db only while it reads.

import type { DrivePath } from '@workspace/lib/types/drive';
import { and, sql } from 'drizzle-orm';
import { CHAT_ROOM_DB_CONFIG } from '../chat/db-config';
import { messages, NEWEST_FIRST, olderThan, SEARCHABLE_MESSAGES } from '../chat/schema';
import { searchableMessageText, searchNames } from '../chat/search-text';
import type { Mount } from '../mount';
import { CONTAINER_DATA_DB } from '../mount/container-dbs';
import type { CappedText } from '../search/limits';
import { appendCapped } from '../search/limits';

const CHAT_CONTENT_PAGE = 512;

// The newest searchable messages of a chat, up to capBytes, because they best answer a search for the chat
// that mentioned something. It reads from the end through idx_messages_createdAt and never scans the chat.
export async function readChatContent(mount: Mount, drivePath: DrivePath, capBytes: number): Promise<string> {
    const dataDbPath = await mount.getChildByName(drivePath.id, CONTAINER_DATA_DB);
    if (!dataDbPath) return '';

    const nameOf = searchNames();

    // It reads the newest messages a page at a time, on the same keyset as getMessagesForUser, and stops once
    // `out` is full. So a long chat never loads more than one page past the cap.
    return mount.withDatabase(CHAT_ROOM_DB_CONFIG, dataDbPath.id, async (managedDb) => {
        const out: CappedText = { parts: [], bytes: 0 };
        let before: { createdAt: Date; rowid: number } | undefined;
        while (true) {
            const page = managedDb.db
                .select({
                    type: messages.type,
                    content: messages.content,
                    author: messages.author,
                    createdAt: messages.createdAt,
                    rowid: sql<number>`rowid`,
                })
                .from(messages)
                .where(and(SEARCHABLE_MESSAGES, before && olderThan(before)))
                .orderBy(...NEWEST_FIRST)
                .limit(CHAT_CONTENT_PAGE)
                .all();
            for (const row of page) {
                const line = `${await nameOf(row.author)}: ${await searchableMessageText(row, nameOf)}`;
                if (!appendCapped(out, line, capBytes)) return out.parts.join('\n');
            }
            if (page.length < CHAT_CONTENT_PAGE) return out.parts.join('\n');
            before = page[page.length - 1];
        }
    });
}
