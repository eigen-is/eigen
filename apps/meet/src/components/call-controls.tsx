// The foot of a call: the time and the meeting's title at the left, the buttons in the center, such as the microphone,
// Share and Leave, and the number of people at the right. The call itself draws it, below the
// people or the document they share.

import { callUrl } from '@workspace/lib/call';
import { copyToClipboard } from '@workspace/lib/clipboard';
import { formatTime } from '@workspace/lib/date';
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
import { Tooltip, TooltipContent, TooltipTrigger } from '@workspace/ui/components/tooltip';
import { useNow } from '@workspace/ui/hooks/use-now';
import type { LucideIcon } from 'lucide-react';
import {
    EllipsisVertical,
    FileText,
    FileX,
    Link,
    MonitorUp,
    MonitorX,
    PanelRight,
    PhoneOff,
    PictureInPicture,
    PictureInPicture2,
    ScreenShare,
    Users,
} from 'lucide-react';
import { Fragment } from 'react';
import type { CallSession, CallSnapshot } from '../lib/call-session';
import { useCallDevices } from '../lib/use-call-devices';
import type { Float } from '../lib/use-float';
import { DeviceButtons } from './device-buttons';
import type { PeopleView } from './people-panel';
import { FLOATING } from './people-panel';

export type ShareControls = { document?: () => void; stopDocument?: () => void };

type CallControlsProps = {
    meeting: MeetingRef;
    title: string;
    session: CallSession;
    call: CallSnapshot;
    float: Float | null;
    share: ShareControls;
    // Only while a document is open, which the people float over or sit beside.
    people?: { view: PeopleView; onChange: (view: PeopleView) => void };
    onCloseDocument?: () => void;
};

export function CallControls({
    meeting,
    title,
    session,
    call,
    float,
    share,
    people,
    onCloseDocument,
}: CallControlsProps) {
    const now = useNow();
    const me = call.people.find((person) => person.isMe);

    return (
        <footer className="grid h-14 shrink-0 grid-cols-[1fr_auto_1fr] items-center border-t bg-background app-gutter-x">
            <p className="truncate pr-3 text-sm">
                {formatTime(now)}
                {title && <span className="max-sm:hidden"> | {title}</span>}
            </p>
            <div className="flex items-center gap-2">
                <DeviceButtons session={session} call={call} />
                <ShareMenu session={session} sharingScreen={me?.screen !== undefined} share={share} />
                <MoreMenu
                    meeting={meeting}
                    session={session}
                    call={call}
                    float={float}
                    people={people}
                    onCloseDocument={onCloseDocument}
                />
                <Tooltip>
                    <TooltipTrigger asChild>
                        <Button variant="destructive" onClick={() => session.leave()}>
                            <PhoneOff />
                            <span className="max-sm:sr-only">Leave</span>
                        </Button>
                    </TooltipTrigger>
                    <TooltipContent>Leave the call</TooltipContent>
                </Tooltip>
            </div>
            <p className="flex items-center justify-end gap-1.5 text-sm text-muted-foreground">
                <Users className="size-4" aria-label="People in the call" />
                {call.people.length}
            </p>
        </footer>
    );
}

function MenuButton({ icon: Icon, label, active }: { icon: LucideIcon; label: string; active?: boolean }) {
    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                    <Button variant={active ? 'secondary' : 'ghost'} size="icon" aria-label={label}>
                        <Icon />
                    </Button>
                </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>{label}</TooltipContent>
        </Tooltip>
    );
}

type ShareMenuProps = { session: CallSession; sharingScreen: boolean; share: ShareControls };

function ShareMenu({ session, sharingScreen, share }: ShareMenuProps) {
    const active = sharingScreen || share.stopDocument !== undefined;
    return (
        <DropdownMenu>
            <MenuButton icon={MonitorUp} label="Share" active={active} />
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

type MoreMenuProps = Pick<CallControlsProps, 'meeting' | 'session' | 'call' | 'float' | 'people' | 'onCloseDocument'>;

function MoreMenu({ meeting, session, call, float, people, onCloseDocument }: MoreMenuProps) {
    const devices = useCallDevices(session, call);
    const floats = people?.view.kind === 'floating';

    return (
        <DropdownMenu>
            <MenuButton icon={EllipsisVertical} label="More" />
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
                {devices
                    .filter(({ options }) => options.length > 0)
                    .map(({ label, used, options, pick }) => (
                        <Fragment key={label}>
                            <DropdownMenuSeparator />
                            <DropdownMenuLabel>{label}</DropdownMenuLabel>
                            <ChoiceMenuItems value={used} options={options} onChange={pick} />
                        </Fragment>
                    ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
