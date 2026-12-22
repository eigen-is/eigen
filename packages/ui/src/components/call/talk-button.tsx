// Talk, beside Share on a document's or a chat's bar: it opens the call window at that place. While people talk there
// it shows their faces and reads Join. A guest can join a call but not start one, so without one it hides for them.

import { useAuth, useIsGuest } from '@workspace/lib/auth';
import { isFramedInCall, openCallWindow, useLiveCallAt } from '@workspace/lib/call';
import { useCallsEnabled } from '@workspace/lib/public';
import type { DrivePathRef } from '@workspace/lib/types/drive';
import { Phone } from 'lucide-react';
import { Button } from '../button';
import { DropdownMenuItem } from '../dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '../tooltip';
import { CallFaces } from './call-faces';

type TalkProps = { place: DrivePathRef };

function useTalk({ ownerId, mountId, pathId }: DrivePathRef) {
    const { user } = useAuth();
    const isGuest = useIsGuest();
    const callsEnabled = useCallsEnabled();
    const place = { ownerId, mountId, pathId };
    const people = useLiveCallAt(place)?.people ?? [];
    if (isFramedInCall() || !callsEnabled || !user || (isGuest && people.length === 0)) return null;
    return { people, label: people.length > 0 ? 'Join' : 'Talk', open: () => openCallWindow(place) };
}

export function TalkButton({ place }: TalkProps) {
    const talk = useTalk(place);
    if (!talk) return null;
    const { people, label, open } = talk;
    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <Button variant={people.length > 0 ? 'secondary' : 'ghost'} size="sm" onClick={open}>
                    {people.length > 0 ? <CallFaces people={people} /> : <Phone />}
                    {label}
                </Button>
            </TooltipTrigger>
            <TooltipContent>Open to everyone this is shared with</TooltipContent>
        </Tooltip>
    );
}

export function TalkMenuItem({ place }: TalkProps) {
    const talk = useTalk(place);
    if (!talk) return null;
    const { people, label, open } = talk;
    return (
        <DropdownMenuItem onClick={open}>
            <Phone />
            {people.length > 0 ? `${label} the call (${people.length})` : label}
        </DropdownMenuItem>
    );
}
