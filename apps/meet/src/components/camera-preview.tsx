// Your own picture on "Ready to join?", as in a mirror, with your name and the buttons of your microphone and camera on
// it. Only you see it. It also says when the camera is off, or when the browser blocks one of the two.

import type { CallSession, CallSnapshot } from '../lib/call-session';
import { Video } from './call-tiles';
import { DeviceButtons } from './device-buttons';

type CameraPreviewProps = { name: string; session: CallSession; call: CallSnapshot };

export function CameraPreview({ name, session, call }: CameraPreviewProps) {
    const { microphone, camera } = call;
    const problems = [microphone.problem, camera.problem].filter((problem) => problem !== undefined);
    return (
        <section
            aria-label="Your camera"
            className="relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-lg border bg-muted"
        >
            {camera.track ? (
                <Video track={camera.track} className="absolute inset-0 size-full -scale-x-100 object-cover" />
            ) : (
                <p className="text-muted-foreground">{camera.on ? 'Camera is starting' : 'Camera is off'}</p>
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
                <DeviceButtons session={session} call={call} />
            </div>
        </section>
    );
}
