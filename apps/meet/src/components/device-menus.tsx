// The menus under your picture on "Ready to join?": which microphone, speaker and camera the call uses. A pick counts at
// once, and is remembered for the next call. The browser names the devices only once it allowed one, so they are empty until then.

import { OptionSelect } from '@workspace/ui/components/option-select';
import type { LocalTrack } from 'livekit-client';
import { supportsAudioOutputSelection } from 'livekit-client';
import { Mic, Video, Volume2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { CallSession, CallSnapshot } from '../lib/call-session';
import { readDevices } from '../lib/visitor';

const MENUS = [
    { kind: 'audioinput', label: 'Microphone', icon: Mic },
    { kind: 'audiooutput', label: 'Speaker', icon: Volume2 },
    { kind: 'videoinput', label: 'Camera', icon: Video },
] as const;

export function DeviceMenus({ session, call }: { session: CallSession; call: CallSnapshot }) {
    const microphone = call.microphone.track;
    const camera = call.camera.track;
    const devices = useNamedDevices(microphone, camera);
    const [picked, setPicked] = useState(readDevices);
    const inUse = {
        audioinput: microphone?.mediaStreamTrack.getSettings().deviceId,
        audiooutput: undefined,
        videoinput: camera?.mediaStreamTrack.getSettings().deviceId,
    };
    const menus = MENUS.filter(({ kind }) => kind !== 'audiooutput' || supportsAudioOutputSelection());

    return (
        <div className="flex flex-col gap-2 sm:flex-row">
            {menus.map(({ kind, label, icon }) => {
                const found = devices.filter((device) => device.kind === kind);
                const current = found.find(({ deviceId }) => deviceId === picked[kind]);
                const used = current ?? found.find(({ deviceId }) => deviceId === inUse[kind]) ?? found[0];
                return (
                    <OptionSelect
                        key={kind}
                        aria-label={label}
                        placeholder={label}
                        className="w-full min-w-0 rounded-full sm:flex-1"
                        disabled={found.length === 0}
                        value={used?.deviceId}
                        options={found.map((device) => ({ value: device.deviceId, label: device.label, icon }))}
                        onChange={(id) => {
                            session.pickDevice(kind, id);
                            setPicked(readDevices());
                        }}
                    />
                );
            })}
        </div>
    );
}

function useNamedDevices(microphone?: LocalTrack, camera?: LocalTrack): readonly MediaDeviceInfo[] {
    const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
    useEffect(() => {
        if (!microphone && !camera) return;
        const read = async () => {
            const found = await navigator.mediaDevices.enumerateDevices();
            setDevices(found.filter((device) => device.deviceId && device.label));
        };
        void read();
        // A headset was plugged in, or pulled out.
        navigator.mediaDevices.addEventListener('devicechange', read);
        return () => navigator.mediaDevices.removeEventListener('devicechange', read);
    }, [microphone, camera]);
    return devices;
}
