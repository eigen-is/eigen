// The buttons at the foot of a call: microphone with a live level, camera, screen, a document to show, the devices, the
// link, Float and Leave.

import { useAuth, useIsGuest } from '@workspace/lib/auth';
import { callUrl, showInCall } from '@workspace/lib/call';
import { copyToClipboard } from '@workspace/lib/clipboard';
import type { CallPlace } from '@workspace/lib/types/call';
import { isDocumentType } from '@workspace/lib/types/drive';
import { Button } from '@workspace/ui/components/button';
import { DriveFilePicker } from '@workspace/ui/components/drive/drive-file-picker';
import {
    ChoiceMenuItems,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import type { LocalAudioTrack } from 'livekit-client';
import { createAudioAnalyser, Room } from 'livekit-client';
import {
    FileText,
    Link,
    Mic,
    MicOff,
    MonitorUp,
    PhoneOff,
    PictureInPicture2,
    Settings2,
    Video,
    VideoOff,
} from 'lucide-react';
import { Fragment, useEffect, useRef, useState } from 'react';
import type { CallSession, CallSnapshot } from '../lib/call-session';
import type { Float } from '../lib/use-float';

type CallControlsProps = {
    place: CallPlace;
    title: string;
    session: CallSession;
    call: CallSnapshot;
    float: Float | null;
};

const BUTTON = 'size-10 rounded-full';

export function CallControls({ place, title, session, call, float }: CallControlsProps) {
    const { user } = useAuth();
    const [showOpen, setShowOpen] = useState(false);
    const isGuest = useIsGuest();
    const me = call.people.find((person) => person.isMe);
    const muted = me?.muted ?? true;

    return (
        <footer className="flex items-center gap-2 border-t bg-background px-3 py-2">
            <p className="min-w-0 flex-1 truncate text-sm font-medium">{title || 'Call'}</p>
            <div className="relative">
                <TooltipButton
                    icon={muted ? MicOff : Mic}
                    tooltipText={muted ? 'Unmute' : 'Mute'}
                    variant={muted ? 'ghost' : 'default'}
                    className={BUTTON}
                    onClick={() => session.toggleMicrophone()}
                />
                {call.microphone && !muted && <Level track={call.microphone} />}
            </div>
            <TooltipButton
                icon={me?.camera ? Video : VideoOff}
                tooltipText={me?.camera ? 'Turn camera off' : 'Turn camera on'}
                variant={me?.camera ? 'default' : 'ghost'}
                className={BUTTON}
                onClick={() => session.toggleCamera()}
            />
            <TooltipButton
                icon={MonitorUp}
                tooltipText={me?.screen ? 'Stop sharing your screen' : 'Share your screen'}
                variant={me?.screen ? 'default' : 'ghost'}
                className={BUTTON}
                onClick={() => session.toggleScreen()}
            />
            {user && !isGuest && (
                <>
                    <TooltipButton
                        icon={FileText}
                        tooltipText="Show a document"
                        className={BUTTON}
                        onClick={() => setShowOpen(true)}
                    />
                    <DriveFilePicker
                        open={showOpen}
                        onOpenChange={setShowOpen}
                        title="Show a document"
                        canPick={(path) => isDocumentType(path.type)}
                        submitLabel="Show"
                        onSelect={([path]) => {
                            if (!path) return;
                            const { ownerId, mountId, id: pathId } = path;
                            void showInCall(place, { ownerId, mountId, pathId });
                        }}
                    />
                </>
            )}
            {float && (
                <TooltipButton
                    icon={PictureInPicture2}
                    tooltipText="Float"
                    active={float.body !== null}
                    className={BUTTON}
                    onClick={float.toggle}
                />
            )}
            <DeviceMenu session={session} />
            <TooltipButton
                icon={Link}
                tooltipText="Copy link"
                className={BUTTON}
                onClick={() => copyToClipboard(callUrl(place), 'Link copied')}
            />
            <Button variant="destructive" className="rounded-full" onClick={() => session.leave()}>
                <PhoneOff />
                Leave
            </Button>
        </footer>
    );
}

const KINDS: { kind: MediaDeviceKind; label: string }[] = [
    { kind: 'audioinput', label: 'Microphone' },
    { kind: 'videoinput', label: 'Camera' },
    { kind: 'audiooutput', label: 'Speaker' },
];

function DeviceMenu({ session }: { session: CallSession }) {
    const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
    // Read as the menu opens, since a headset may have been plugged in.
    const read = async (open: boolean) => {
        // Without asking for a permission, which the call itself does.
        if (open) setDevices(await Room.getLocalDevices(undefined, false));
    };

    return (
        <DropdownMenu onOpenChange={read}>
            <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className={BUTTON} aria-label="Devices">
                    <Settings2 />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-w-80">
                {KINDS.map(({ kind, label }, i) => {
                    const found = devices.filter((device) => device.kind === kind && device.deviceId);
                    if (found.length === 0) return null;
                    return (
                        <Fragment key={kind}>
                            {i > 0 && <DropdownMenuSeparator />}
                            <DropdownMenuLabel>{label}</DropdownMenuLabel>
                            <ChoiceMenuItems
                                value={session.activeDevice(kind) ?? 'default'}
                                options={found.map((device) => ({ value: device.deviceId, label: device.label }))}
                                onChange={(id) => session.pickDevice(kind, id)}
                            />
                        </Fragment>
                    );
                })}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

// The bar under the microphone moves with your voice, so "can you hear me?" has an answer on screen. It writes the DOM
// itself, since a render per frame would be wasteful.
function Level({ track }: { track: LocalAudioTrack }) {
    const ref = useRef<HTMLSpanElement>(null);
    useEffect(() => {
        const { calculateVolume, cleanup } = createAudioAnalyser(track);
        const timer = setInterval(() => {
            ref.current?.style.setProperty('width', `${Math.min(100, Math.round(calculateVolume() * 200))}%`);
        }, 100);
        return () => {
            clearInterval(timer);
            void cleanup();
        };
    }, [track]);
    return (
        <span aria-hidden="true" className="absolute -bottom-1 left-1/2 h-1 w-8 -translate-x-1/2 rounded-full bg-muted">
            <span ref={ref} data-testid="mic-level" className="block h-full w-0 rounded-full bg-success" />
        </span>
    );
}
