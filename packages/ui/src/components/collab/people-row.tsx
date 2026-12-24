// The pictures in the top bar of the people who are in the open document with you, each with a ring in the color of
// their cursor. More than a few go behind "+2", which opens a list of everyone; a phone shows one picture with a count,
// which opens the same list. The top bar draws it, and the open editor hands the people over through the layout.

import { usePerson } from '@workspace/lib/public';
import { parseReference } from '@workspace/lib/types/owner';
import { colorSquareSvg } from '@workspace/lib/types/public';
import type { ReactNode } from 'react';
import { Button } from '../button';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuTrigger,
} from '../dropdown-menu';
import { useLayout } from '../layout/app/layout-context';
import { Tooltip, TooltipContent, TooltipTrigger } from '../tooltip';
import { UserAvatar } from '../user/user-avatar';
import type { DocumentPerson } from './use-document-people';

const MAX_PICTURES = 3;

export function PeopleRow() {
    const { documentPeople: people, isMobile } = useLayout();
    if (people.length === 0) return null;

    const shown = isMobile ? [] : people.slice(0, MAX_PICTURES);
    return (
        <div className="mr-2 flex items-center gap-1">
            {shown.length > 0 && (
                <div className="flex -space-x-1">
                    {shown.map((person) => (
                        <PersonPicture key={person.userId} person={person} />
                    ))}
                </div>
            )}
            {people.length > shown.length && <PeopleList people={people} hidden={people.length - shown.length} />}
        </div>
    );
}

function PersonPicture({ person }: { person: DocumentPerson }) {
    const { name, picture } = useShownPerson(person);
    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <span className="rounded-full">{picture}</span>
            </TooltipTrigger>
            <TooltipContent>{name} is in this document</TooltipContent>
        </Tooltip>
    );
}

function PeopleList({ people, hidden }: { people: readonly DocumentPerson[]; hidden: number }) {
    const { isMobile } = useLayout();
    const { picture } = useShownPerson(people[0]);
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`${people.length} in this document`}
                    className="h-8 min-w-8 rounded-full px-1 text-xs text-[var(--topbar-icon)] hover:bg-[var(--topbar-icon-hover-bg)] hover:text-[var(--topbar-icon-hover-fg)]"
                >
                    {isMobile ? picture : `+${hidden}`}
                    {isMobile && people.length > 1 && people.length}
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                <DropdownMenuLabel>In this document</DropdownMenuLabel>
                {people.map((person) => (
                    <PersonRow key={person.userId} person={person} />
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

function PersonRow({ person }: { person: DocumentPerson }) {
    const { name, picture } = useShownPerson(person);
    return (
        <DropdownMenuItem>
            {picture}
            {name}
        </DropdownMenuItem>
    );
}

// The lookup names a member. It answers nobody for a guest, whose own name and color stand in, since a guest has no
// photo either.
function useShownPerson({ userId, name, color }: DocumentPerson): { name: string; picture: ReactNode } {
    const reference = parseReference(userId)?.ref;
    const { kind, displayName } = usePerson(reference);
    const isGuest = kind === 'nobody';
    return {
        name: (isGuest ? name : displayName) || 'Someone',
        picture: (
            <UserAvatar
                reference={isGuest ? undefined : reference}
                avatar={`data:image/svg+xml,${encodeURIComponent(colorSquareSvg(color))}`}
                size="sm"
                className="ring-2 ring-(--peer-color)"
                style={{ '--peer-color': color }}
            />
        ),
    };
}
