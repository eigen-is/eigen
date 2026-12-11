// The soak's Chat domain: one room on the team's S3 drive where every user posts marker messages and reads the newest
// page, and a room in each user's own drive whose owner takes its ring neighbour out and lets it back in while that
// member posts and reads. A post is acknowledged when it answers 200, after the server stored it, uncertain without an
// answer, and never stored when refused. The final check pages every room as its owner and finds every acknowledged
// marker, one missing a LOST_EDIT; then each owner takes its member out through the room's ACL, and the room gets a
// canary for the sweep.

import type { DriveACL } from '@workspace/lib/types/drive-access';
import { DEFAULT_MOUNT_ID } from '@workspace/lib/types/mount';
import type { AccessChange } from './access';
import { endChange, expectedAccess, levelIn, settleGrant, startChange } from './access';
import type { Client } from './client';
import { must, said } from './client';
import type { CanaryToken, Domain, OpClass, OpSpec, Problem, Run, User } from './lib';
import { canaryToken, judge, persisted, record, say, teamDrive, UNCERTAIN } from './lib';

type Post = { by: number; acked: boolean };
type Room = { ownerId: string; mountId: string; chatId: string; posts: Record<string, Post> };
// `access` logs the member's grant, the seed's first.
type MemberRoom = Room & { owner: number; member: number; access: AccessChange<'member'>[] };

const MARKER = /\bcm\d+x\d+\b/;
const PAGE = 200;

export function chatMarkerOf(content: string): string | undefined {
    return content.match(MARKER)?.[0];
}

export function compareChat(room: Pick<Room, 'posts'>, listed: readonly string[]): Problem[] {
    const problems: Problem[] = [];
    const found = new Set(listed.flatMap((content) => chatMarkerOf(content) ?? []));
    for (const [marker, post] of Object.entries(room.posts)) {
        if (!post.acked) problems.push({ what: UNCERTAIN, detail: `chat ${marker}` });
        else if (!found.has(marker))
            problems.push({ what: 'LOST_EDIT', detail: `chat ${marker} by u${post.by} acknowledged, missing` });
    }
    for (const marker of found) {
        if (!(marker in room.posts)) problems.push({ what: 'chat markers', detail: `${marker} listed, never posted` });
    }
    return problems;
}

// The route refuses a post before it stores anything, so a refused marker was never posted.
function settlePost(room: Room, marker: string, cls: OpClass): void {
    if (cls === 'refused' || cls === 'ACCESS_RACE') delete room.posts[marker];
    else room.posts[marker].acked = cls === 'ok';
}

// Whether the owner's search by its member found the room as the member's grant says; a race allows either.
export function membershipAgrees(access: 'member' | 'none' | 'race', listed: boolean): boolean {
    return access === 'race' || listed === (access === 'member');
}

type ChatState = { counter: number; room: Room | null; rooms: MemberRoom[]; canaries: CanaryToken[] };

export function makeChat(run: Run): Domain {
    const { state, save } = persisted<ChatState>(run, 'chat', () => ({
        counter: 0,
        room: null,
        rooms: [],
        canaries: [],
    }));
    const spec = (op: string, s3: boolean): OpSpec => ({ domain: 'chat', op, from: Date.now(), s3 });
    const roomOf = (): Room => {
        if (state.room === null) throw new Error('the chat room was never seeded');
        return state.room;
    };
    const memberRoom = (has: (room: MemberRoom) => boolean): MemberRoom => {
        const room = state.rooms.find(has);
        if (!room) throw new Error('the rooms with a member were never seeded');
        return room;
    };
    const chatOf = (user: Client, room: Room) =>
        user.api.chat({ ownerId: room.ownerId })({ mountId: room.mountId })({ chatId: room.chatId });
    const acl = (user: Client, room: Room) =>
        user.api.drive({ ownerId: room.ownerId })({ mountId: room.mountId }).path({ pathId: room.chatId }).acl;
    const accessOf = (room: MemberRoom, op: OpSpec) =>
        expectedAccess(room.access, { from: op.from, to: Date.now() }, run.windows);

    async function post(user: User): Promise<void> {
        const room = roomOf();
        const marker = `cm${user.i}x${++state.counter}`;
        room.posts[marker] = { by: user.i, acked: false };
        const op = spec('post', true);
        const answer = await chatOf(user, room).messages.post({ content: `${marker} from u${user.i}` });
        settlePost(room, marker, await judge(run, user, op, answer));
    }

    async function read(user: User): Promise<void> {
        const answer = await chatOf(user, roomOf()).messages.get({ query: { limit: 50 } });
        await judge(run, user, spec('read', true), answer);
    }

    async function memberPost(user: User): Promise<void> {
        const room = memberRoom((r) => r.member === user.i);
        const marker = `cm${user.i}x${++state.counter}`;
        room.posts[marker] = { by: user.i, acked: false };
        const op = spec('member post', false);
        const answer = await chatOf(user, room).messages.post({ content: `${marker} from u${user.i}` });
        settlePost(room, marker, await judge(run, user, op, answer, accessOf(room, op)));
    }

    async function memberRead(user: User): Promise<void> {
        const room = memberRoom((r) => r.member === user.i);
        const op = spec('member read', false);
        const answer = await chatOf(user, room).messages.get({ query: { limit: 50 } });
        await judge(run, user, op, answer, accessOf(room, op));
    }

    // A change without a clear answer is settled first by the room's ACL, whose entry makes the member. The search
    // goes before the next change, so the owner's last change, logged last, has ended well before it.
    async function toggleMember(user: User): Promise<void> {
        const room = memberRoom((r) => r.owner === user.i);
        const member = run.users[room.member];
        const at = { ownerId: room.ownerId, mountId: room.mountId, pathId: room.chatId };
        const memberIn = (acl: readonly DriveACL[] | null) => (levelIn(acl, member.id) === 'none' ? 'none' : 'member');
        const settled = () => settleGrant(run, user, spec('read members', false), at, room.access, memberIn);
        if (room.access.at(-1)?.level === 'unknown' && !(await settled())) return;
        await findByMember(user, room, member);
        const removing = room.access.at(-1)?.level === 'member';
        const op = spec(removing ? 'remove member' : 'invite member', false);
        const change = startChange(room.access, removing ? 'none' : 'member');
        const answer = removing
            ? await acl(user, room).put({ remove: [member.id] })
            : await chatOf(user, room).invite.post({ member: member.id });
        endChange(change, await judge(run, user, op, answer));
    }

    async function findByMember(user: User, room: MemberRoom, member: User): Promise<void> {
        const op = spec('by-members', false);
        const rooms = user.api.chat({ ownerId: user.id }).rooms;
        const answer = await rooms['by-members'].get({ query: { members: member.id } });
        if ((await judge(run, user, op, answer)) !== 'ok' || answer.data === null) return;
        const access = accessOf(room, op);
        const listed = answer.data.matches.some((match) => match.path.id === room.chatId);
        if (!membershipAgrees(access, listed)) {
            const detail = `room ${room.chatId} ${listed ? 'found' : 'not found'} by u${member.i}, who is ${access}`;
            record(run, user, op, { status: answer.status, cls: 'FAIL_OUTCOME', detail });
        }
    }

    // The canary's path pages back from the message after it, so its owner reads it however long the room grows.
    async function canary(user: User, room: Room, team: boolean): Promise<CanaryToken> {
        const token = canaryToken(user);
        const { messages } = chatOf(user, room);
        await must('the chat canary', messages.post({ content: `[canary] ${token}` }));
        const after = await must('the post after the chat canary', messages.post({ content: 'Hello.' }));
        const paths = [`/chat/${room.ownerId}/${room.mountId}/${room.chatId}/messages?limit=1&before=${after.id}`];
        return { token, owner: user.i, searchable: false, team, paths };
    }

    async function seed(): Promise<void> {
        const user = run.users[0];
        const team = await teamDrive(user);
        const rooms = user.api.chat({ ownerId: team.ownerId })({ mountId: team.mountId }).rooms;
        const created = await must('the chat room', rooms.post({ fileName: 'Soak room' }));
        const room: Room = { ownerId: team.ownerId, mountId: team.mountId, chatId: created.id, posts: {} };
        state.room = room;
        state.canaries.push(await canary(user, room, true));
        for (const owner of run.users) {
            const member = run.users[(owner.i + 1) % run.users.length];
            const from = Date.now();
            const own = owner.api.chat({ ownerId: owner.id })({ mountId: DEFAULT_MOUNT_ID }).rooms;
            const made = await must(
                `u${owner.i}'s room with u${member.i}`,
                own.post({ fileName: 'Soak members', members: [member.id] }),
            );
            state.rooms.push({
                ownerId: owner.id,
                mountId: DEFAULT_MOUNT_ID,
                chatId: made.id,
                posts: {},
                owner: owner.i,
                member: member.i,
                access: [{ from, to: Date.now(), level: 'member' }],
            });
        }
        save();
        say(`chat seeded: room ${room.chatId} and ${state.rooms.length} rooms with a member`);
    }

    // Every message of a room, newest page first, each page in reading order.
    async function listAll(user: User, room: Room): Promise<string[] | Problem> {
        const listed: string[] = [];
        let before: string | undefined;
        for (;;) {
            const page = await chatOf(user, room).messages.get({ query: { limit: PAGE, before } });
            if (page.data === null) {
                return { what: 'chat read', detail: `room ${room.chatId} page → ${page.status} ${await said(page)}` };
            }
            listed.push(...page.data.map((message) => message.content));
            if (page.data.length < PAGE) return listed;
            before = page.data[0].id;
        }
    }

    async function final(): Promise<Problem[]> {
        const checks = [
            { user: run.users[0], room: roomOf() },
            ...state.rooms.map((room) => ({ user: run.users[room.owner], room })),
        ];
        const problems: Problem[] = [];
        for (const { user, room } of checks) {
            const listed = await listAll(user, room);
            problems.push(...(Array.isArray(listed) ? compareChat(room, listed) : [listed]));
        }
        return problems;
    }

    async function revokeAll(): Promise<void> {
        for (const room of state.rooms) {
            const owner = run.users[room.owner];
            const member = run.users[room.member];
            const change = startChange(room.access, 'none');
            await must(`u${owner.i} removes u${member.i}`, acl(owner, room).put({ remove: [member.id] }));
            endChange(change, 'ok');
            state.canaries.push(await canary(owner, room, false));
        }
        save();
    }

    return {
        name: 'chat',
        weight: 10,
        seed,
        ops: [
            { name: 'post', weight: 55, run: post },
            { name: 'read', weight: 10, run: read },
            { name: 'member', weight: 10, run: toggleMember },
            { name: 'member post', weight: 20, run: memberPost },
            { name: 'member read', weight: 5, run: memberRead },
        ],
        canaryTokens: () => state.canaries,
        final,
        revokeAll,
        save,
    };
}
