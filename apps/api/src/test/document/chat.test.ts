import { beforeAll, expect, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import type { DrivePath } from '@workspace/lib/types/drive';
import { CHAT_ROOM_DB_CONFIG } from '../../lib/chat/db-config';
import { messages } from '../../lib/chat/schema';
import { readChatContent } from '../../lib/document/chat';
import { getHome } from '../../lib/home';
import type { Mount } from '../../lib/mount';
import { CONTENT_INDEX_MAX_BYTES } from '../../lib/search/limits';
import type { TestContext } from '../setup';
import { driveGet, drivePost, firstMountId, getTestContext } from '../setup';
import { present } from '../wait-test-helpers';

let ctx: TestContext;
let mountId: string;
let rootId: string;

beforeAll(async () => {
    ctx = await getTestContext();
    mountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
    const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
    rootId = root.id;
});

async function chatWith(fileName: string, contents: string[]): Promise<{ mount: Mount; path: DrivePath }> {
    const { sessionToken, id: userId } = ctx.alice.user;
    const chat = await drivePost<DrivePath>(sessionToken, userId, mountId, `folder/${rootId}/create/chat`, {
        fileName,
    });
    const home = await getHome(userId);
    const { mount, path } = await home.drive.resolveFile(mountId, chat.id);
    const dataDb = present(await mount.getChildByName(path.id, 'data.db'), "the chat's data.db");
    const createdAt = new Date('2026-10-05T12:00:00Z');
    const rows = contents.map((content) => ({
        id: crypto.randomUUID(),
        author: testRef(userId),
        type: 'message' as const,
        content,
        createdAt,
    }));
    await mount.withDatabase(CHAT_ROOM_DB_CONFIG, dataDb.id, async (managedDb) => {
        managedDb.db.insert(messages).values(rows).run();
    });
    return { mount, path };
}

// createdAt is whole seconds and the read pages back 512 rows at a time: a busy second spanning a page
// edge must not lose the rest of that second.
test('the search text of a chat keeps every message of a second that spans a page edge', async () => {
    const contents = Array.from({ length: 600 }, (_, i) => `message ${i}`);
    const { mount, path } = await chatWith('Busy Second Chat', contents);

    const text = await readChatContent(mount, path);
    expect(text.split('\n')).toHaveLength(600);
});

test('the search text of a chat is cut to its limit in bytes, newest message first', async () => {
    const { mount, path } = await chatWith('Chinese Chat', ['旧'.repeat(20_000), '新'.repeat(20_000)]);

    const text = await readChatContent(mount, path);
    // The cut falls between two characters of three bytes, so up to two bytes stay unused.
    expect(Buffer.byteLength(text)).toBeWithin(CONTENT_INDEX_MAX_BYTES - 2, CONTENT_INDEX_MAX_BYTES + 1);
    expect(text.match(/新/g)).toHaveLength(20_000);
    expect(text).toEndWith('旧');
});
