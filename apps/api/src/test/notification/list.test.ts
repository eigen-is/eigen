import { beforeAll, expect, setSystemTime, test } from 'bun:test';
import type { Notification } from '@workspace/lib/types/notification';
import { SSEventType } from '@workspace/lib/types/sse';
import { getHome } from '../../lib/home';
import type { TestUser } from '../setup';
import { assertJson, authedRequest, collectSSE, freshUser, getTestContext } from '../setup';

let user: TestUser;

beforeAll(async () => {
    await getTestContext();
    user = await freshUser('List');
});

// Chat's unread dots read the bell's list, so an unread row buried under 50 newer read rows must still be on it.
test('the first page holds every unread row as well as the newest 50', async () => {
    const home = await getHome(user.id);
    const start = Date.now() - 60 * 60 * 1000;
    setSystemTime(new Date(start));
    home.notifications.persist({ type: 'chat-message', title: 'Old chat', tag: 'chat-message:o:m:buried-chat' });
    for (let i = 1; i <= 50; i++) {
        setSystemTime(new Date(start + i * 1000));
        home.notifications.persist({ type: 'share', title: `Share ${i}`, tag: `share:${i}` });
        home.notifications.markRead(home.notifications.list(1)[0].id);
    }
    setSystemTime();

    const list = await assertJson<Notification[]>(await authedRequest(user.sessionToken, `/notifications/${user.id}`));
    expect(list).toHaveLength(51);
    expect(list[0]?.tag).toBe('share:50');
    expect(list[50]?.tag).toBe('chat-message:o:m:buried-chat');
});

test("the unread count is the owner's alone, and counts only the unread rows", async () => {
    const { bob } = await getTestContext();
    const owner = await freshUser('Unread');
    const home = await getHome(owner.id);
    for (const i of [1, 2, 3]) home.notifications.persist({ type: 'share', title: `Share ${i}`, tag: `share:${i}` });
    home.notifications.markRead(home.notifications.list(1)[0].id);

    const path = `/notifications/${owner.id}/unread-count`;
    expect(await assertJson<{ count: number }>(await authedRequest(owner.sessionToken, path))).toEqual({ count: 2 });
    expect((await authedRequest(bob.user.sessionToken, path)).status).toBe(403);
});

test("nobody else lists, marks read or deletes the owner's notifications", async () => {
    const { bob } = await getTestContext();
    const owner = await freshUser('Guarded');
    const { notifications } = await getHome(owner.id);
    notifications.persist({ type: 'share', title: 'Share', tag: 'share:guarded' });
    const { id } = notifications.list(1)[0];

    const asBob = async (path: string, method: string) =>
        (await authedRequest(bob.user.sessionToken, `/notifications/${owner.id}${path}`, { method })).status;
    expect(await asBob('', 'GET')).toBe(403);
    expect(await asBob(`/${id}/read`, 'PATCH')).toBe(403);
    expect(await asBob('/mark-all-read', 'POST')).toBe(403);
    expect(await asBob(`/${id}`, 'DELETE')).toBe(403);
    expect(notifications.unreadCount()).toBe(1);
});

test('the owner marks all her notifications read', async () => {
    const owner = await freshUser('Mark All');
    const { notifications } = await getHome(owner.id);
    for (const i of [1, 2]) notifications.persist({ type: 'share', title: `Share ${i}`, tag: `share:${i}` });

    const path = `/notifications/${owner.id}`;
    const marked = await authedRequest(owner.sessionToken, `${path}/mark-all-read`, { method: 'POST' });
    expect(await assertJson<{ success: boolean }>(marked)).toEqual({ success: true });
    const list = await assertJson<Notification[]>(await authedRequest(owner.sessionToken, path));
    expect(list.map((n) => n.read)).toEqual([true, true]);
});

// Anyone can mail an invitation with a megabyte of title, and one that cancels 50 dates of it leaves 50 notices.
test('a notice keeps the start of a very long title, in the list and in the live event', async () => {
    const owner = await freshUser('Long');
    const stream = await collectSSE(owner.id);
    const long = 'a very long title '.repeat(50_000);
    (await getHome(owner.id)).notify({
        type: 'calendar-invite',
        title: long,
        body: long,
        tag: 'calendar-invite:long:0',
    });

    const path = `/notifications/${owner.id}`;
    const [stored] = await assertJson<Notification[]>(await authedRequest(owner.sessionToken, path));
    expect(stored.title).toStartWith('a very long title');
    expect(stored.body).toStartWith('a very long title');
    expect(JSON.stringify([stored, stream.events]).length).toBeLessThan(5_000);
    expect(stream.events.map((event) => event.type)).toContain(SSEventType.NOTIFICATION_CREATED);
    stream.stop();
});
