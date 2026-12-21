// One call window's call, from the first question to the goodbye. It asks the API whether it may be in the call, on the
// clock each answer sets, joins the LiveKit room once it may, and tells the other Eigen pages of this browser who is in
// it. The window draws the snapshot this hands out after every change.

import type { CallChannel, CurrentCall } from '@workspace/lib/call';
import { askForCall, CALL_LOCK, openCallChannel } from '@workspace/lib/call';
import { CALL_ASK_INTERVAL_MS, KNOCK_ASK_INTERVAL_MS } from '@workspace/lib/constants/call';
import type { CallAnswer, CallPerson, CallPlace } from '@workspace/lib/types/call';
import { callPlaceKey } from '@workspace/lib/types/call';
import type { LocalAudioTrack, Participant } from 'livekit-client';
import { DisconnectReason, MediaDeviceFailure, Room, RoomEvent, Track } from 'livekit-client';
import type { Visitor } from './visitor';
import { readDevices, readPass, readVisitor, saveDevice, savePass, saveVisitor } from './visitor';

const NOT_STARTED_ASK_MS = 15_000;
const RETRY_MS = 5000;
// How long the window that has the call may take to say which one it is.
const OTHER_WINDOW_MS = 400;
// From this many others on, a newcomer joins muted.
const JOIN_MUTED_FROM = 5;

type ComeIn = Extract<CallAnswer, { status: 'come-in' }>;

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
        // Another call of this browser goes on in another window.
        | 'busy'
        | 'connecting'
        | 'in-call'
        | 'reconnecting'
        | 'left'
        // The same person opened a call somewhere else.
        | 'moved'
        | 'failed'
        | Exclude<CallAnswer['status'], 'come-in'>;
    reason?: string;
    answer?: ComeIn;
    people: PersonInCall[];
    microphone?: LocalAudioTrack;
    // What went wrong with a device, while the call itself goes on.
    deviceProblem?: string;
    soundBlocked: boolean;
};

export class CallSession {
    private readonly place: CallPlace;
    private readonly listeners = new Set<() => void>();
    private snapshot: CallSnapshot = { phase: 'asking', people: [], soundBlocked: false };
    private visitor: Visitor | null;
    private channel: CallChannel | undefined;
    private otherCall: CurrentCall | null = null;
    private room: Room | undefined;
    // Kept while a dropped connection is made again, since the person is still in the call.
    private roomName: string | undefined;
    private wantsIn = false;
    private asking = false;
    private askAgain = false;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private freeLock: (() => void) | undefined;

    public constructor(place: CallPlace, signedIn: boolean) {
        this.place = place;
        this.visitor = signedIn ? null : readVisitor();
    }

    // For useSyncExternalStore, as getSnapshot is.
    public readonly subscribe = (onChange: () => void): (() => void) => {
        this.listeners.add(onChange);
        return () => this.listeners.delete(onChange);
    };

    public readonly getSnapshot = (): CallSnapshot => this.snapshot;

    public start(): () => void {
        this.channel = openCallChannel((message) => {
            if (message.type === 'state') this.otherCall = message.call;
            if (message.type === 'hello') this.tellPages();
            if (message.type === 'toggle-microphone') void this.toggleMicrophone();
            if (message.type === 'leave' && this.room) void this.leave();
        });
        const goodbye = () => void this.disconnect();
        window.addEventListener('pagehide', goodbye);
        void this.join();
        return () => {
            window.removeEventListener('pagehide', goodbye);
            goodbye();
            this.channel?.close();
        };
    }

    // One window of a browser has the call. The same call moves here at once, and another one only when the person says
    // so, with `leaveOther`.
    public async join(leaveOther = false): Promise<void> {
        this.set({ phase: 'asking', reason: undefined, deviceProblem: undefined });
        const hasLock = this.freeLock !== undefined || (await this.takeLock(leaveOther));
        if (!hasLock) {
            this.channel?.post({ type: 'hello' });
            await new Promise((resolve) => setTimeout(resolve, OTHER_WINDOW_MS));
            const isSameCall = this.otherCall && callPlaceKey(this.otherCall.place) === callPlaceKey(this.place);
            if (!isSameCall) return this.set({ phase: 'busy', reason: this.otherCall?.title });
            await this.takeLock(true);
        }
        await this.ask();
    }

    public async askToJoin(name?: string): Promise<void> {
        if (name) this.visitor = saveVisitor(name);
        this.wantsIn = true;
        await this.ask();
    }

    public readonly ask = async (): Promise<void> => {
        if (this.asking) {
            this.askAgain = true;
            return;
        }
        this.asking = true;
        clearTimeout(this.timer);
        try {
            const answer = await askForCall(this.place, {
                visitor: this.visitor ?? undefined,
                knock: this.wantsIn,
                pass: readPass(this.place),
                room: this.roomName,
            });
            // The window may have left while it asked.
            if (this.freeLock) await this.act(answer);
        } catch (error) {
            // An error is no refusal, so a call that goes on goes on.
            if (!this.roomName) this.set({ phase: 'failed', reason: messageOf(error) });
            this.askIn(RETRY_MS);
        } finally {
            this.asking = false;
        }
        if (this.askAgain) {
            this.askAgain = false;
            void this.ask();
        }
    };

    public async leave(): Promise<void> {
        await this.disconnect();
        this.set({ phase: 'left', answer: undefined, people: [], microphone: undefined });
        // Closes a popup that Talk opened. A tab from a link stays, and says that the call was left.
        window.close();
    }

    public async toggleMicrophone(): Promise<void> {
        await this.withDevice('microphone', async ({ localParticipant }) => {
            await localParticipant.setMicrophoneEnabled(!localParticipant.isMicrophoneEnabled);
        });
    }

    public async toggleCamera(): Promise<void> {
        await this.withDevice('camera', async ({ localParticipant }) => {
            await localParticipant.setCameraEnabled(!localParticipant.isCameraEnabled);
        });
    }

    public async toggleScreen(): Promise<void> {
        await this.withDevice('screen', async ({ localParticipant }) => {
            // Text has to stay sharp on a slow connection, so the frame rate gives way first.
            const options = { audio: true, contentHint: 'text' } as const;
            await localParticipant.setScreenShareEnabled(!localParticipant.isScreenShareEnabled, options);
        });
    }

    public async pickDevice(kind: MediaDeviceKind, id: string): Promise<void> {
        await this.withDevice(kind === 'videoinput' ? 'camera' : 'microphone', async (room) => {
            await room.switchActiveDevice(kind, id);
            saveDevice(kind, id);
        });
    }

    public activeDevice(kind: MediaDeviceKind): string | undefined {
        return this.room?.getActiveDevice(kind);
    }

    public async startSound(): Promise<void> {
        await this.room?.startAudio();
    }

    private async act(answer: CallAnswer): Promise<void> {
        if (answer.status === 'come-in') {
            this.wantsIn = false;
            savePass(this.place, answer.pass);
            this.set({ answer });
            this.askIn(CALL_ASK_INTERVAL_MS);
            if (!this.room || this.roomName !== answer.room) await this.connect(answer);
            this.tellPages();
            return;
        }
        if (this.roomName) {
            await this.closeRoom();
            this.channel?.post({ type: 'state', call: null });
        }
        if (answer.status === 'ended') {
            savePass(this.place, undefined);
            // A second question would come from someone who is not in the call, and ask them to knock.
            this.askAgain = false;
        }
        const reason = answer.status === 'cant-knock' ? answer.reason : undefined;
        this.set({ phase: answer.status, reason, answer: undefined, people: [], microphone: undefined });
        // After "not started" the wish stays, so someone early knocks by itself once the call goes on.
        if (answer.status === 'refused' || answer.status === 'cant-knock') this.wantsIn = false;
        if (answer.status === 'waiting') this.askIn(KNOCK_ASK_INTERVAL_MS);
        if (answer.status === 'not-started' || answer.status === 'full') this.askIn(NOT_STARTED_ASK_MS);
    }

    private async connect(answer: ComeIn): Promise<void> {
        await this.closeRoom();
        this.set({ phase: 'connecting' });
        const devices = readDevices();
        const room = new Room({
            adaptiveStream: true,
            dynacast: true,
            audioCaptureDefaults: { deviceId: devices.audioinput },
            videoCaptureDefaults: { deviceId: devices.videoinput },
            audioOutput: { deviceId: devices.audiooutput },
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
            this.set({ phase: 'failed', reason: cause });
            this.askIn(RETRY_MS);
            return;
        }
        // Not awaited: the browser's permission question can stay open longer than the API waits for the next ask.
        if (room.remoteParticipants.size < JOIN_MUTED_FROM) void this.toggleMicrophone();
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
        room.on(RoomEvent.Disconnected, (reason) => {
            if (this.room !== room) return;
            if (reason === DisconnectReason.DUPLICATE_IDENTITY) {
                void this.disconnect();
                this.set({ phase: 'moved', answer: undefined, people: [] });
            } else {
                // Removed, ended or only a lost connection: the API's answer tells which. One may be on its way already.
                this.room = undefined;
                this.set({ phase: 'reconnecting' });
                if (!this.asking) void this.ask();
            }
        });
    }

    private takeLock(steal: boolean): Promise<boolean> {
        return new Promise((resolve) => {
            const hold = (lock: Lock | null): Promise<void> | undefined => {
                if (!lock) {
                    resolve(false);
                    return;
                }
                const held = new Promise<void>((free) => {
                    this.freeLock = free;
                });
                resolve(true);
                return held;
            };
            navigator.locks.request(CALL_LOCK, steal ? { steal } : { ifAvailable: true }, hold).catch(async () => {
                // Another window took it.
                this.freeLock = undefined;
                clearTimeout(this.timer);
                await this.closeRoom();
                this.set({ phase: 'moved', answer: undefined, people: [] });
            });
        });
    }

    private async disconnect(): Promise<void> {
        clearTimeout(this.timer);
        if (this.freeLock) {
            this.freeLock();
            this.freeLock = undefined;
            this.channel?.post({ type: 'state', call: null });
        }
        await this.closeRoom();
    }

    private async closeRoom(): Promise<void> {
        const { room } = this;
        this.room = undefined;
        this.roomName = undefined;
        await room?.disconnect();
    }

    private async withDevice(device: string, use: (room: Room) => Promise<void>): Promise<void> {
        if (!this.room) return;
        try {
            await use(this.room);
            this.set({ deviceProblem: undefined });
        } catch (error) {
            this.set({ deviceProblem: deviceProblemOf(device, error) });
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
            people: [localParticipant, ...remoteParticipants.values()].map((person) =>
                personOf(person, person === localParticipant),
            ),
            microphone: localParticipant.getTrackPublication(Track.Source.Microphone)?.audioTrack,
            soundBlocked: !room.canPlaybackAudio,
        });
        this.tellPages();
    }

    private tellPages(): void {
        const { answer, people, phase } = this.snapshot;
        if (!answer || (phase !== 'in-call' && phase !== 'reconnecting')) return;
        this.channel?.post({
            type: 'state',
            call: {
                place: this.place,
                title: answer.title,
                // Not the tracks, which can't cross to another window.
                people: people.map(({ identity, name, kind, ref, speaking }) => ({
                    identity,
                    name,
                    kind,
                    ref,
                    speaking,
                })),
                muted: people.find((person) => person.isMe)?.muted ?? true,
                knocks: answer.knocks,
                showing: answer.showing,
            },
        });
    }

    private set(change: Partial<CallSnapshot>): void {
        this.snapshot = { ...this.snapshot, ...change };
        for (const notify of this.listeners) notify();
    }
}

function personOf(participant: Participant, isMe: boolean): PersonInCall {
    const { kind, ref }: Pick<CallPerson, 'kind' | 'ref'> = JSON.parse(participant.metadata || '{}');
    const camera = participant.getTrackPublication(Track.Source.Camera);
    const screen = participant.getTrackPublication(Track.Source.ScreenShare);
    return {
        identity: participant.identity,
        name: participant.name ?? '',
        kind,
        ref,
        isMe,
        speaking: participant.isSpeaking,
        muted: !participant.isMicrophoneEnabled,
        camera: camera?.isMuted ? undefined : camera?.track,
        screen: screen?.track,
    };
}

function deviceProblemOf(device: string, error: unknown): string | undefined {
    const failure = MediaDeviceFailure.getFailure(error);
    // Closing the browser's own picker of a screen is no problem.
    if (device === 'screen' && failure === MediaDeviceFailure.PermissionDenied) return undefined;
    if (device === 'screen' && failure === MediaDeviceFailure.DeviceInUse) {
        return "Your computer doesn't let this browser record the screen. Allow it in the computer's privacy settings.";
    }
    if (failure === MediaDeviceFailure.PermissionDenied) return `Your browser blocks the ${device} for this page.`;
    if (failure === MediaDeviceFailure.NotFound) return `No ${device} was found.`;
    if (failure === MediaDeviceFailure.DeviceInUse) return `Another program is using the ${device}.`;
    return `The ${device} did not start: ${messageOf(error)}`;
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : 'Something went wrong';
}
