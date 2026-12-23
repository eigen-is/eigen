// Your own picture on "Ready to join?", as in a mirror, with your name and the buttons of your microphone and camera on
// it. Only you see it. It also says when the camera is off, or when the browser blocks one of the two.

import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { cn } from '@workspace/ui/lib/utils';
import type { LucideIcon } from 'lucide-react';
import { Mic, MicOff, Video as VideoIcon, VideoOff } from 'lucide-react';
import type { CallSession, CallSnapshot } from '../lib/call-session';
import { Video } from './call-tiles';
import { MicLevel } from './mic-level';

type CameraPreviewProps = { name: string; session: CallSession; call: CallSnapshot };

export function CameraPreview({ name, session, call }: CameraPreviewProps) {
    const { microphone, camera } = call;
    const problems = [microphone.problem, camera.problem].filter((problem) => problem !== undefined);
    return (
        <section
            aria-label="Your camera"
            className="relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-xl border bg-muted"
        >
            {camera.track ? (
                <Video track={camera.track} className="absolute inset-0 size-full -scale-x-100 object-cover" />
            ) : (
                <p className="text-lg text-muted-foreground">{camera.on ? 'Camera is starting' : 'Camera is off'}</p>
            )}
            {name && (
                <p className="absolute top-3 left-3 max-w-[calc(100%-1.5rem)] truncate rounded-md bg-background/85 px-2 py-0.5 text-sm">
                    {name}
                </p>
            )}
            <div className="absolute inset-x-3 bottom-4 flex flex-col items-center gap-2">
                {problems.length > 0 && (
                    <p role="status" className="rounded-md bg-background/85 px-2 py-1 text-center text-xs">
                        {problems.join(' ')}
                    </p>
                )}
                <div className="flex gap-3">
                    <div className="relative">
                        <PreviewButton
                            on={microphone.on}
                            icon={microphone.on ? Mic : MicOff}
                            tooltipText={microphone.on ? 'Turn off microphone' : 'Turn on microphone'}
                            onClick={() => session.microphone.toggle()}
                        />
                        {microphone.track && (
                            <MicLevel key={microphone.track.mediaStreamTrack.id} track={microphone.track} />
                        )}
                    </div>
                    <PreviewButton
                        on={camera.on}
                        icon={camera.on ? VideoIcon : VideoOff}
                        tooltipText={camera.on ? 'Turn off camera' : 'Turn on camera'}
                        onClick={() => session.camera.toggle()}
                    />
                </div>
            </div>
        </section>
    );
}

type PreviewButtonProps = { on: boolean; icon: LucideIcon; tooltipText: string; onClick: () => void };

function PreviewButton({ on, ...button }: PreviewButtonProps) {
    return (
        // The ghost variant has no fill of its own, and the picture under it can be as bright as its icon.
        <div className="rounded-full border bg-background">
            <TooltipButton
                {...button}
                variant={on ? 'default' : 'ghost'}
                className={cn('size-12 rounded-full', !on && 'text-destructive')}
            />
        </div>
    );
}
