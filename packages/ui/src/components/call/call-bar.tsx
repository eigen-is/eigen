// The strip AppShell shows at the foot of every page while this browser is in a call, whichever window holds it: who is
// in it and who speaks, mute, a way back to the call window, and Leave. It also says that somebody waits to come in and
// which document is shown.

import { openDocument } from '@workspace/lib/api';
import { leaveCurrentCall, openCallWindow, toggleCallMicrophone, useCurrentCall } from '@workspace/lib/call';
import type { ShownDocument } from '@workspace/lib/types/call';
import { Mic, MicOff, PhoneOff } from 'lucide-react';
import { Button } from '../button';
import { TooltipButton } from '../layout/toolbar/tooltip-button';
import { CallFaces } from './call-faces';

export function CallBar() {
    const call = useCurrentCall();
    if (!call) return null;
    const { place, title, people, muted, knocks, showing } = call;
    const speaker = people.find((person) => person.speaking);
    const [knock] = knocks;

    return (
        <section
            aria-label="Your call"
            className="flex shrink-0 items-center gap-3 border-t bg-muted/50 app-gutter-x py-1.5 text-sm"
        >
            <CallFaces people={people} />
            <p className="min-w-0 flex-1 truncate">
                <span className="font-medium">{title || 'Call'}</span>
                <span className="text-muted-foreground max-sm:hidden">
                    {speaker ? ` · ${speaker.name} is speaking` : ` · ${people.length} in the call`}
                </span>
            </p>
            {showing && <ShownNotice showing={showing} />}
            {knock && (
                <Button size="sm" onClick={() => openCallWindow(place)}>
                    {knock.name} wants to join
                </Button>
            )}
            <TooltipButton
                icon={muted ? MicOff : Mic}
                tooltipText={muted ? 'Unmute' : 'Mute'}
                className={muted ? 'text-destructive' : undefined}
                onClick={toggleCallMicrophone}
            />
            <Button variant="outline" size="sm" onClick={() => openCallWindow(place)}>
                Show call
            </Button>
            <Button variant="destructive" size="sm" onClick={leaveCurrentCall}>
                <PhoneOff />
                Leave
            </Button>
        </section>
    );
}

function ShownNotice({ showing }: { showing: ShownDocument }) {
    const { by, name, ownerId, mountId, pathId, type } = showing;
    if (!name) return <span className="truncate max-md:hidden">{by} is showing a document you can't open</span>;
    return (
        <span className="flex min-w-0 items-center gap-2 max-md:hidden">
            <span className="truncate">
                {by} is showing {name}
            </span>
            <Button
                variant="outline"
                size="sm"
                onClick={() => openDocument({ ownerId, mountId, id: pathId, type, name, mimeType: '' })}
            >
                Open
            </Button>
        </span>
    );
}
