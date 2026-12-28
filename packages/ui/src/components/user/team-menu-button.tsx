// A dialog footer's button that picks one of the user's teams from a menu, such as Share with team in Share. Each team
// shows its picture, as in a sidebar, and a team already picked is greyed. Someone without a team sees no button.

import { useMyTeams } from '@workspace/lib/home';
import type { Reference } from '@workspace/lib/types/owner';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { Users } from 'lucide-react';
import type { ReactNode } from 'react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../dropdown-menu';
import { FooterTool } from '../form-dialog';
import { UserAvatar } from './user-avatar';

type TeamMenuButtonProps = {
    label: string;
    picked: readonly Reference[];
    onPick: (team: Reference) => void;
    // Rows above the teams, such as New chat's Personal chat.
    children?: ReactNode;
};

export function TeamMenuButton({ label, picked, onPick, children }: TeamMenuButtonProps) {
    const { data: teams = [] } = useMyTeams();
    if (teams.length === 0) return null;

    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <FooterTool icon={Users} label={label} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
                {children}
                {teams.map(({ id, name }) => {
                    const team = teamOwnerId(id);
                    return (
                        <DropdownMenuItem key={id} onClick={() => onPick(team)} disabled={picked.includes(team)}>
                            <UserAvatar reference={team} className="h-4 w-4" aria-hidden />
                            {name}
                        </DropdownMenuItem>
                    );
                })}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
