// The pictures in the top bar of the people who are in the open document with you. A click on one follows that person,
// whose picture then has a ring in Eigen's pink, and a second click stops it. More than a few go behind "+2", which
// opens a list of everyone; a phone shows one picture with a count, of whom you follow if anyone, which opens the same
// list. The top bar draws it, and the open editor hands over the people and the click through the layout.

import { eigenColor } from '@workspace/lib/constants/colors';
import { usePerson } from '@workspace/lib/public';
import type { Reference } from '@workspace/lib/types/owner';
import { parseReference } from '@workspace/lib/types/owner';
import { colorSquareSvg } from '@workspace/lib/types/public';
import { cn } from '@workspace/ui/lib/utils';
import { useRef } from 'react';
import { focusOrigin, returnFocusTo } from '../../hooks/use-focus-return';
import { Button } from '../button';
import { CountBadge } from '../count-badge';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuTrigger,
} from '../dropdown-menu';
import { useLayout } from '../layout/app/layout-context';
import { Tooltip, TooltipContent, TooltipTrigger } from '../tooltip';
import { AvatarStack } from '../user/avatar-stack';
import { UserAvatar } from '../user/user-avatar';
import { UserItem } from '../user/user-item';
import { FOLLOW_UI } from './own-input';
import type { DocumentPerson } from './use-document-people';

const MAX_PICTURES = 3;

export function PeopleRow() {
    const { documentPeople, isMobile } = useLayout();
    const people = documentPeople?.people ?? [];
    if (people.length === 0) return null;

    const shown = isMobile ? [] : people.slice(0, MAX_PICTURES);
    return (
        <div className={cn('flex items-center gap-1', !isMobile && 'mr-2')}>
            {shown.length > 0 && (
                <AvatarStack className="pointer-coarse:space-x-1">
                    {shown.map((person) => (
                        <PersonPicture key={person.userId} person={person} />
                    ))}
                </AvatarStack>
            )}
            {people.length > shown.length && <PeopleList people={people} hidden={people.length - shown.length} />}
        </div>
    );
}

function PersonPicture({ person }: { person: DocumentPerson }) {
    const { followed, toggleFollow } = useFollowed(person);
    const name = usePersonName(person);
    return (
        <Tooltip>
            <TooltipTrigger
                {...FOLLOW_UI}
                aria-label={`Follow ${name}`}
                aria-pressed={followed}
                className={cn(
                    'cursor-pointer rounded-full pointer-coarse:p-1',
                    // Past the ring of the picture itself, and over the pictures beside it.
                    'focus-visible:z-1 focus-visible:outline-3 focus-visible:outline-offset-3 focus-visible:outline-ring/50',
                )}
                // The focus stays in the document, or Space would press the picture again.
                onMouseDown={(event) => event.preventDefault()}
                onClick={toggleFollow}
            >
                <PersonAvatar person={person} followed={followed} />
            </TooltipTrigger>
            <TooltipContent>{followed ? `Stop following ${name}` : `Follow ${name}`}</TooltipContent>
        </Tooltip>
    );
}

function PeopleList({ people, hidden }: { people: readonly DocumentPerson[]; hidden: number }) {
    const { documentPeople, isMobile } = useLayout();
    const followed = documentPeople?.followed;
    const origin = useRef<ReturnType<typeof focusOrigin> | null>(null);
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button
                    {...FOLLOW_UI}
                    variant="ghost"
                    size="sm"
                    aria-label={`${people.length} in this document`}
                    className="relative h-8 min-w-8 rounded-full px-1 text-xs text-[var(--topbar-icon)] hover:bg-[var(--topbar-icon-hover-bg)] hover:text-[var(--topbar-icon-hover-fg)]"
                    onPointerDown={() => {
                        origin.current = focusOrigin();
                    }}
                >
                    {isMobile ? <PersonAvatar person={followed ?? people[0]} followed={!!followed} /> : `+${hidden}`}
                    {isMobile && people.length > 1 && (
                        <CountBadge count={people.length} className="bg-foreground text-background" />
                    )}
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
                {...FOLLOW_UI}
                align="end"
                className="w-72 max-w-[calc(100vw-1rem)]"
                // Opened with the mouse, it gives the focus back to the document, as a click on a picture does.
                onCloseAutoFocus={(event) => {
                    if (!origin.current) return;
                    event.preventDefault();
                    returnFocusTo(origin.current.target, origin.current.ring);
                    origin.current = null;
                }}
            >
                <DropdownMenuLabel>In this document</DropdownMenuLabel>
                {people.map((person) => (
                    <PersonRow key={person.userId} person={person} />
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

function PersonRow({ person }: { person: DocumentPerson }) {
    const { followed, toggleFollow } = useFollowed(person);
    const { reference, isGuest } = usePersonAccount(person);
    const name = usePersonName(person);
    return (
        <DropdownMenuItem onClick={toggleFollow}>
            <UserItem
                reference={isGuest ? undefined : reference}
                name={name}
                avatar={colorPicture(person)}
                className="flex-1"
            />
            <span className="text-xs text-muted-foreground">{followed ? 'Stop following' : 'Follow'}</span>
        </DropdownMenuItem>
    );
}

function useFollowed(person: DocumentPerson): { followed: boolean; toggleFollow: () => void } {
    const { documentPeople } = useLayout();
    const followed = documentPeople?.followed?.userId === person.userId;
    return { followed, toggleFollow: () => documentPeople?.follow(followed ? null : person) };
}

function PersonAvatar({ person, followed = false }: { person: DocumentPerson; followed?: boolean }) {
    const { reference, isGuest } = usePersonAccount(person);
    return (
        <UserAvatar
            reference={isGuest ? undefined : reference}
            avatar={colorPicture(person)}
            size="sm"
            // As wide as the ring between two pictures, so nothing moves when you follow someone.
            className={cn(followed && 'ring-1 ring-(--follow-color) ring-offset-1 ring-offset-background')}
            style={{ '--follow-color': eigenColor('pink', 500) }}
        />
    );
}

// Stands in for a photo, in the color of the person's cursor.
function colorPicture({ color }: DocumentPerson): string {
    return `data:image/svg+xml,${encodeURIComponent(colorSquareSvg(color))}`;
}

export function usePersonName(person: DocumentPerson): string {
    const { displayName, isGuest } = usePersonAccount(person);
    return (isGuest ? person.name : displayName) || 'Someone';
}

// The lookup names a member. It answers nobody for a guest, whose own name and color stand in, since a guest has no
// photo either.
function usePersonAccount({ userId }: DocumentPerson): {
    reference: Reference | undefined;
    displayName: string;
    isGuest: boolean;
} {
    const reference = parseReference(userId)?.ref;
    const { kind, displayName } = usePerson(reference);
    return { reference, displayName, isGuest: kind === 'nobody' };
}
