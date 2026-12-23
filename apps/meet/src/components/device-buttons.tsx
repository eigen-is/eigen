// The round buttons of the microphone, with its live level, and the camera, on "Ready to join?" and at the foot of the
// call. One that is off is red.

import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { cn } from '@workspace/ui/lib/utils';
import type { LucideIcon } from 'lucide-react';
import { Mic, MicOff, Video, VideoOff } from 'lucide-react';
import type { CallSession, CallSnapshot } from '../lib/call-session';
import { MicLevel } from './mic-level';

export function DeviceButtons({ session, call }: { session: CallSession; call: CallSnapshot }) {
    const { microphone, camera } = call;
    return (
        <div className="flex gap-2">
            <div className="relative">
                <RoundButton
                    on={microphone.on}
                    icon={microphone.on ? Mic : MicOff}
                    tooltipText={microphoneLabel(microphone.on)}
                    onClick={() => session.microphone.toggle()}
                />
                {microphone.track && <MicLevel key={microphone.track.mediaStreamTrack.id} track={microphone.track} />}
            </div>
            <RoundButton
                on={camera.on}
                icon={camera.on ? Video : VideoOff}
                tooltipText={camera.on ? 'Turn off camera' : 'Turn on camera'}
                onClick={() => session.camera.toggle()}
            />
        </div>
    );
}

export function microphoneLabel(on: boolean): string {
    return on ? 'Turn off microphone' : 'Turn on microphone';
}

type RoundButtonProps = { on: boolean; icon: LucideIcon; tooltipText: string; onClick: () => void };

function RoundButton({ on, ...button }: RoundButtonProps) {
    return (
        // The ghost variant has no fill of its own, and the picture under it can be as bright as its icon.
        <div className="rounded-full border bg-background">
            <TooltipButton
                {...button}
                variant={on ? 'default' : 'ghost'}
                className={cn('size-10 rounded-full', !on && 'text-destructive')}
            />
        </div>
    );
}
