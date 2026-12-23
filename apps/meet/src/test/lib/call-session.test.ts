// A call page asks the API on a clock and acts on each answer. The API and the media server are stand-ins: each
// question waits until the test answers it, and a room remembers whether it was closed.

import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { CallAnswer } from '@workspace/lib/types/call';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const questions: { answer: (answer: CallAnswer) => void; fail: () => void }[] = [];
const realCall = { ...(await import('@workspace/lib/call')) };
mock.module('@workspace/lib/call', () => ({
    ...realCall,
    askForCall: () =>
        new Promise<CallAnswer>((resolve, reject) => {
            questions.push({ answer: resolve, fail: () => reject(new Error('Offline')) });
        }),
}));

const rooms: FakeRoom[] = [];
class FakeRoom {
    public state = 'disconnected';
    public readonly canPlaybackAudio = true;
    public readonly remoteParticipants = new Map();
    public readonly localParticipant = {
        identity: 'me',
        name: 'Anna',
        metadata: '{"kind":"colleague"}',
        isMicrophoneEnabled: false,
        setMicrophoneEnabled: async () => {},
        getTrackPublication: () => undefined,
    };
    private readonly handlers = new Map<string, (...args: unknown[]) => void>();
    public constructor() {
        rooms.push(this);
    }
    public on(event: string, handler: (...args: unknown[]) => void): void {
        this.handlers.set(event, handler);
    }
    public emit(event: string, ...args: unknown[]): void {
        this.handlers.get(event)?.(...args);
    }
    public async connect(): Promise<void> {
        this.state = 'connected';
    }
    public async disconnect(): Promise<void> {
        this.state = 'disconnected';
    }
}
const realLivekit = { ...(await import('livekit-client')) };
mock.module('livekit-client', () => ({ ...realLivekit, Room: FakeRoom }));

// One lock for the whole browser, as the real one is.
let holder: Promise<unknown> | undefined;
Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
        request: async (_name: string, options: { ifAvailable?: boolean }, hold: (lock: object | null) => unknown) => {
            if (holder && options.ifAvailable) return hold(null);
            const held = Promise.resolve(hold({}));
            holder = held;
            await held;
            if (holder === held) holder = undefined;
        },
    },
});

afterAll(() => {
    mock.module('@workspace/lib/call', () => realCall);
    mock.module('livekit-client', () => realLivekit);
});

const { CallSession } = await import('../../lib/call-session');
const { RoomEvent } = realLivekit;

const MEETING = { ownerId: 'anna', meetingId: 'weekly' };
const COME_IN: CallAnswer = {
    status: 'come-in',
    room: 'room-1',
    identity: 'me',
    token: 'token',
    title: 'Weekly',
    pass: 'pass',
    letsIn: true,
    ownsMeeting: true,
    knocks: [],
    showing: null,
};

beforeEach(() => {
    questions.length = 0;
    rooms.length = 0;
    localStorage.clear();
    sessionStorage.clear();
});

async function nthQuestion(count: number) {
    await waitUntil(() => questions.length >= count, `question ${count}`);
    const question = questions[count - 1];
    if (!question) throw new Error(`No question ${count}`);
    return question;
}

async function inCall() {
    const session = new CallSession(MEETING, true);
    const stop = session.start();
    (await nthQuestion(1)).answer(COME_IN);
    await waitUntil(() => session.getSnapshot().phase === 'in-call', 'the call');
    const [room] = rooms;
    if (!room) throw new Error('No room');
    return { session, stop, room };
}

test('leaving while a question is on its way asks no other, which would take a place in the call again', async () => {
    const { session, stop, room } = await inCall();
    void session.ask();
    // Somebody knocks meanwhile, so one more question is due after this one.
    room.emit(RoomEvent.DataReceived, new Uint8Array(), undefined);
    const last = await nthQuestion(2);
    await session.leave();
    last.answer(COME_IN);
    await waitUntil(() => room.state === 'disconnected', 'the room to close');
    await new Promise((resolve) => setImmediate(resolve));

    expect(session.getSnapshot().phase).toBe('left');
    expect(questions).toHaveLength(2);
    expect(rooms).toHaveLength(1);
    stop();
});

test('a failed question keeps the call going', async () => {
    const { session, stop, room } = await inCall();
    const asked = session.ask();
    (await nthQuestion(2)).fail();
    await asked;
    expect(session.getSnapshot().phase).toBe('in-call');
    expect(room.state).toBe('connected');
    stop();
});

test('someone who may no longer be in the call is told that it is over, and is not asked to knock', async () => {
    const { session, stop, room } = await inCall();
    void session.ask();
    room.emit(RoomEvent.Disconnected, realLivekit.DisconnectReason.PARTICIPANT_REMOVED);
    (await nthQuestion(2)).answer({ status: 'ended' });
    await waitUntil(() => session.getSnapshot().phase === 'ended', 'the end');
    expect(questions).toHaveLength(2);
    stop();
});

test('a second call asks before it takes the place of the first', async () => {
    const { stop } = await inCall();
    const other = new CallSession({ ownerId: 'anna', meetingId: 'other' }, true);
    const stopOther = other.start();
    await waitUntil(() => other.getSnapshot().phase === 'busy', 'the question');
    expect(questions).toHaveLength(1);
    stopOther();
    stop();
});
