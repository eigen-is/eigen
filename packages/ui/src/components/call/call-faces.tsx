// The overlapping faces of the people in a call, such as on a Talk button or the call bar. Who speaks gets a ring.

import type { CallPerson } from '@workspace/lib/types/call';
import { cn } from '../../lib/utils';
import { UserAvatar } from '../user';

const FACES_SHOWN = 4;

type CallFacesProps = {
    people: readonly (CallPerson & { speaking?: boolean })[];
    className?: string;
};

export function CallFaces({ people, className }: CallFacesProps) {
    const more = people.length - FACES_SHOWN;
    return (
        <span className="flex items-center -space-x-1.5">
            {people.slice(0, FACES_SHOWN).map(({ identity, ref, name, speaking }) => (
                <UserAvatar
                    key={identity}
                    reference={ref}
                    name={name}
                    className={cn('size-5 ring-2 ring-background', speaking && 'z-10 ring-success', className)}
                />
            ))}
            {more > 0 && <span className="pl-2.5 text-xs text-muted-foreground">+{more}</span>}
        </span>
    );
}
