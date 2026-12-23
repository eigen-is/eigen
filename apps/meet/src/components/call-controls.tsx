// The buttons at the foot of a call, in its center: microphone with a live level, camera, share, more and Leave.

import { callUrl } from '@workspace/lib/call';
import { copyToClipboard } from '@workspace/lib/clipboard';
import type { MeetingRef } from '@workspace/lib/types/call';
import { Button } from '@workspace/ui/components/button';
import {
    ChoiceMenuItems,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import type { LocalAudioTrack } from 'livekit-client';
import { createAudioAnalyser, Room } from 'livekit-client';
import {
    EllipsisVertical,
    FileText,
    FileX,
    Link,
    Mic,
    MicOff,
    MonitorUp,
    MonitorX,
    PanelRight,
    PhoneOff,
    PictureInPicture,
    PictureInPicture2,
    ScreenShare,
    Users,
    Video,
    VideoOff,
} from 'lucide-react';
import { Fragment, useEffect, useRef, useState } from 'react';
import type { CallSession, CallSnapshot } from '../lib/call-session';
import type { Float } from '../lib/use-float';
import type { PeopleView } from './people-panel';
import { FLOATING } from './people-panel';

export type ShareControls = { document?: () => void; stopDocument?: () => void };

type CallControlsProps = {
    meeting: MeetingRef;
    session: CallSession;
    call: CallSnapshot;
    float: Float | null;
    share: ShareControls;
    // Only while a document is open, which the people float over or sit beside.
    people?: { view: PeopleView; onChange: (view: PeopleView) => void };
    onCloseDocument?: () => void;
};

const BUTTON = 'size-10 rounded-full';

export function CallControls({ meeting, session, call, float, share, people, onCloseDocument }: CallControlsProps) {
    const me = call.people.find((person) => person.isMe);
    const muted = me?.muted ?? true;

    return (
        <footer className="grid h-14 shrink-0 grid-cols-[1fr_auto_1fr] items-center border-t bg-background px-3">
            <span />
            <div className="flex items-center gap-2">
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
                <ShareMenu session={session} sharingScreen={me?.screen !== undefined} share={share} />
                <MoreMenu
                    meeting={meeting}
                    session={session}
                    float={float}
                    people={people}
                    onCloseDocument={onCloseDocument}
                />
                <Button
                    variant="destructive"
                    className="h-10 w-14 rounded-full"
                    aria-label="Leave"
                    onClick={() => session.leave()}
                >
                    <PhoneOff />
                </Button>
            </div>
            <p className="flex items-center justify-end gap-1.5 text-sm text-muted-foreground">
                <Users className="size-4" aria-label="People in the call" />
                {call.people.length}
            </p>
        </footer>
    );
}

type ShareMenuProps = { session: CallSession; sharingScreen: boolean; share: ShareControls };

function ShareMenu({ session, sharingScreen, share }: ShareMenuProps) {
    const active = sharingScreen || share.stopDocument !== undefined;
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button variant={active ? 'default' : 'ghost'} size="icon" className={BUTTON} aria-label="Share">
                    <MonitorUp />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top">
                {share.document && (
                    <DropdownMenuItem onClick={share.document}>
                        <FileText />
                        Share a document
                    </DropdownMenuItem>
                )}
                {share.stopDocument && (
                    <DropdownMenuItem onClick={share.stopDocument}>
                        <FileX />
                        Stop sharing the document
                    </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => session.toggleScreen()}>
                    {sharingScreen ? <MonitorX /> : <ScreenShare />}
                    {sharingScreen ? 'Stop sharing your screen' : 'Share your screen'}
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

const KINDS: { kind: MediaDeviceKind; label: string }[] = [
    { kind: 'audioinput', label: 'Microphone' },
    { kind: 'videoinput', label: 'Camera' },
    { kind: 'audiooutput', label: 'Speaker' },
];

type MoreMenuProps = Pick<CallControlsProps, 'meeting' | 'session' | 'float' | 'people' | 'onCloseDocument'>;

function MoreMenu({ meeting, session, float, people, onCloseDocument }: MoreMenuProps) {
    const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
    // Read as the menu opens, since a headset may have been plugged in.
    const read = async (open: boolean) => {
        // Without asking for a permission, which the call itself does.
        if (open) setDevices(await Room.getLocalDevices(undefined, false));
    };
    const floats = people?.view.kind === 'floating';

    return (
        <DropdownMenu onOpenChange={read}>
            <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className={BUTTON} aria-label="More">
                    <EllipsisVertical />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" className="max-w-80">
                {people && (
                    <DropdownMenuItem
                        onClick={() => people.onChange(floats ? { kind: 'sidebar', right: true } : FLOATING)}
                    >
                        {floats ? <PanelRight /> : <PictureInPicture />}
                        {floats ? 'People in the sidebar' : 'People floating'}
                    </DropdownMenuItem>
                )}
                {onCloseDocument && (
                    <DropdownMenuItem onClick={onCloseDocument}>
                        <Users />
                        Back to the people
                    </DropdownMenuItem>
                )}
                {float && (
                    <DropdownMenuItem onClick={float.toggle}>
                        <PictureInPicture2 />
                        Float above other programs
                    </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => copyToClipboard(callUrl(meeting), 'Link copied')}>
                    <Link />
                    Copy link
                </DropdownMenuItem>
                {KINDS.map(({ kind, label }) => {
                    const found = devices.filter((device) => device.kind === kind && device.deviceId);
                    if (found.length === 0) return null;
                    return (
                        <Fragment key={kind}>
                            <DropdownMenuSeparator />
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
