// The calls going on now, and who may be in them. A call page asks again and again whether it may be in a Meeting's
// call, and every answer checks again: the Meeting's own rule, the guests of its calendar event, whether they were in
// it already, or a knock that waits. It lives in memory only, since LiveKit holds who is in a room: a tick asks LiveKit
// while a call goes on, and after a restart the list is read back from LiveKit's rooms. The calls routes call it.

import { CALL_ASK_INTERVAL_MS, CALL_MAX_PEOPLE, KNOCK_ASK_INTERVAL_MS } from '@workspace/lib/constants/call';
import type { CalendarPerson } from '@workspace/lib/types/calendar';
import type {
    CallAnswer,
    CallKnock,
    CallPerson,
    CallQuestion,
    KnockAnswer,
    MeetingAccess,
    MeetingRef,
    ShownDocument,
} from '@workspace/lib/types/call';
import { meetingKey } from '@workspace/lib/types/call';
import type { DrivePathRef } from '@workspace/lib/types/drive';
import { stripEigenExtension } from '@workspace/lib/types/drive';
import { parseOwnerId } from '@workspace/lib/types/owner';
import { createAsyncSingleton } from '../../utils/singleton';
import { getAuthSecret, isMemberDomainAddress } from '../config/server-config';
import { arePublicLinksEnabled } from '../config/server-settings';
import { ApiError, WindowLimiter } from '../core';
import type { CallAccess } from '../drive/acl';
import { askHome } from '../home/home-relay';
import type { User } from '../user';
import { getMemberships, isGuest } from '../user';
import { referenceOfUser } from '../user/references';
import type { AskedMeeting } from './home-calls';
import type { LivekitParticipant, LivekitRoom } from './livekit';
import * as livekit from './livekit';

const TICK_MS = 5000;
// A window that stopped asking is taken out of its call, or loses its place at the door. It asks nothing while it
// connects, which can take half a minute.
const SILENT_AFTER_MS = 3 * CALL_ASK_INTERVAL_MS;
const KNOCK_KEPT_MS = 6 * KNOCK_ASK_INTERVAL_MS;
// How long a call goes on after its last colleague left, in case their connection dropped.
const NO_COLLEAGUE_MS = 60_000;
const REFUSED_FOR_MS = 10 * 60_000;
// Visitors have places of their own, so they can't take those of people who are signed in.
const MAX_KNOCKS_PER_KIND = 20;
const MAX_VISITOR_KNOCKS_PER_IP = 10;
// So one visitor with many names can't fill an Open Meeting's call.
const MAX_VISITOR_SEATS_PER_IP = 10;
const newVisitorKnocks = new WindowLimiter(10 * 60_000, 30);

type Asker = Pick<CallQuestion, 'visitor'> & { user: User | null; ip: string };
type Question = Omit<CallQuestion, 'visitor'>;

// `seen` while LiveKit has them in the room. A seat read back from LiveKit has no address.
type Seat = { person: CallPerson; ip?: string; askedAt: number; seen: boolean };
type Knock = { person: CallKnock; ip: string; askedAt: number };
type Showing = Omit<ShownDocument, 'name'>;

type LiveCall = {
    room: string;
    meeting: MeetingRef;
    // Both as the Meeting has them. A visitor's question reads them here instead of opening the Home.
    title: string;
    access: MeetingAccess;
    seats: Map<string, Seat>;
    knocks: Map<string, Knock>;
    refusedUntil: Map<string, number>;
    // Whoever was let in or was in the room, so a stricter type puts nobody out and a reload needs no knock.
    admitted: Set<string>;
    removed: Set<string>;
    // After any removal, since whoever was removed could come back to an Open Meeting under another name.
    outsidersKnock: boolean;
    colleagueSeenAt: number;
    showing: Showing | null;
};

// What the Meeting's own rule says of one person.
type Entry = { walksIn: boolean; ownsMeeting: boolean; title: string; access: MeetingAccess };

const calls = new Map<string, LiveCall>();
const starting = new Map<string, Promise<LiveCall>>();
// Before the first answer, so the calls an API restart left running go on.
const recoverCalls = createAsyncSingleton(readBack);
let ticking = false;

// The answers to one question about each of the Meetings, in their order, and null for one that failed, such as while its
// Home is being restored. Only when all fail does the first error throw. It is no refusal: a call's page asks about one
// Meeting, stays and asks again.
export async function askForCalls(
    meetings: readonly MeetingRef[],
    asker: Asker,
    question: Question,
): Promise<(CallAnswer | null)[]> {
    const results = await Promise.allSettled(meetings.map((meeting) => askForCall(meeting, asker, question)));
    const failed = results.filter((result) => result.status === 'rejected');
    if (failed.length === results.length) throw failed[0]?.reason;
    return results.map((result) => (result.status === 'fulfilled' ? result.value : null));
}

async function askForCall(meeting: MeetingRef, asker: Asker, question: Question): Promise<CallAnswer> {
    await recoverCalls();
    const { user } = asker;
    if (!user && !arePublicLinksEnabled()) return { status: 'sign-in' };

    const key = meetingKey(meeting);
    const entry = await entryOf(meeting, user, calls.get(key));
    // Only now, since the call may have started or ended while the Home answered.
    let call = calls.get(key);
    if (!entry) {
        // A Meeting that is gone takes its call along.
        if (call && user && !isGuest(user)) await endCall(call);
        return { status: question.room ? 'ended' : 'not-started' };
    }

    if (!call) {
        const starts = entry.walksIn && user && !isGuest(user);
        if (!starts) return { status: question.room ? 'ended' : 'not-started' };
        if (!question.join) return { status: 'ready', alreadyIn: false, call: { title: entry.title, people: [] } };
        call = await startCall(meeting, entry);
    }

    const person = personOf(call.room, asker);
    if (!person) return { status: 'ask-first' };
    const { identity } = person;
    if (!mayEnter(call, entry, identity)) {
        // Another window of theirs, such as one on a second device, puts nobody out.
        if (question.room === call.room) {
            await takeOut(call, identity);
            return { status: 'ended' };
        }
        return knock(call, { ...person, email: user?.email }, asker.ip, question.knock === true);
    }

    const seat = call.seats.get(identity);
    if (!seat && isFull(call, asker)) return { status: 'full' };
    if (!question.join) {
        const people = [...call.seats.values()].filter((seat) => seat.seen && seat.person.identity !== identity);
        return {
            status: 'ready',
            alreadyIn: seat?.seen ?? false,
            // Nobody in the call sees who looks, so only a colleague learns what it is and who is there.
            call: isColleague(person) ? { title: entry.title, people: people.map((seat) => seat.person) } : undefined,
        };
    }
    const now = Date.now();
    call.knocks.delete(identity);
    call.seats.set(identity, { person, ip: asker.ip, askedAt: now, seen: seat?.seen ?? false });
    if (isColleague(person)) call.colleagueSeenAt = now;
    keepTicking();
    return {
        status: 'come-in',
        room: call.room,
        identity,
        token: livekit.joinToken(call.room, person),
        title: entry.title,
        access: entry.access,
        ownsMeeting: entry.ownsMeeting,
        knocks: isColleague(person) ? waiting(call).map((knock) => knock.person) : [],
        showing: await shownTo(call, user),
    };
}

// The first answer counts, and a later one changes nothing.
export async function answerKnock(
    meeting: MeetingRef,
    user: User,
    identity: string,
    answer: KnockAnswer,
): Promise<void> {
    const { call } = await seatedIn(meeting, user);
    if (!call.knocks.delete(identity)) return;
    if (answer === 'refuse') {
        call.refusedUntil.set(identity, Date.now() + REFUSED_FOR_MS);
    } else {
        call.admitted.add(identity);
        call.removed.delete(identity);
    }
    askColleaguesNow(call);
}

export async function removeFromCall(meeting: MeetingRef, user: User, identity: string): Promise<void> {
    const { call } = await seatedIn(meeting, user);
    const target = call.seats.get(identity)?.person;
    if (!target) return;
    if (isColleague(target) && !(await ownsMeeting(meeting, user)))
        throw new ApiError(403, "Only the meeting's owner can remove a colleague");
    call.removed.add(identity);
    call.outsidersKnock = true;
    await takeOut(call, identity);
}

// Everyone in the call hears of it through the room's metadata, and then asks for the document's name.
export async function showInCall(meeting: MeetingRef, user: User, path: DrivePathRef | null): Promise<void> {
    const { call, seat } = await seatedIn(meeting, user);
    if (path) {
        const access = await pathAccess(path, user);
        if (!access?.canRead) throw new ApiError(403, "You can't open this document");
        call.showing = { ...path, type: access.type, by: seat.person.name };
    } else {
        call.showing = null;
    }
    await livekit.setRoomMetadata(call.room, roomMetadata(call));
}

// --- Who may come in ---

// Null when the Meeting is gone. A visitor's question reads only the live call, and a guest account's opens the Home
// only while there is one, so to both a link that never existed answers as one whose call hasn't started.
async function entryOf(meeting: MeetingRef, user: User | null, call: LiveCall | undefined): Promise<Entry | null> {
    const colleague = user !== null && !isGuest(user);
    const asked = user && (colleague || call) ? await meetingAt(meeting, guestOf(user)) : null;
    const found = user ? asked : call;
    if (!found) return null;
    const { access, title } = found;
    // The Meeting may have changed while its call was made or read back.
    if (call) Object.assign(call, { access, title });
    const owns = colleague && (await ownsMeeting(meeting, user));
    const open = access === 'open' && arePublicLinksEnabled() && !call?.outsidersKnock;
    return {
        walksIn: owns || open || !!asked?.invited || (access !== 'restricted' && colleague),
        ownsMeeting: owns,
        title,
        access,
    };
}

// A colleague lets people in, removes them and shows a document, and starts and holds the call.
function isColleague({ kind }: CallPerson): boolean {
    return kind === 'colleague';
}

function mayEnter(call: LiveCall, entry: Entry, identity: string): boolean {
    return !call.removed.has(identity) && (entry.walksIn || call.admitted.has(identity));
}

function isFull(call: LiveCall, { user, ip }: Asker): boolean {
    if (call.seats.size >= CALL_MAX_PEOPLE) return true;
    if (user) return false;
    const fromHere = [...call.seats.values()].filter((seat) => seat.person.kind === 'visitor' && seat.ip === ip);
    return fromHere.length >= MAX_VISITOR_SEATS_PER_IP;
}

function knock(call: LiveCall, person: CallKnock, ip: string, wants: boolean): CallAnswer {
    const { identity } = person;
    if ((call.refusedUntil.get(identity) ?? 0) > Date.now()) return { status: 'refused' };
    const known = waiting(call).find((entry) => entry.person.identity === identity);
    // Only the page that waits keeps the place at the door, not one that looks, such as Meet's start page.
    if (!wants) return { status: known ? 'waiting' : 'ask-first' };
    if (!known) {
        if (![...call.seats.values()].some((seat) => isColleague(seat.person)))
            return { status: 'cant-knock', reason: 'nobody-lets-in' };
        const isVisitor = person.kind === 'visitor';
        const alike = waiting(call).filter((entry) => (entry.person.kind === 'visitor') === isVisitor);
        const fromHere = alike.filter((entry) => entry.ip === ip);
        const tooMany =
            alike.length >= MAX_KNOCKS_PER_KIND ||
            (isVisitor && (fromHere.length >= MAX_VISITOR_KNOCKS_PER_IP || !newVisitorKnocks.take(ip)));
        if (tooMany) return { status: 'cant-knock', reason: 'too-many' };
    }
    call.knocks.set(identity, { person, ip, askedAt: Date.now() });
    if (!known) askColleaguesNow(call);
    return { status: 'waiting' };
}

function waiting(call: LiveCall): Knock[] {
    for (const [identity, { askedAt }] of call.knocks) {
        if (Date.now() - askedAt > KNOCK_KEPT_MS) call.knocks.delete(identity);
    }
    return [...call.knocks.values()];
}

async function pathAccess({ ownerId, mountId, pathId }: DrivePathRef, user: User): Promise<CallAccess | null> {
    return unlessGone(askHome(ownerId, 'drive:call-access', { user, mountId, pathId }));
}

// `who` is the person asking, as a guest line of the Meeting's event would name them.
async function meetingAt({ ownerId, meetingId }: MeetingRef, who: CalendarPerson | null): Promise<AskedMeeting | null> {
    return unlessGone(askHome(ownerId, 'call:meeting', { meetingId, who }));
}

// A colleague is a guest by the stamp alone, since their address may have been someone else's. A guest account proved
// its address, and one on a domain of the server's own is never an outside person's.
function guestOf(user: User): CalendarPerson | null {
    if (!isGuest(user)) return { ref: referenceOfUser(user) };
    return isMemberDomainAddress(user.email) ? null : { email: user.email };
}

// An owner, a drive or a path that is gone or never was. Any other failure says nothing about the person.
async function unlessGone<T>(answer: Promise<T>): Promise<T | null> {
    return answer.catch((err) => {
        if (err instanceof ApiError && (err.status === 404 || err.status === 400)) return null;
        throw err;
    });
}

async function ownsMeeting({ ownerId }: MeetingRef, user: User): Promise<boolean> {
    if (ownerId === user.id) return true;
    const owner = parseOwnerId(ownerId);
    return owner.type === 'team' && (await getMemberships(user.id)).teamIds.includes(owner.id);
}

async function shownTo(call: LiveCall, user: User | null): Promise<ShownDocument | null> {
    if (!call.showing) return null;
    const access = user && (await pathAccess(call.showing, user));
    return { ...call.showing, name: access?.canRead ? stripEigenExtension(access.name) : undefined };
}

// --- Identities ---

function personOf(room: string, { user, visitor }: Asker): CallPerson | null {
    if (user) {
        const guest = isGuest(user);
        return {
            identity: identityOf(room, `user:${user.id}`),
            name: user.name,
            kind: guest ? 'guest' : 'colleague',
            ref: guest ? undefined : referenceOfUser(user),
        };
    }
    if (!visitor) return null;
    return { identity: identityOf(room, `visitor:${visitor.key}`), name: visitor.name, kind: 'visitor' };
}

// The same after a restart and in a second window, which then takes the first one's place. Everybody in the room sees
// it, so it gives away neither an account nor a visitor's key.
function identityOf(room: string, who: string): string {
    return new Bun.CryptoHasher('sha256', getAuthSecret()).update(`eigen-call:identity:${room}:${who}`).digest('hex');
}

async function seatedIn(meeting: MeetingRef, user: User): Promise<{ call: LiveCall; seat: Seat }> {
    await recoverCalls();
    const call = calls.get(meetingKey(meeting));
    const seat = call?.seats.get(identityOf(call.room, `user:${user.id}`));
    if (!call || !seat) throw new ApiError(403, 'You are not in this call');
    return { call, seat };
}

// --- The life of a call ---

// One at a time per Meeting, so two people who click at once end up in the same room.
function startCall(meeting: MeetingRef, { title, access }: Entry): Promise<LiveCall> {
    const key = meetingKey(meeting);
    const running = starting.get(key);
    if (running) return running;
    const start = async () => {
        const call = newCall(crypto.randomUUID(), meeting, title, access);
        await livekit.createRoom(call.room, roomMetadata(call));
        calls.set(key, call);
        return call;
    };
    const started = start().finally(() => starting.delete(key));
    starting.set(key, started);
    return started;
}

function newCall(room: string, meeting: MeetingRef, title: string, access: MeetingAccess): LiveCall {
    return {
        room,
        meeting,
        title,
        access,
        seats: new Map(),
        knocks: new Map(),
        refusedUntil: new Map(),
        admitted: new Set(),
        removed: new Set(),
        outsidersKnock: false,
        colleagueSeenAt: Date.now(),
        showing: null,
    };
}

// Everyone in the room can read it, so it never holds a title.
function roomMetadata({ meeting, showing }: LiveCall): string {
    return JSON.stringify({ meeting, showing });
}

async function endCall(call: LiveCall): Promise<void> {
    // Forgotten only once the room is gone, so a call whose room LiveKit failed to delete is still watched.
    await livekit.deleteRoom(call.room);
    const key = meetingKey(call.meeting);
    if (calls.get(key) === call) calls.delete(key);
}

async function takeOut(call: LiveCall, identity: string): Promise<void> {
    call.seats.delete(identity);
    await livekit.removeParticipant(call.room, identity);
}

async function readBack(): Promise<void> {
    const rooms = await livekit.listRooms();
    // Each on its own, so one that can't be read, such as one an older version made, keeps nobody out of the others.
    await Promise.all(
        rooms.map((room) =>
            readRoom(room).catch((err) => console.error(`[call] Reading room ${room.name} back failed:`, err)),
        ),
    );
    keepTicking();
}

async function readRoom({ name, metadata }: LivekitRoom): Promise<void> {
    const { meeting, showing }: { meeting: MeetingRef; showing: Showing | null } = JSON.parse(metadata);
    // A Home that is being restored can't answer yet. The strictest type holds until a colleague's next question.
    const found = await meetingAt(meeting, null).catch(() => null);
    const call = newCall(name, meeting, found?.title ?? '', found?.access ?? 'restricted');
    call.showing = showing;
    for (const participant of await livekit.listParticipants(name)) addSeat(call, participant);
    calls.set(meetingKey(meeting), call);
}

function addSeat(call: LiveCall, { identity, name, metadata }: LivekitParticipant): void {
    const { kind, ref }: Pick<CallPerson, 'kind' | 'ref'> = JSON.parse(metadata);
    call.seats.set(identity, { person: { identity, name, kind, ref }, askedAt: Date.now(), seen: true });
    call.admitted.add(identity);
}

function keepTicking(): void {
    if (ticking || calls.size === 0) return;
    ticking = true;
    setTimeout(async () => {
        await tick().catch((err) => console.error('[call] Looking at the live calls failed:', err));
        ticking = false;
        keepTicking();
    }, TICK_MS).unref();
}

async function tick(): Promise<void> {
    const watched = [...calls.values()];
    const rooms = new Set((await livekit.listRooms()).map((room) => room.name));
    // Each on its own, so one room that fails doesn't leave the others unwatched.
    await Promise.all(
        watched.map(async (call) => {
            const key = meetingKey(call.meeting);
            if (calls.get(key) !== call) return;
            if (!rooms.has(call.room)) calls.delete(key);
            else await lookAt(call).catch((err) => console.error(`[call] Looking at ${call.room} failed:`, err));
        }),
    );
}

async function lookAt(call: LiveCall): Promise<void> {
    const present = new Set((await livekit.listParticipants(call.room)).map(({ identity }) => identity));
    const now = Date.now();
    for (const identity of present) {
        if (call.seats.has(identity)) call.admitted.add(identity);
        // Such as someone removed whom LiveKit kept, or someone who used their token late.
        else await takeOut(call, identity);
    }
    for (const [identity, seat] of call.seats) {
        seat.seen = present.has(identity);
        if (seat.seen && isColleague(seat.person)) call.colleagueSeenAt = now;
        if (now - seat.askedAt > SILENT_AFTER_MS) await takeOut(call, identity);
    }
    if (now - call.colleagueSeenAt > NO_COLLEAGUE_MS) await endCall(call);
}

// --- Telling people ---

// Only the API can send a message without a sender, so a page trusts it and asks at once. A lost one costs nothing:
// the next question brings the list too.
function askColleaguesNow(call: LiveCall): void {
    const people = [...call.seats.values()].map((seat) => seat.person);
    const colleagues = people.filter(isColleague).map((person) => person.identity);
    if (colleagues.length === 0) return;
    livekit.sendData(call.room, colleagues, 'ask-now').catch(() => {});
}
