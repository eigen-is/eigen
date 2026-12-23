// One device of a call page, its microphone or its camera: what the person wants of it, its track, and why it failed.
// The call session makes both and keeps them for as long as the page lives, so "Ready to join?" and the call show and
// switch the same one. A switch counts at once. Then one worker per device makes the track follow, a step at a time: it
// asks the browser, publishes into the room if there is one, mutes and stops. So no wish is lost while the browser
// still asks for a permission, and nothing is published twice.

import type { LocalAudioTrack, LocalVideoTrack, Room } from 'livekit-client';
import { RoomEvent, TrackEvent } from 'livekit-client';
import { deviceProblemOf } from './device-problem';
import { readDevices } from './visitor';

export type DeviceState<T> = {
    on: boolean;
    // Only while it records. On without a track is a device that is still starting.
    track?: T;
    problem?: string;
};

type Create<T> = (options: { deviceId?: string }) => Promise<T>;

export class CallDevice<T extends LocalAudioTrack | LocalVideoTrack> {
    private readonly name: string;
    private readonly kind: 'audioinput' | 'videoinput';
    private readonly create: Create<T>;
    private readonly onChange: () => void;
    private on = true;
    private touched = false;
    private problem: string | undefined;
    private inUse = false;
    private room: Room | undefined;
    private track: T | undefined;
    // Another device of the same kind, which the track still has to move to.
    private picked: string | undefined;
    private working = false;

    public constructor(name: string, kind: 'audioinput' | 'videoinput', create: Create<T>, onChange: () => void) {
        this.name = name;
        this.kind = kind;
        this.create = create;
        this.onChange = onChange;
    }

    public get state(): DeviceState<T> {
        const { on, track, problem } = this;
        return { on, track: on && track && !track.isMuted && !track.isStopped ? track : undefined, problem };
    }

    // Off after the call and while its connection is lost, whatever the person wants of the device.
    public use(inUse: boolean): void {
        this.inUse = inUse;
        void this.follow();
    }

    public attach(room: Room): void {
        this.room = room;
        room.on(RoomEvent.Reconnected, () => void this.follow());
        void this.follow();
    }

    public detach(): void {
        // A room that closes stops what it published.
        if (this.isPublished()) this.track = undefined;
        this.room = undefined;
        void this.follow();
    }

    public toggle(): void {
        this.touched = true;
        this.turn(!this.on);
    }

    public turnOffUnlessTouched(): void {
        if (!this.touched) this.turn(false);
    }

    public pick(id: string): void {
        this.picked = id;
        this.forgetProblem();
        void this.follow();
    }

    public forgetProblem(): void {
        this.problem = undefined;
        this.onChange();
    }

    private turn(on: boolean): void {
        this.on = on;
        // Silent at once, also while the track is still on its way into the room.
        if (this.track && !this.track.isMuted) this.track.mediaStreamTrack.enabled = on;
        this.forgetProblem();
        void this.follow();
    }

    private async follow(): Promise<void> {
        if (this.working) return;
        this.working = true;
        for (let step = this.nextStep(); step; step = this.nextStep()) {
            try {
                await step();
            } catch (error) {
                this.on = false;
                this.problem = deviceProblemOf(this.name, error);
            }
            this.onChange();
        }
        this.working = false;
    }

    // Nothing once the track is as the person wants it.
    private nextStep(): (() => Promise<unknown>) | undefined {
        const { room, track, picked } = this;
        const wanted = this.inUse && this.on;
        if (track && !wanted && this.isPublished()) return track.isMuted ? undefined : () => track.mute();
        // LiveKit publishes everything again by itself while it reconnects.
        if (room && room.state !== 'connected') return undefined;
        if (!track || track.isStopped) return wanted ? () => this.open() : undefined;
        if (!wanted) {
            track.stop();
            return undefined;
        }
        if (picked) {
            return () => {
                this.picked = undefined;
                return track.setDeviceId({ exact: picked });
            };
        }
        if (room && !this.isPublished()) return () => this.publish(track, room);
        return track.isMuted ? () => track.unmute() : undefined;
    }

    private async open(): Promise<void> {
        this.picked = undefined;
        const track = await this.create({ deviceId: readDevices()[this.kind] });
        this.track = track;
        // LiveKit mutes a track whose device is gone, such as a headset that was pulled out.
        track.on(TrackEvent.Muted, () => {
            if (this.working || this.track !== track || !this.on) return;
            this.on = false;
            this.onChange();
        });
    }

    private async publish(track: T, room: Room): Promise<void> {
        try {
            await room.localParticipant.publishTrack(track);
        } catch (error) {
            // A connection that dropped meanwhile is no fault of the device.
            if (this.room === room && room.state === 'connected') throw error;
        }
    }

    private isPublished(): boolean {
        const { room, track } = this;
        return !!track && room?.localParticipant.getTrackPublication(track.source)?.track === track;
    }
}
