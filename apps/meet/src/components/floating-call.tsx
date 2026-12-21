// The call as Float draws it in its small window: a shared screen or up to four people, mute and Leave. Its buttons
// carry no tooltip, which would open in the call window instead.

import { Button } from '@workspace/ui/components/button';
import { cn } from '@workspace/ui/lib/utils';
import { Mic, MicOff, PhoneOff } from 'lucide-react';
import type { CallSession, CallSnapshot } from '../lib/call-session';
import { Tile, Video } from './call-tiles';

const TILES_SHOWN = 4;

export function FloatingCall({ session, call }: { session: CallSession; call: CallSnapshot }) {
    const { people } = call;
    const sharing = people.find((person) => person.screen);
    const others = people.filter((person) => !person.isMe);
    const shown = (others.length > 0 ? others : people).slice(0, TILES_SHOWN);
    const muted = people.find((person) => person.isMe)?.muted ?? true;

    return (
        <div className="flex h-dvh flex-col gap-2 bg-background p-2">
            {sharing?.screen ? (
                <Video track={sharing.screen} className="min-h-0 flex-1 rounded-lg bg-black object-contain" />
            ) : (
                <div className={cn('grid min-h-0 flex-1 auto-rows-fr gap-2', shown.length > 1 && 'grid-cols-2')}>
                    {shown.map((person) => (
                        <Tile key={person.identity} person={person} small={false} />
                    ))}
                </div>
            )}
            <div className="flex justify-center gap-2">
                <Button
                    variant="secondary"
                    size="icon-sm"
                    aria-label={muted ? 'Unmute' : 'Mute'}
                    onClick={() => session.toggleMicrophone()}
                >
                    {muted ? <MicOff className="text-destructive" /> : <Mic />}
                </Button>
                <Button variant="destructive" size="sm" onClick={() => session.leave()}>
                    <PhoneOff />
                    Leave
                </Button>
            </div>
        </div>
    );
}
