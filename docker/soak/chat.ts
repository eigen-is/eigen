// The soak's Chat domain: one room on the team's S3 drive, where every user posts messages that each carry a unique
// marker and now and then reads the newest page. A message is acknowledged when its post answers 200, which comes
// after the server stored it; a post without an answer leaves its marker uncertain. The final check pages the whole
// room and finds every acknowledged marker; one missing is a LOST_EDIT. run.ts makes it with makeChat and runs its ops
// in each user's loop.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CanaryToken, Domain, OpSpec, Problem, Run, User } from './lib';
import { canaryToken, judge, said, say, teamDrive } from './lib';

export type Post = { by: number; acked: boolean };
export type Room = { ownerId: string; mountId: string; chatId: string; posts: Record<string, Post> };

const MARKER = /\bcm\d+x\d+\b/;
const PAGE = 200;

export function markerOf(content: string): string | undefined {
    return content.match(MARKER)?.[0];
}

export function compare(room: Pick<Room, 'posts'>, listed: readonly string[]): Problem[] {
    const problems: Problem[] = [];
    const found = new Set(listed.flatMap((content) => markerOf(content) ?? []));
    for (const [marker, post] of Object.entries(room.posts)) {
        if (!post.acked) problems.push({ what: 'uncertain', detail: `chat ${marker}` });
        else if (!found.has(marker))
            problems.push({ what: 'LOST_EDIT', detail: `chat ${marker} by u${post.by} acknowledged, missing` });
    }
    for (const marker of found) {
        if (!(marker in room.posts)) problems.push({ what: 'chat markers', detail: `${marker} listed, never posted` });
    }
    return problems;
}

type ChatState = { counter: number; room: Room | null; canaries: CanaryToken[] };

export function makeChat(run: Run): Domain {
    const file = join(run.dir, 'chat.json');
    const state: ChatState = existsSync(file)
        ? JSON.parse(readFileSync(file, 'utf8'))
        : { counter: 0, room: null, canaries: [] };
    const spec = (op: string): OpSpec => ({ domain: 'chat', op, from: Date.now(), s3: true });
    const roomOf = (): Room => {
        if (state.room === null) throw new Error('the chat room was never seeded');
        return state.room;
    };
    const messages = (user: User, room: Room) =>
        user.api.chat({ ownerId: room.ownerId })({ mountId: room.mountId })({ chatId: room.chatId }).messages;

    async function post(user: User): Promise<void> {
        const room = roomOf();
        const marker = `cm${user.i}x${++state.counter}`;
        room.posts[marker] = { by: user.i, acked: false };
        const answer = await messages(user, room).post({ content: `${marker} from u${user.i}` });
        room.posts[marker].acked = (await judge(run, user, spec('post'), answer)) === 'ok';
    }

    async function read(user: User): Promise<void> {
        const room = roomOf();
        await judge(run, user, spec('read'), await messages(user, room).get({ query: { limit: 50 } }));
    }

    async function seed(): Promise<void> {
        const user = run.users[0];
        const team = await teamDrive(user);
        const created = await user.api
            .chat({ ownerId: team.ownerId })({ mountId: team.mountId })
            .rooms.post({ fileName: 'Soak room' });
        if (created.data === null) throw new Error(`the chat room: ${created.status} ${await said(created)}`);
        const room: Room = { ownerId: team.ownerId, mountId: team.mountId, chatId: created.data.id, posts: {} };
        state.room = room;
        const token = canaryToken(user);
        const canary = await messages(user, room).post({ content: `[canary] ${token}` });
        if (canary.data === null) throw new Error(`the chat canary: ${canary.status} ${await said(canary)}`);
        // The canary's path pages back from the message after it, so its owner reads it however long the room grows.
        const after = await messages(user, room).post({ content: 'The soak starts here.' });
        if (after.data === null) throw new Error(`the chat room's first post: ${after.status} ${await said(after)}`);
        const base = `/chat/${room.ownerId}/${room.mountId}/${room.chatId}/messages`;
        const paths = [`${base}?limit=1&before=${after.data.id}`, base];
        state.canaries.push({ token, owner: 0, searchable: false, paths });
        save();
        say(`chat seeded: room ${room.chatId}`);
    }

    function save(): void {
        writeFileSync(file, JSON.stringify(state));
    }

    // Every message of the room, newest page first, each page in reading order.
    async function final(): Promise<Problem[]> {
        const room = roomOf();
        const user = run.users[0];
        const listed: string[] = [];
        let before: string | undefined;
        for (;;) {
            const page = await messages(user, room).get({ query: { limit: PAGE, before } });
            if (page.data === null) {
                save();
                return [{ what: 'chat read', detail: `a page → ${page.status} ${await said(page)}` }];
            }
            listed.push(...page.data.map((message) => message.content));
            if (page.data.length < PAGE) break;
            before = page.data[0].id;
        }
        save();
        return compare(room, listed);
    }

    return {
        name: 'chat',
        weight: 5,
        seed,
        ops: [
            { name: 'post', weight: 85, run: post },
            { name: 'read', weight: 15, run: read },
        ],
        canaryTokens: () => state.canaries,
        final,
        save,
    };
}
