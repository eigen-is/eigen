// The microphones, speakers and cameras a call can use, each kind with the one in use, for the menus of "Ready to
// join?" and More in the call. A pick counts at once, and is remembered for the next call. The browser names the
// devices only once it allowed one, so the lists are empty until then.

import { supportsAudioOutputSelection } from 'livekit-client';
import type { LucideIcon } from 'lucide-react';
import { Mic, Video, Volume2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { CallSession, CallSnapshot } from './call-session';
import { readDevices } from './visitor';

const KINDS = [
    { kind: 'audioinput', label: 'Microphone', icon: Mic },
    { kind: 'audiooutput', label: 'Speaker', icon: Volume2 },
    { kind: 'videoinput', label: 'Camera', icon: Video },
] as const;

type DeviceMenu = {
    label: string;
    used: string | undefined;
    options: readonly { value: string; label: string; icon: LucideIcon }[];
    pick: (id: string) => void;
};

export function useCallDevices(session: CallSession, call: CallSnapshot): readonly DeviceMenu[] {
    const microphone = call.microphone.track;
    const camera = call.camera.track;
    const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
    const [picked, setPicked] = useState(readDevices);
    // Again for each track, since a first one means that the browser now names them.
    useEffect(() => {
        const read = async () => {
            const found = await navigator.mediaDevices.enumerateDevices();
            setDevices(found.filter((device) => device.deviceId && device.label));
        };
        read().catch(console.error);
        // A headset was plugged in, or pulled out.
        navigator.mediaDevices.addEventListener('devicechange', read);
        return () => navigator.mediaDevices.removeEventListener('devicechange', read);
    }, [microphone, camera]);

    const inUse = {
        audioinput: microphone?.mediaStreamTrack.getSettings().deviceId,
        audiooutput: undefined,
        videoinput: camera?.mediaStreamTrack.getSettings().deviceId,
    };
    return KINDS.filter(({ kind }) => kind !== 'audiooutput' || supportsAudioOutputSelection()).map(
        ({ kind, label, icon }) => {
            const found = devices.filter((device) => device.kind === kind);
            const isThere = (id?: string) => found.some(({ deviceId }) => deviceId === id);
            return {
                label,
                used: [inUse[kind], picked[kind]].find(isThere) ?? found[0]?.deviceId,
                options: found.map((device) => ({ value: device.deviceId, label: device.label, icon })),
                pick: (id) => {
                    session.pickDevice(kind, id);
                    setPicked(readDevices());
                },
            };
        },
    );
}
