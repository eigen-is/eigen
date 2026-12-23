// One call page's call, from the first look to the goodbye. While the person is on "Ready to join?" it only looks, which
// takes no place in the call. After their click it asks the API to join, on the clock each answer sets, and enters the
// LiveKit room once it may, with the microphone and the camera it keeps for the page. A browser lock keeps it to one
// call per browser. The page draws the snapshot this hands out after every change.

import { askForCall } from '@workspace/lib/call';
import { CALL_ASK_INTERVAL_MS, KNOCK_ASK_INTERVAL_MS } from '@workspace/lib/constants/call';
import type { CallAnswer, CallPerson, CallVisitor, MeetingRef } from '@workspace/lib/types/call';
import { meetingKey } from '@workspace/lib/types/call';
import type { LocalAudioTrack, LocalVideoTrack, Participant } from 'livekit-client';
import { createLocalAudioTrack, createLocalVideoTrack, DisconnectReason, Room, RoomEvent, Track } from 'livekit-client';
import type { DeviceState } from './call-device';
import { CallDevice } from './call-device';
import { deviceProblemOf, messageOf } from './device-problem';
import { readDevices, readPass, readVisitor, saveDevice, savePass, saveVisitor, takeInstantMark } from './visitor';

// Someone early asks this often, hears after a while that the link or the time may be wrong, and gives up in the end.
const NOT_STARTED_ASK_MS = 15_000;
const LONG_WAIT_MS = 5 * 60_000;
const LONGEST_WAIT_MS = 60 * 60_000;
const RETRY_MS = 5000;
// With this many people in the call, a newcomer's microphone starts off.
const MUTED_FROM = 5;
// The page in a call holds this lock, which the browser frees when the page closes or crashes, and says which call it is.
const CALL_LOCK = 'eigen-call';
const LOCKED_CALL_KEY = 'eigen-call-now';
// The answers after which the page asks again by itself.
const ASKS_AGAIN: ReadonlySet<CallAnswer['status']> = new Set(['ready', 'ask-first', 'full', 'waiting', 'not-started']);
// The answers after which nobody needs the devices any more.
const OVER: ReadonlySet<CallAnswer['status']> = new Set(['refused', 'ended', 'sign-in']);

type AnswerOf<Status extends CallAnswer['status']> = Extract<CallAnswer, { status: Status }>;
type ComeIn = AnswerOf<'come-in'>;

export type PersonInCall = CallPerson & {
    isMe: boolean;
    speaking: boolean;
    muted: boolean;
    camera?: Track;
    screen?: Track;
};

export type CallSnapshot = {
    phase:
        | 'asking'
        // Another call of this browser goes on in another tab.
        | 'busy'
        | 'connecting'
        | 'in-call'
        | 'reconnecting'
        | 'left'
        // The same person opened this call somewhere else.
        | 'moved'
        // The page waited long enough for a call that didn't start.
        | 'never-started'
        | Exclude<CallAnswer['status'], 'come-in'>;
    // The person clicked to join, so the page joins as soon as it may. Until then it only looks.
    wantsIn: boolean;
    // Not for an instant meeting, whose maker goes straight in.
    lobby: boolean;
    // Nobody started the call for some minutes.
    waitsLong: boolean;
    ready?: AnswerOf<'ready'>;
    cantKnock?: AnswerOf<'cant-knock'>['reason'];
    // Why a question or a connection failed, which is tried again.
    problem?: string;
    answer?: ComeIn;
    people: PersonInCall[];
    microphone: DeviceState<LocalAudioTrack>;
    camera: DeviceState<LocalVideoTrack>;
    // What went wrong with the shared screen or the speaker, while the call itself goes on.
    deviceProblem?: string;
    soundBlocked: boolean;
};

export type JoinOptions = { name?: string; leaveOther?: boolean };

const NOT_IN_CALL = { wantsIn: false, lobby: true, waitsLong: false, answer: undefined, people: [] };

export class CallSession {
    public readonly microphone: CallDevice<LocalAudioTrack>;
    public readonly camera: CallDevice<LocalVideoTrack>;
    private readonly meeting: MeetingRef;
    private readonly instant: boolean;
    private readonly listeners = new Set<() => void>();
    private snapshot: CallSnapshot;
    private visitor: CallVisitor | null;
    private room: Room | undefined;
    // Kept while a dropped connection is made again, since the person is still in the call.
    private roomName: string | undefined;
    // Counts the person's steps, such as a click to join or to leave. An answer to a question from before one is dropped.
    private step = 0;
    private asking = false;
    private askAgain = false;
    // Since when the answers say that the call hasn't started.
    private earlySince: number | undefined;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private freeLock: (() => void) | undefined;

    public constructor(meeting: MeetingRef, signedIn: boolean) {
        this.meeting = meeting;
        this.visitor = signedIn ? null : readVisitor();
        this.instant = takeInstantMark(meeting);
        const showDevices = () => this.showDevices();
        this.microphone = new CallDevice('microphone', 'audioinput', createLocalAudioTrack, showDevices);
        this.camera = new CallDevice('camera', 'videoinput', createLocalVideoTrack, showDevices);
        this.snapshot = {
            phase: 'asking',
            wantsIn: this.instant,
            lobby: !this.instant,
            waitsLong: false,
            people: [],
            microphone: this.microphone.state,
            camera: this.camera.state,
            soundBlocked: false,
        };
    }

    // For useSyncExternalStore, as getSnapshot is.
    public readonly subscribe = (onChange: () => void): (() => void) => {
        this.listeners.add(onChange);
        return () => this.listeners.delete(onChange);
    };

    public readonly getSnapshot = (): CallSnapshot => this.snapshot;

    public start(): () => void {
        const goodbye = () => void this.disconnect();
        // The browser's Back may show this page as it kept it, after its goodbye.
        const returned = ({ persisted }: PageTransitionEvent) => {
            if (persisted) void this.look();
        };
        window.addEventListener('pagehide', goodbye);
        window.addEventListener('pageshow', returned);
        void (this.instant ? this.join() : this.look());
        return () => {
            window.removeEventListener('pagehide', goodbye);
            window.removeEventListener('pageshow', returned);
            goodbye();
        };
    }

    // Opens "Ready to join?".
    public async look(): Promise<void> {
        this.nextStep();
        this.useDevices(true);
        this.set({ phase: 'asking', wantsIn: false, lobby: true, ready: undefined, problem: undefined });
        await this.ask();
    }

    // One tab of a browser has the call. The same call moves here at once, and another one only when the person says so,
    // with `leaveOther`.
    public async join({ name, leaveOther = false }: JoinOptions = {}): Promise<void> {
        const step = this.nextStep();
        if (name) this.visitor = saveVisitor(name);
        this.useDevices(true);
        // "Ready to join?" already showed what went wrong with them.
        this.microphone.forgetProblem();
        this.camera.forgetProblem();
        this.set({ wantsIn: true, problem: undefined, deviceProblem: undefined });
        if (!this.freeLock && !(await this.takeLock(leaveOther))) {
            if (step !== this.step) return;
            const isSameCall = localStorage.getItem(LOCKED_CALL_KEY) === meetingKey(this.meeting);
            if (!isSameCall) return this.set({ phase: 'busy', wantsIn: false });
            await this.takeLock(true);
        }
        if (step === this.step) await this.ask();
    }

    public readonly ask = async (): Promise<void> => {
        if (this.asking) {
            this.askAgain = true;
            return;
        }
        this.asking = true;
        clearTimeout(this.timer);
        const { step } = this;
        const { wantsIn } = this.snapshot;
        try {
            const answer = await askForCall(this.meeting, {
                visitor: this.visitor ?? undefined,
                join: wantsIn,
                // Whoever was in the call already doesn't knock by itself.
                knock: wantsIn && !this.roomName,
                pass: readPass(this.meeting),
                room: this.roomName,
            });
            if (step === this.step) await this.act(answer);
        } catch (error) {
            if (step === this.step) {
                // An error is no refusal, so a call that goes on goes on.
                if (!this.roomName) this.set({ problem: messageOf(error) });
                this.askIn(RETRY_MS);
            }
        } finally {
            this.asking = false;
        }
        const again = this.askAgain;
        this.askAgain = false;
        if (again) void this.ask();
    };

    public async leave(): Promise<void> {
        await this.disconnect();
        this.set({ ...NOT_IN_CALL, phase: 'left' });
    }

    public async toggleScreen(): Promise<void> {
        await this.withDevice('screen', async ({ localParticipant }) => {
            // Text has to stay sharp on a slow connection, so the frame rate gives way first.
            const options = { audio: true, contentHint: 'text' } as const;
            await localParticipant.setScreenShareEnabled(!localParticipant.isScreenShareEnabled, options);
        });
    }

    public pickDevice(kind: MediaDeviceKind, id: string): void {
        saveDevice(kind, id);
        if (kind === 'audioinput') this.microphone.pick(id);
        else if (kind === 'videoinput') this.camera.pick(id);
        else void this.withDevice('speaker', (room) => room.switchActiveDevice(kind, id));
    }

    public async startSound(): Promise<void> {
        await this.room?.startAudio();
    }

    private async act(answer: CallAnswer): Promise<void> {
        this.useDevices(!OVER.has(answer.status));
        if (answer.status === 'come-in') {
            savePass(this.meeting, answer.pass);
            this.set({ answer });
            this.askIn(CALL_ASK_INTERVAL_MS);
            if (!this.room || this.roomName !== answer.room) await this.connect(answer);
            return;
        }
        if (this.roomName) await this.closeRoom();
        if (answer.status === 'ended') {
            savePass(this.meeting, undefined);
            // A second question would come from someone who is not in the call, and ask them to knock.
            this.askAgain = false;
        }
        this.earlySince = answer.status === 'not-started' ? (this.earlySince ?? Date.now()) : undefined;
        const waited = this.earlySince === undefined ? 0 : Date.now() - this.earlySince;
        if (waited >= LONGEST_WAIT_MS) {
            await this.disconnect();
            this.set({ ...NOT_IN_CALL, phase: 'never-started' });
            return;
        }
        const inCall = answer.status === 'ready' ? answer.call?.people.length : undefined;
        if (inCall && inCall >= MUTED_FROM) this.microphone.turnOffUnlessTouched();
        // Someone early keeps the wish, and knocks by itself once the call goes on.
        const waits = answer.status === 'waiting' || answer.status === 'not-started';
        const wantsIn = this.snapshot.wantsIn && waits;
        this.set({
            ...NOT_IN_CALL,
            phase: answer.status,
            wantsIn,
            waitsLong: waited >= LONG_WAIT_MS,
            ready: answer.status === 'ready' ? answer : undefined,
            cantKnock: answer.status === 'cant-knock' ? answer.reason : undefined,
            problem: undefined,
        });
        // Another tab may join a call while this one only looks.
        if (!wantsIn) this.letGoOfLock();
        if (!ASKS_AGAIN.has(answer.status)) return;
        this.askIn(answer.status === 'not-started' ? NOT_STARTED_ASK_MS : KNOCK_ASK_INTERVAL_MS);
    }

    private async connect(answer: ComeIn): Promise<void> {
        await this.closeRoom();
        // The call stays on screen while a dropped connection is made again.
        const again = this.snapshot.phase === 'reconnecting';
        if (!again) this.set({ phase: 'connecting' });
        const room = new Room({
            adaptiveStream: true,
            dynacast: true,
            audioOutput: { deviceId: readDevices().audiooutput },
        });
        this.room = room;
        this.roomName = answer.room;
        this.listen(room);
        try {
            await room.connect(new URL('/livekit', window.location.origin).href, answer.token);
        } catch (error) {
            // Left while it was connecting.
            if (this.room !== room) return;
            console.error('Joining the call failed:', error);
            await this.closeRoom();
            const cause = "Can't reach the call server: your network or the server's firewall blocks it.";
            this.set({ problem: cause });
            this.askIn(RETRY_MS);
            return;
        }
        // Only from here on, since LiveKit also says Disconnected of a connection that was never made.
        room.on(RoomEvent.Disconnected, (reason) => this.onDisconnected(room, reason));
        this.set({ problem: undefined });
        // Also for a guest or a visitor, whom the API doesn't tell who is there.
        if (!again && room.remoteParticipants.size >= MUTED_FROM) this.microphone.turnOffUnlessTouched();
        this.microphone.attach(room);
        this.camera.attach(room);
        this.refresh();
    }

    private listen(room: Room): void {
        const refresh = () => this.refresh();
        // The sound plays through elements of its own, so it needs no tile on screen.
        room.on(RoomEvent.TrackSubscribed, (track) => {
            if (track.kind === Track.Kind.Audio) document.body.append(track.attach());
            refresh();
        });
        room.on(RoomEvent.TrackUnsubscribed, (track) => {
            if (track.kind === Track.Kind.Audio) for (const element of track.detach()) element.remove();
            refresh();
        });
        room.on(RoomEvent.Reconnecting, refresh);
        room.on(RoomEvent.Reconnected, refresh);
        room.on(RoomEvent.ParticipantConnected, refresh);
        room.on(RoomEvent.ParticipantDisconnected, refresh);
        room.on(RoomEvent.ActiveSpeakersChanged, refresh);
        room.on(RoomEvent.TrackMuted, refresh);
        room.on(RoomEvent.TrackUnmuted, refresh);
        room.on(RoomEvent.LocalTrackPublished, refresh);
        room.on(RoomEvent.LocalTrackUnpublished, refresh);
        room.on(RoomEvent.AudioPlaybackStatusChanged, refresh);
        room.on(RoomEvent.RoomMetadataChanged, this.ask);
        // Only the API can send a message without a sender: somebody knocks, or somebody else answered.
        room.on(RoomEvent.DataReceived, (_payload, sender) => {
            if (!sender) void this.ask();
        });
    }

    private onDisconnected(room: Room, reason?: DisconnectReason): void {
        if (this.room !== room) return;
        if (reason === DisconnectReason.DUPLICATE_IDENTITY) {
            void this.disconnect();
            this.set({ ...NOT_IN_CALL, phase: 'moved' });
            return;
        }
        // Removed, ended or only a lost connection: the API's answer tells which. One may be on its way already.
        this.useDevices(false);
        this.letGoOfRoom();
        this.set({ phase: 'reconnecting' });
        if (!this.asking) void this.ask();
    }

    private takeLock(steal: boolean): Promise<boolean> {
        const { step } = this;
        const key = meetingKey(this.meeting);
        // Before the lock moves, since the tab that loses it reads here which call took it.
        if (steal) localStorage.setItem(LOCKED_CALL_KEY, key);
        return new Promise((resolve) => {
            const hold = (lock: Lock | null): Promise<void> | undefined => {
                // The person may have left while the browser answered.
                if (!lock || step !== this.step) {
                    resolve(false);
                    return;
                }
                const held = new Promise<void>((free) => {
                    this.freeLock = free;
                });
                localStorage.setItem(LOCKED_CALL_KEY, key);
                resolve(true);
                return held;
            };
            navigator.locks.request(CALL_LOCK, steal ? { steal } : { ifAvailable: true }, hold).catch(async () => {
                // Another tab took it, for this call or for another one.
                const isSameCall = localStorage.getItem(LOCKED_CALL_KEY) === key;
                await this.disconnect();
                this.set({ ...NOT_IN_CALL, phase: isSameCall ? 'moved' : 'left' });
            });
        });
    }

    private nextStep(): number {
        clearTimeout(this.timer);
        this.askAgain = false;
        this.earlySince = undefined;
        this.step += 1;
        return this.step;
    }

    private async disconnect(): Promise<void> {
        this.nextStep();
        this.letGoOfLock();
        this.useDevices(false);
        await this.closeRoom();
    }

    private letGoOfLock(): void {
        this.freeLock?.();
        this.freeLock = undefined;
    }

    private async closeRoom(): Promise<void> {
        const { room } = this;
        this.letGoOfRoom();
        this.roomName = undefined;
        await room?.disconnect();
    }

    private letGoOfRoom(): void {
        this.room = undefined;
        this.microphone.detach();
        this.camera.detach();
    }

    private useDevices(inUse: boolean): void {
        this.microphone.use(inUse);
        this.camera.use(inUse);
    }

    private async withDevice(device: string, use: (room: Room) => Promise<unknown>): Promise<void> {
        const { room } = this;
        if (!room) return;
        this.set({ deviceProblem: undefined });
        try {
            await use(room);
        } catch (error) {
            if (this.room === room) this.set({ deviceProblem: deviceProblemOf(device, error) });
        }
        this.refresh();
    }

    private askIn(ms: number): void {
        clearTimeout(this.timer);
        this.timer = setTimeout(this.ask, ms);
    }

    private refresh(): void {
        const { room } = this;
        if (!room || room.state === 'disconnected' || room.state === 'connecting') return;
        const { localParticipant, remoteParticipants } = room;
        this.set({
            phase: room.state === 'connected' ? 'in-call' : 'reconnecting',
            people: [
                ...personOf(localParticipant).map((me) => this.asMe(me)),
                ...[...remoteParticipants.values()].flatMap(personOf),
            ],
            soundBlocked: !room.canPlaybackAudio,
        });
    }

    private showDevices(): void {
        this.set({
            microphone: this.microphone.state,
            camera: this.camera.state,
            people: this.snapshot.people.map((person) => (person.isMe ? this.asMe(person) : person)),
        });
    }

    // The own tile shows what the person set, also before the room heard of it.
    private asMe(person: PersonInCall): PersonInCall {
        return { ...person, isMe: true, muted: !this.microphone.state.on, camera: this.camera.state.track };
    }

    private set(change: Partial<CallSnapshot>): void {
        this.snapshot = { ...this.snapshot, ...change };
        for (const notify of this.listeners) notify();
    }
}

// Nobody for a participant without metadata, which the API gives everyone it lets in.
function personOf(participant: Participant): PersonInCall[] {
    if (!participant.metadata) return [];
    const { kind, ref }: Pick<CallPerson, 'kind' | 'ref'> = JSON.parse(participant.metadata);
    const camera = participant.getTrackPublication(Track.Source.Camera);
    const screen = participant.getTrackPublication(Track.Source.ScreenShare);
    return [
        {
            identity: participant.identity,
            name: participant.name ?? '',
            kind,
            ref,
            isMe: false,
            speaking: participant.isSpeaking,
            muted: !participant.isMicrophoneEnabled,
            camera: camera?.isMuted ? undefined : camera?.track,
            screen: screen?.track,
        },
    ];
}
