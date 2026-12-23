// The people in a call as tiles, each a camera or a face. While somebody shares a screen, that fills the room and the
// tiles move to a strip beside it. The sound isn't here: the call session plays it.

import { useRemoveFromCall } from '@workspace/lib/call';
import type { MeetingRef } from '@workspace/lib/types/call';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from '@workspace/ui/components/dropdown-menu';
import { KebabTrigger } from '@workspace/ui/components/layout/toolbar';
import { UserAvatar } from '@workspace/ui/components/user';
import { useDialogValue } from '@workspace/ui/hooks/use-dialog-value';
import { cn } from '@workspace/ui/lib/utils';
import type { Track } from 'livekit-client';
import { MicOff, UserRoundMinus } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { PersonInCall } from '../lib/call-session';

type CallTilesProps = { meeting: MeetingRef; people: readonly PersonInCall[]; ownsMeeting: boolean };

const COLUMNS = [
    'grid-cols-1',
    'grid-cols-1 sm:grid-cols-2',
    'grid-cols-2 lg:grid-cols-3',
    'grid-cols-3 lg:grid-cols-5',
];

export function CallTiles({ meeting, people, ownsMeeting }: CallTilesProps) {
    const removing = useDialogValue<PersonInCall>();
    const removeFromCall = useRemoveFromCall(meeting);
    const iAmColleague = people.some((person) => person.isMe && person.kind === 'colleague');
    const sharing = people.find((person) => person.screen);
    const columns = COLUMNS[people.length === 1 ? 0 : people.length <= 4 ? 1 : people.length <= 9 ? 2 : 3];

    const tiles = people.map((person) => {
        const mayRemove = iAmColleague && !person.isMe && (ownsMeeting || person.kind !== 'colleague');
        return (
            <Tile
                key={person.identity}
                person={person}
                small={sharing !== undefined}
                onRemove={mayRemove ? () => removing.openDialog(person) : undefined}
            />
        );
    });

    return (
        <div className={cn('flex min-h-0 flex-1 gap-3 p-3', sharing && 'max-sm:flex-col')}>
            {sharing?.screen ? (
                <>
                    <figure className="flex min-h-0 min-w-0 flex-1 flex-col gap-1">
                        <Video track={sharing.screen} className="min-h-0 flex-1 rounded-lg bg-black object-contain" />
                        <figcaption className="text-xs text-muted-foreground">
                            {sharing.isMe ? 'You share your screen' : `${sharing.name} shares their screen`}
                        </figcaption>
                    </figure>
                    <div className="flex gap-2 overflow-auto p-0.5 sm:w-44 sm:flex-col">{tiles}</div>
                </>
            ) : (
                <div className={cn('grid min-h-0 flex-1 auto-rows-fr gap-3', columns)}>{tiles}</div>
            )}
            {removing.value && (
                <ConfirmDialog
                    open={removing.open}
                    onOpenChange={removing.setOpen}
                    title={`Remove ${removing.value.name} from the call?`}
                    description="They can ask to join again."
                    confirmText="Remove"
                    destructive
                    onConfirm={() => removing.value && removeFromCall.mutateAsync(removing.value.identity)}
                />
            )}
        </div>
    );
}

// The small views have room for a few people, and show the person themselves only while nobody else is there.
export function mostlyOthers(people: readonly PersonInCall[], limit: number): PersonInCall[] {
    const others = people.filter((person) => !person.isMe);
    return (others.length > 0 ? others : people).slice(0, limit);
}

type TileProps = { person: PersonInCall; small: boolean; onRemove?: () => void };

export function Tile({ person, small, onRemove }: TileProps) {
    const { name, kind, ref, isMe, speaking, muted, camera } = person;
    return (
        <article
            aria-label={name}
            className={cn(
                'relative flex min-h-0 items-center justify-center overflow-hidden rounded-lg border bg-background',
                small && 'aspect-video w-40 shrink-0 sm:w-full',
                speaking && 'ring-2 ring-success',
            )}
        >
            {camera ? (
                <Video
                    track={camera}
                    className={cn('absolute inset-0 size-full object-cover', isMe && '-scale-x-100')}
                />
            ) : (
                <UserAvatar reference={ref} name={name} className={small ? 'size-10' : 'size-20'} />
            )}
            <p className="absolute bottom-2 left-2 flex max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-md bg-background/85 px-2 py-0.5 text-xs">
                {muted && <MicOff aria-label="Muted" className="size-3 shrink-0 text-destructive" />}
                <span className="truncate">{isMe ? `${name} (you)` : name}</span>
                {kind !== 'colleague' && <span className="text-muted-foreground">{kind}</span>}
            </p>
            {onRemove && (
                <div className="absolute top-1 right-1 rounded-md bg-background/85">
                    <DropdownMenu>
                        <KebabTrigger title={`More actions for ${name}`} />
                        <DropdownMenuContent align="end">
                            <DropdownMenuItem variant="destructive" onClick={onRemove}>
                                <UserRoundMinus />
                                Remove from call
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            )}
        </article>
    );
}

export function Video({ track, className }: { track: Track; className: string }) {
    const ref = useRef<HTMLVideoElement>(null);
    useEffect(() => {
        const element = ref.current;
        if (!element) return;
        track.attach(element);
        return () => {
            track.detach(element);
        };
    }, [track]);
    return <video ref={ref} className={className} autoPlay playsInline muted />;
}
