// The calls going on now, and who may be in them. A call window asks again and again whether it may be in the call at a
// place, a document, a chat or a Meeting, and every answer checks again: the place's own rule, a pass from someone who
// let the person in, or a knock that waits. It lives in memory only, since LiveKit holds who is in a room: a tick asks
// LiveKit while a call goes on, and after a restart the list is read back from LiveKit's rooms. The calls routes call it.

import { timingSafeEqual } from 'node:crypto';
import { CALL_MAX_PEOPLE } from '@workspace/lib/constants/call';
import type {
    CallAnswer,
    CallKnock,
    CallPerson,
    CallPlace,
    KnockAnswer,
    Meeting,
    OngoingCall,
    ShownDocument,
} from '@workspace/lib/types/call';
import { callPlaceKey } from '@workspace/lib/types/call';
import type { DrivePathType } from '@workspace/lib/types/drive';
import { stripEigenExtension } from '@workspace/lib/types/drive';
import { readerRefs } from '@workspace/lib/types/drive-access';
import type { Reference } from '@workspace/lib/types/owner';
import { parseOwnerId, parseReference } from '@workspace/lib/types/owner';
import { getAuthSecret } from '../config/server-config';
import { arePublicLinksEnabled } from '../config/server-settings';
import { ApiError, WindowLimiter } from '../core';
import type { CallAccess } from '../drive/acl';
import { loadedReaders } from '../drive/sse-events';
import { askHome, broadcastToHomes } from '../home/home-relay';
import type { User } from '../user';
import { getMemberships, isGuest } from '../user';
import { referenceOfUser } from '../user/references';
import type { LivekitParticipant } from './livekit';
import * as livekit from './livekit';
import { buildCallChangedEvent } from './sse-events';

const TICK_MS = 5000;
// A window in a call asks every 15 seconds; one that stopped asking is taken out.
const SILENT_AFTER_MS = 45_000;
// How long a person who got a token may take to connect before their face goes.
const CONNECT_WITHIN_MS = 20_000;
// How long a call goes on after its last colleague left, in case their connection dropped.
const NO_COLLEAGUE_MS = 60_000;
const KNOCK_KEPT_MS = 30_000;
const REFUSED_FOR_MS = 10 * 60_000;
// Visitors have places of their own, so they can't take those of people who are signed in.
const MAX_KNOCKS_PER_KIND = 20;
const MAX_VISITOR_KNOCKS_PER_IP = 10;
const newVisitorKnocks = new WindowLimiter(10 * 60_000, 30);

// Who asks: someone signed in, or a visitor with the random key their browser keeps and the name they typed.
export type Asker = { user: User | null; visitor?: { key: string; name: string }; ip: string };

// What the window sends along: a knock it wants to make, its pass, and the room it is in now.
export type AskInput = { knock?: boolean; pass?: string; room?: string };

type Seat = { person: CallPerson; letsIn: boolean; askedAt: number; seen: boolean };
type Knock = { person: CallKnock; user: User | null; ip: string; askedAt: number };
type Showing = Omit<ShownDocument, 'name'>;

type LiveCall = {
    room: string;
    place: CallPlace;
    title: string;
    // Only a Meeting's call has one, which a visitor's question reads instead of the Home.
    access?: Meeting['access'];
    seats: Map<string, Seat>;
    knocks: Map<string, Knock>;
    refusedUntil: Map<string, number>;
    admitted: Set<string>;
    removed: Set<string>;
    // After a visitor was removed from an Open Meeting, who could come back under another name.
    visitorsKnock: boolean;
    colleagueSeenAt: number;
    showing: Showing | null;
};

// What the place's own rule says of one person.
type Entry = {
    walksIn: boolean;
    letsIn: boolean;
    ownsPlace: boolean;
    title: string;
    type?: DrivePathType;
    access?: Meeting['access'];
};

const calls = new Map<string, LiveCall>();
const starting = new Map<string, Promise<LiveCall>>();
let recovered: Promise<void> | null = null;
let ticking = false;

// The answer to the one question a call window asks. An error, such as a 503 while a Home is being restored, is no
// refusal: the window stays and asks again.
export async function askForCall(place: CallPlace, asker: Asker, input: AskInput): Promise<CallAnswer> {
    await recoverCalls();
    const { user } = asker;
    if (!user && (!place.meetingId || !arePublicLinksEnabled())) return { status: 'sign-in' };

    let call = calls.get(callPlaceKey(place));
    const entry = await entryOf(place, user, call);
    if (!entry) {
        // A Meeting or a document that is gone takes its call along.
        if (call && user && !isGuest(user)) await endCall(call);
        return { status: input.room ? 'ended' : 'not-started' };
    }

    if (!call) {
        const starts = entry.walksIn && user && !isGuest(user);
        if (!starts) return { status: input.room ? 'ended' : 'not-started' };
        call = await startCall(place, entry);
    }

    const person = personOf(call.room, asker);
    if (!person) return { status: 'ask-first' };
    const { identity } = person;
    if (!mayEnter(call, entry, person, input)) {
        if (input.room === call.room || call.seats.has(identity)) {
            await takeOut(call, identity);
            return { status: 'ended' };
        }
        return knock(call, person, asker, input.knock === true);
    }

    const seat = call.seats.get(identity);
    if (!seat && call.seats.size >= CALL_MAX_PEOPLE) return { status: 'full' };
    call.knocks.delete(identity);
    call.seats.set(identity, { person, letsIn: entry.letsIn, askedAt: Date.now(), seen: seat?.seen ?? false });
    if (person.kind === 'colleague') call.colleagueSeenAt = Date.now();
    if (!seat) announce(call);
    keepTicking();
    return {
        status: 'come-in',
        room: call.room,
        identity,
        token: livekit.joinToken(call.room, person),
        title: entry.title,
        type: entry.type,
        pass: place.meetingId ? passFor(call.room, identity) : undefined,
        letsIn: entry.letsIn,
        ownsPlace: entry.ownsPlace,
        knocks: entry.letsIn ? waiting(call).map((entry) => entry.person) : [],
        showing: await shownTo(call, user),
    };
}

// The first answer counts, and a later one changes nothing. Into a document's call somebody is let in by sharing the
// document, which `share` does as the person who answers, with their own rights.
export async function answerKnock(
    place: CallPlace,
    user: User,
    identity: string,
    answer: KnockAnswer,
    share: (ref: Reference, write: boolean) => Promise<void>,
): Promise<void> {
    const { call, seat } = await seatedIn(place, user);
    if (!seat.letsIn) throw new ApiError(403, 'You may not let people in here');
    const shares = answer === 'view' || answer === 'edit';
    if (answer !== 'refuse' && shares !== !place.meetingId) throw new ApiError(400, 'No such answer for this call');
    const found = call.knocks.get(identity);
    if (!found) return;
    call.knocks.delete(identity);
    if (answer === 'refuse') {
        call.refusedUntil.set(identity, Date.now() + REFUSED_FOR_MS);
    } else if (shares) {
        if (!found.user) throw new ApiError(400, 'Only someone who is signed in can be given access');
        try {
            await share(referenceOfUser(found.user), answer === 'edit');
        } catch (err) {
            call.knocks.set(identity, found);
            throw err;
        }
    } else {
        call.admitted.add(identity);
        call.removed.delete(identity);
    }
    askLettersInNow(call);
}

// Out of a Meeting's call. In a document's call somebody loses access in the Share dialog instead.
export async function removeFromCall(place: CallPlace, user: User, identity: string): Promise<void> {
    const { call } = await seatedIn(place, user);
    if (!place.meetingId) throw new ApiError(400, 'Take away their access in the Share dialog');
    if (isGuest(user)) throw new ApiError(403, 'You may not remove people here');
    const target = call.seats.get(identity)?.person;
    if (!target) return;
    const owns = await ownsPlace(place, user);
    if (target.kind === 'colleague' && !owns)
        throw new ApiError(403, "Only the meeting's owner can remove a colleague");
    call.removed.add(identity);
    call.admitted.delete(identity);
    if (target.kind === 'visitor' && call.access === 'open') call.visitorsKnock = true;
    await takeOut(call, identity);
}

// Everyone in the call hears of it through the room's metadata, which holds ids only, and then asks for the name.
export async function showInCall(
    place: CallPlace,
    user: User,
    path: Omit<Showing, 'by' | 'type'> | null,
): Promise<void> {
    const { call, seat } = await seatedIn(place, user);
    if (path) {
        const access = await pathAccess(path, user);
        if (!access?.canRead) throw new ApiError(403, "You can't open this document");
        const { ownerId, mountId, pathId } = path;
        call.showing = { ownerId, mountId, pathId, type: access.type, by: seat.person.name };
    } else {
        call.showing = null;
    }
    await livekit.setRoomMetadata(call.room, roomMetadata(call));
}

// The calls a person may walk into and somebody is in. A link gives no look at who is talking.
export async function ongoingCallsFor(user: User): Promise<OngoingCall[]> {
    await recoverCalls();
    const visible = await Promise.all(
        [...calls.values()]
            .filter((call) => call.seats.size > 0)
            .map(async (call) => {
                const { place } = call;
                const sees =
                    place.meetingId === undefined
                        ? (await pathAccess(place, user).catch(() => null))?.byName
                        : await ownsPlace(place, user);
                return sees ? [{ place, title: call.title, people: peopleIn(call) }] : [];
            }),
    );
    return visible.flat();
}

// A new type decides only about who comes next, so everybody in the call stays.
export function meetingChanged({ ownerId, id, title, access }: Meeting): void {
    const call = calls.get(callPlaceKey({ ownerId, meetingId: id }));
    if (!call) return;
    if (call.access !== access) call.visitorsKnock = false;
    call.title = title;
    call.access = access;
    askLettersInNow(call);
}

export async function meetingDeleted(ownerId: string, meetingId: string): Promise<void> {
    await recoverCalls();
    const call = calls.get(callPlaceKey({ ownerId, meetingId }));
    if (call) await endCall(call);
}

// --- Who may come in ---

// Null when the place is gone. A visitor's or a guest's question about a Meeting reads only the live call, so a link
// that never existed answers as one whose call hasn't started, and opens no Home.
async function entryOf(place: CallPlace, user: User | null, call: LiveCall | undefined): Promise<Entry | null> {
    if (place.meetingId === undefined) {
        const access = user && (await pathAccess(place, user));
        if (!access) return null;
        const title = access.byName ? stripEigenExtension(access.name) : '';
        return { walksIn: access.byName, letsIn: access.canShare, ownsPlace: false, title, type: access.type };
    }
    const colleague = user !== null && !isGuest(user);
    const meeting = colleague ? await meetingAt(place.ownerId, place.meetingId) : call;
    if (!meeting) return null;
    const { access, title } = meeting;
    const owns = colleague && (await ownsPlace(place, user));
    const open = access === 'open' && arePublicLinksEnabled() && !(call?.visitorsKnock && !user);
    return {
        walksIn: owns || open || (access !== 'restricted' && colleague),
        letsIn: colleague,
        ownsPlace: owns,
        title,
        access,
    };
}

// Being let into a Meeting, or having walked in, is a pass for that one call. Removing somebody cancels theirs.
function mayEnter(call: LiveCall, entry: Entry, { identity }: CallPerson, { pass }: AskInput): boolean {
    if (!call.place.meetingId) return entry.walksIn;
    if (call.removed.has(identity)) return false;
    return entry.walksIn || call.admitted.has(identity) || (pass !== undefined && isPass(call.room, identity, pass));
}

function knock(call: LiveCall, person: CallPerson, asker: Asker, wants: boolean): CallAnswer {
    const { identity } = person;
    if ((call.refusedUntil.get(identity) ?? 0) > Date.now()) return { status: 'refused' };
    const known = waiting(call).find((entry) => entry.person.identity === identity);
    if (!known) {
        if (!wants) return { status: 'ask-first' };
        const anyoneLetsIn = [...call.seats.values()].some((seat) => seat.letsIn);
        if (!anyoneLetsIn) return { status: 'cant-knock', reason: 'nobody-can-share' };
        const alike = waiting(call).filter((entry) => (entry.user === null) === (asker.user === null));
        const fromHere = alike.filter((entry) => entry.ip === asker.ip);
        const tooMany =
            alike.length >= MAX_KNOCKS_PER_KIND ||
            (!asker.user && (fromHere.length >= MAX_VISITOR_KNOCKS_PER_IP || !newVisitorKnocks.take(asker.ip)));
        if (tooMany) return { status: 'cant-knock', reason: 'too-many' };
    }
    const email = asker.user?.email;
    call.knocks.set(identity, { person: { ...person, email }, user: asker.user, ip: asker.ip, askedAt: Date.now() });
    if (!known) askLettersInNow(call);
    return { status: 'waiting' };
}

function waiting(call: LiveCall): Knock[] {
    for (const [identity, { askedAt }] of call.knocks) {
        if (Date.now() - askedAt > KNOCK_KEPT_MS) call.knocks.delete(identity);
    }
    return [...call.knocks.values()];
}

async function pathAccess(
    { ownerId, mountId, pathId }: { ownerId: string; mountId: string; pathId: string },
    user: User,
): Promise<CallAccess | null> {
    return unlessGone(askHome(ownerId, 'drive:call-access', { user, mountId, pathId }));
}

async function meetingAt(ownerId: string, meetingId: string): Promise<Meeting | null> {
    return unlessGone(askHome(ownerId, 'call:meeting', { meetingId }));
}

// An owner, a drive or a path that is gone or never was. Any other failure says nothing about the person.
async function unlessGone<T>(answer: Promise<T>): Promise<T | null> {
    return answer.catch((err) => {
        if (err instanceof ApiError && (err.status === 404 || err.status === 400)) return null;
        throw err;
    });
}

async function ownsPlace({ ownerId }: CallPlace, user: User): Promise<boolean> {
    if (ownerId === user.id) return true;
    const owner = parseOwnerId(ownerId);
    return owner.type === 'team' && (await getMemberships(user.id)).teamIds.includes(owner.id);
}

async function shownTo(call: LiveCall, user: User | null): Promise<ShownDocument | null> {
    if (!call.showing) return null;
    const access = user && (await pathAccess(call.showing, user));
    return { ...call.showing, name: access?.canRead ? stripEigenExtension(access.name) : undefined };
}

// --- Identities and passes ---

// The identity is the same after a restart and in a second window, which then takes the first one's place. Everybody in
// the room sees it, so it gives away neither an account nor a visitor's key.
function personOf(room: string, { user, visitor }: Asker): CallPerson | null {
    if (user) {
        const guest = isGuest(user);
        return {
            identity: keyedHash(`identity:${room}:user:${user.id}`),
            name: user.name,
            kind: guest ? 'guest' : 'colleague',
            ref: guest ? undefined : referenceOfUser(user),
        };
    }
    if (!visitor) return null;
    return { identity: keyedHash(`identity:${room}:visitor:${visitor.key}`), name: visitor.name, kind: 'visitor' };
}

function passFor(room: string, identity: string): string {
    return keyedHash(`pass:${room}:${identity}`);
}

function isPass(room: string, identity: string, pass: string): boolean {
    const [sent, right] = [Buffer.from(pass), Buffer.from(passFor(room, identity))];
    return sent.length === right.length && timingSafeEqual(sent, right);
}

function keyedHash(text: string): string {
    return new Bun.CryptoHasher('sha256', getAuthSecret()).update(`eigen-call:${text}`).digest('hex');
}

async function seatedIn(place: CallPlace, user: User): Promise<{ call: LiveCall; seat: Seat }> {
    await recoverCalls();
    const call = calls.get(callPlaceKey(place));
    const person = call && personOf(call.room, { user, ip: '' });
    const seat = person && call.seats.get(person.identity);
    if (!seat) throw new ApiError(403, 'You are not in this call');
    return { call, seat };
}

// --- The life of a call ---

// One at a time per place, so two people who click at once end up in the same room.
function startCall(place: CallPlace, { title, access }: Entry): Promise<LiveCall> {
    const key = callPlaceKey(place);
    const running = starting.get(key);
    if (running) return running;
    const start = async () => {
        const call = newCall(crypto.randomUUID(), place, title, access);
        await livekit.createRoom(call.room, roomMetadata(call));
        calls.set(key, call);
        return call;
    };
    const started = start().finally(() => starting.delete(key));
    starting.set(key, started);
    return started;
}

function newCall(room: string, place: CallPlace, title: string, access: Meeting['access'] | undefined): LiveCall {
    return {
        room,
        place,
        title,
        access,
        seats: new Map(),
        knocks: new Map(),
        refusedUntil: new Map(),
        admitted: new Set(),
        removed: new Set(),
        visitorsKnock: false,
        colleagueSeenAt: Date.now(),
        showing: null,
    };
}

// Everyone in the room can read it, so it holds ids and types only, never a title.
function roomMetadata({ place, showing }: LiveCall): string {
    return JSON.stringify({ place, showing });
}

async function endCall(call: LiveCall): Promise<void> {
    calls.delete(callPlaceKey(call.place));
    announce(call);
    await livekit.deleteRoom(call.room);
}

async function takeOut(call: LiveCall, identity: string): Promise<void> {
    if (call.seats.delete(identity)) announce(call);
    await livekit.removeParticipant(call.room, identity);
}

// Once per process, before the first answer, so the calls an API restart left running go on.
function recoverCalls(): Promise<void> {
    recovered ??= readBack().catch((err) => {
        recovered = null;
        throw err;
    });
    return recovered;
}

async function readBack(): Promise<void> {
    for (const room of await livekit.listRooms()) {
        const { place, showing }: { place: CallPlace; showing: Showing | null } = JSON.parse(room.metadata);
        const meeting = place.meetingId ? await meetingAt(place.ownerId, place.meetingId) : null;
        const call = newCall(room.name, place, meeting?.title ?? '', meeting?.access);
        call.showing = showing;
        for (const participant of await livekit.listParticipants(room.name)) addSeat(call, participant);
        calls.set(callPlaceKey(place), call);
    }
    keepTicking();
}

function addSeat(call: LiveCall, { identity, name, metadata }: LivekitParticipant): void {
    const { kind, ref }: Pick<CallPerson, 'kind' | 'ref'> = JSON.parse(metadata);
    // Their next question says whether they may let people in.
    call.seats.set(identity, { person: { identity, name, kind, ref }, letsIn: false, askedAt: Date.now(), seen: true });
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
    for (const call of watched) {
        if (calls.get(callPlaceKey(call.place)) !== call) continue;
        if (rooms.has(call.room)) {
            await lookAt(call);
        } else {
            calls.delete(callPlaceKey(call.place));
            announce(call);
        }
    }
}

async function lookAt(call: LiveCall): Promise<void> {
    const inRoom = await livekit.listParticipants(call.room);
    const present = new Set(inRoom.map((participant) => participant.identity));
    const now = Date.now();
    let changed = false;
    for (const participant of inRoom) {
        const seat = call.seats.get(participant.identity);
        if (seat) {
            seat.seen = true;
        } else if (!call.removed.has(participant.identity)) {
            addSeat(call, participant);
            changed = true;
        }
    }
    for (const [identity, seat] of call.seats) {
        const left = !present.has(identity) && (seat.seen || now - seat.askedAt > CONNECT_WITHIN_MS);
        if (left) {
            call.seats.delete(identity);
            changed = true;
        } else if (now - seat.askedAt > SILENT_AFTER_MS) {
            await takeOut(call, identity);
        }
    }
    if ([...call.seats.values()].some((seat) => seat.person.kind === 'colleague')) call.colleagueSeenAt = now;
    if (now - call.colleagueSeenAt > NO_COLLEAGUE_MS) return endCall(call);
    if (changed) announce(call);
}

function peopleIn(call: LiveCall): CallPerson[] {
    return [...call.seats.values()].map((seat) => seat.person);
}

// --- Telling people ---

// Only the API can send a message without a sender, so a window trusts it and asks at once. A lost one costs nothing:
// the next question brings the list too.
function askLettersInNow(call: LiveCall): void {
    const letters = [...call.seats.values()].filter((seat) => seat.letsIn).map((seat) => seat.person.identity);
    if (letters.length === 0) return;
    livekit.sendData(call.room, letters, 'ask-now').catch(() => {});
}

function announce(call: LiveCall): void {
    tellTabs(call.place).catch((err) => console.error('[call] Telling the open tabs failed:', err));
}

async function tellTabs(place: CallPlace): Promise<void> {
    const { ownerId } = place;
    const event = buildCallChangedEvent(ownerId);
    broadcastToHomes([ownerId], event);
    const team = parseOwnerId(ownerId).type === 'team' ? parseReference(ownerId)?.ref : undefined;
    const readers =
        place.meetingId === undefined
            ? await unlessGone(askHome(ownerId, 'drive:members', { mountId: place.mountId, pathId: place.pathId }))
            : [];
    const refs = [...readerRefs(readers ?? []), ...(team ? [team] : [])];
    broadcastToHomes(await loadedReaders(ownerId, refs), event);
}
