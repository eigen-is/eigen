// Stand-ins for what a call page talks to: the API, whose every question waits until the test answers it, the media
// server's room and tracks, which act as livekit-client's own do, the browser's microphone and camera, and the browser's
// one lock. Call `installHappyDom()` first, and this before the `await import(...)` of the code under test.

import { afterAll, beforeEach, mock } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { CallAnswer, CallPerson, MeetingRef } from '@workspace/lib/types/call';

type Asked = { join?: boolean; knock?: boolean };
type Question = { asked: Asked; answer: (answer: CallAnswer) => void; fail: () => void };

export const questions: Question[] = [];
// Answers each question at once, for a test that doesn't answer them one by one.
export const api: { answers?: (asked: Asked) => Promise<CallAnswer> } = {};
export const rooms: FakeRoom[] = [];
export const tracks: FakeTrack[] = [];
type Source = 'microphone' | 'camera';
// The devices the browser refuses.
export const blocked = new Set<Source>();
type Gate = { opens: Promise<void>; open: () => void };
export function gate(): Gate {
    let open = () => {};
    const opens = new Promise<void>((resolve) => {
        open = resolve;
    });
    return { opens, open };
}
// What the next devices and rooms meet: a permission question still on screen, a publish that takes its time, a server
// that can't be reached, and how many others are in the call.
type World = { permission?: Gate; publishing?: Gate; unreachable: boolean; others: number };
export const world: World = { unreachable: false, others: 0 };
let holder: { steal: () => void } | undefined;
export const isLocked = (): boolean => holder !== undefined;

export const MEETING: MeetingRef = { ownerId: 'anna', meetingId: 'weekly' };
export const COME_IN: Extract<CallAnswer, { status: 'come-in' }> = {
    status: 'come-in',
    room: 'room-1',
    identity: 'me',
    token: 'token',
    title: 'Weekly',
    pass: 'pass',
    access: 'trusted',
    ownsMeeting: true,
    knocks: [],
    showing: null,
};
export const person = (name: string): CallPerson => ({ identity: name, name, kind: 'colleague' });
export const ready = (names: string[] = [], alreadyIn = false): CallAnswer => ({
    status: 'ready',
    alreadyIn,
    call: { title: 'Weekly', people: names.map(person) },
});

type Handler = (...args: unknown[]) => void;

class Emitter {
    private readonly handlers = new Map<string, Handler[]>();
    public on(event: string, handler: Handler): void {
        this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
    }
    public emit(event: string, ...args: unknown[]): void {
        for (const handler of this.handlers.get(event) ?? []) handler(...args);
    }
}

export class FakeTrack extends Emitter {
    public stops = 0;
    public isStopped = false;
    public isMuted = false;
    // Whether the device records, which lights the camera's light.
    public live = true;
    public deviceId: string | undefined;
    public readonly source: Source;
    public readonly mediaStreamTrack = {
        id: crypto.randomUUID(),
        enabled: true,
        getSettings: () => ({ deviceId: this.deviceId }),
    };
    public constructor(source: Source, deviceId?: string) {
        super();
        this.source = source;
        this.deviceId = deviceId;
        tracks.push(this);
    }
    public stop(): void {
        this.stops += 1;
        this.isStopped = true;
        this.live = false;
    }
    public async mute(): Promise<void> {
        await Promise.resolve();
        if (this.isMuted) return;
        if (this.source === 'camera') this.live = false;
        this.isMuted = true;
        this.mediaStreamTrack.enabled = false;
        this.emit('muted', this);
    }
    public async unmute(): Promise<void> {
        await Promise.resolve();
        if (!this.isMuted) return;
        if (!this.live) await this.restart();
        this.isMuted = false;
        this.mediaStreamTrack.enabled = true;
        this.emit('unmuted', this);
    }
    public async setDeviceId({ exact }: { exact: string }): Promise<void> {
        this.deviceId = exact;
        // A muted one moves as it is unmuted.
        if (this.isMuted) this.live = false;
        else await this.restart();
    }
    public attach(): void {}
    public detach(): void {}
    private async restart(): Promise<void> {
        this.live = false;
        await askBrowser(this.source);
        this.live = !this.isStopped;
    }
}

async function askBrowser(source: Source): Promise<void> {
    await world.permission?.opens;
    if (blocked.has(source)) throw new DOMException('Permission denied', 'NotAllowedError');
}

// `muted` is what the others see. A track that is muted while it is still being published tells nobody.
type Publication = { track: FakeTrack; muted: boolean };

const fakeOther = (index: number) => ({
    identity: `other-${index}`,
    name: `Other ${index}`,
    metadata: '{"kind":"colleague"}',
    isSpeaking: false,
    isMicrophoneEnabled: true,
    getTrackPublication: () => undefined,
});

// Without a timer, so it passes under fake timers too.
async function aMoment(): Promise<void> {
    for (let turn = 0; turn < 5; turn++) await Promise.resolve();
}

export class FakeRoom extends Emitter {
    public state = 'disconnected';
    public readonly canPlaybackAudio = true;
    public readonly remoteParticipants = new Map<string, ReturnType<typeof fakeOther>>();
    public readonly published: Publication[] = [];
    public readonly localParticipant = {
        identity: 'me',
        name: 'Anna',
        metadata: '{"kind":"colleague"}',
        isSpeaking: false,
        publishTrack: (track: FakeTrack) => this.publish(track),
        getTrackPublication: (source: string) => this.published.find(({ track }) => track.source === source),
    };
    private stopConnecting: ((error: Error) => void) | undefined;
    public constructor() {
        super();
        rooms.push(this);
    }
    public async connect(): Promise<void> {
        this.state = 'connecting';
        await new Promise<void>((resolve, reject) => {
            this.stopConnecting = reject;
            void aMoment().then(resolve);
        });
        // LiveKit says Disconnected before it rejects.
        if (world.unreachable) {
            this.drop();
            throw new Error('could not establish signal connection');
        }
        this.state = 'connected';
        // Whoever is in the call already appears before the connection is reported as made.
        for (let index = 0; index < world.others; index++) {
            this.remoteParticipants.set(`other-${index}`, fakeOther(index));
            this.emit('participantConnected');
        }
        await aMoment();
    }
    public async disconnect(): Promise<void> {
        if (this.state === 'connecting') this.stopConnecting?.(new Error('Client initiated disconnect'));
        await Promise.resolve();
        this.drop(1);
    }
    // The connection is gone for good, which stops every published track.
    public drop(reason?: number): void {
        if (this.state === 'disconnected') return;
        for (const { track } of this.published.splice(0)) track.stop();
        this.state = 'disconnected';
        this.emit('disconnected', reason);
    }
    public reconnecting(): void {
        this.state = 'reconnecting';
        this.emit('reconnecting');
    }
    public reconnected(): void {
        this.state = 'connected';
        this.emit('reconnected');
    }
    private async publish(track: FakeTrack): Promise<void> {
        const publication = { track, muted: track.isMuted };
        await world.publishing?.opens;
        if (this.state !== 'connected') throw new Error('cannot publish track when not connected');
        this.published.push(publication);
        const tell = () => {
            publication.muted = track.isMuted;
            this.emit(track.isMuted ? 'trackMuted' : 'trackUnmuted');
        };
        track.on('muted', tell);
        track.on('unmuted', tell);
        this.emit('localTrackPublished');
    }
}

export async function installCallDoubles(): Promise<void> {
    const realCall = { ...(await import('@workspace/lib/call')) };
    const realLivekit = { ...(await import('livekit-client')) };
    const open = async (device: Source, deviceId?: string) => {
        await askBrowser(device);
        return new FakeTrack(device, deviceId);
    };
    mock.module('@workspace/lib/call', () => ({
        ...realCall,
        askForCall: (_meeting: MeetingRef, asked: Asked) =>
            api.answers?.(asked) ??
            new Promise<CallAnswer>((resolve, reject) => {
                questions.push({ asked, answer: resolve, fail: () => reject(new Error('Offline')) });
            }),
    }));
    mock.module('livekit-client', () => ({
        ...realLivekit,
        Room: FakeRoom,
        createLocalAudioTrack: ({ deviceId }: { deviceId?: string }) => open('microphone', deviceId),
        createLocalVideoTrack: ({ deviceId }: { deviceId?: string }) => open('camera', deviceId),
        createAudioAnalyser: () => ({ calculateVolume: () => 0, cleanup: async () => {} }),
    }));
    Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { enumerateDevices: async () => [], addEventListener: () => {}, removeEventListener: () => {} },
    });
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: requestLock } });

    beforeEach(() => {
        questions.length = 0;
        api.answers = undefined;
        rooms.length = 0;
        tracks.length = 0;
        blocked.clear();
        Object.assign(world, { permission: undefined, publishing: undefined, unreachable: false, others: 0 });
        holder = undefined;
        localStorage.clear();
        sessionStorage.clear();
    });
    afterAll(() => {
        mock.module('@workspace/lib/call', () => realCall);
        mock.module('livekit-client', () => realLivekit);
    });
}

// Resolves once the lock is let go, and fails when another tab steals it, as the browser's own does.
function requestLock(
    _name: string,
    { ifAvailable }: { ifAvailable?: boolean },
    hold: (lock: object | null) => Promise<void> | undefined,
): Promise<void> {
    if (holder && ifAvailable) return Promise.resolve(hold(null));
    holder?.steal();
    return new Promise((resolve, reject) => {
        const mine = { steal: () => reject(new Error('Stolen')) };
        holder = mine;
        void Promise.resolve(hold({})).then(() => {
            if (holder === mine) holder = undefined;
            resolve();
        });
    });
}

export async function nthQuestion(count: number): Promise<Question> {
    await waitUntil(() => questions.length >= count, `question ${count}`);
    const question = questions[count - 1];
    if (!question) throw new Error(`No question ${count}`);
    return question;
}
