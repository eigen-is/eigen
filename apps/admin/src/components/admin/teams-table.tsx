// The list of the organization's teams on the Admin app's teams page, with the toolbar above it that
// searches the list and creates a team. A click on a row opens that team's detail. The table follows
// the users table: sortable headers, arrow keys, and columns that appear as the list grows wider.

import { formatDate } from '@workspace/lib/date';
import type { OrgTeam } from '@workspace/lib/types/admin';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { EmptyState } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { SearchBar } from '@workspace/ui/components/search-bar/search-bar';
import { UserAvatar } from '@workspace/ui/components/user';
import { useKeyboardListNavigation } from '@workspace/ui/hooks/use-keyboard-list-navigation';
import { cn } from '@workspace/ui/lib/utils';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { CreateTeamDialog } from './create-team-dialog';
import type { SortColumn } from './sort-table';
import { SortTable, SortTableRow, useSortTable } from './sort-table';

type AdminTeamsToolbarProps = {
    searchQuery: string;
    onSearchChange: (query: string) => void;
    organizationId: string;
};

export function AdminTeamsToolbar({ searchQuery, onSearchChange, organizationId }: AdminTeamsToolbarProps) {
    const [showCreateDialog, setShowCreateDialog] = useState(false);
    return (
        <div className="flex items-center justify-between w-full gap-2">
            <SearchBar
                placeholder="Search teams..."
                value={searchQuery}
                onChange={onSearchChange}
                inputClassName="h-8 bg-background"
            />
            <TooltipButton
                icon={Plus}
                tooltipText="Create team"
                className="shrink-0"
                onClick={() => setShowCreateDialog(true)}
            />
            <CreateTeamDialog
                open={showCreateDialog}
                onOpenChange={setShowCreateDialog}
                organizationId={organizationId}
            />
        </div>
    );
}

const gridCols = cn('grid-cols-[minmax(0,1fr)]', '@[420px]:grid-cols-[minmax(0,1fr)_110px]');
const createdVisibility = 'hidden @[420px]:flex';

const COLUMNS: SortColumn<OrgTeam>[] = [
    { label: 'Name', dir: 'asc', value: (team) => team.name, className: 'flex' },
    { label: 'Created', dir: 'desc', value: (team) => team.createdAt.getTime(), className: createdVisibility },
];
const searchFieldsOf = (team: OrgTeam) => [team.name];

type AdminTeamsTableProps = {
    teams: OrgTeam[];
    searchQuery: string;
    activeTeamId?: string;
    onRowClick: (teamId: string) => void;
};

export function AdminTeamsTable({ teams, searchQuery, activeTeamId, onRowClick }: AdminTeamsTableProps) {
    const table = useSortTable(teams, COLUMNS, searchQuery, searchFieldsOf);
    const { selectedIndex, handleKeyDown } = useKeyboardListNavigation({
        ...table.list,
        activeId: activeTeamId,
        getId: (team) => team.id,
        onSelect: onRowClick,
    });

    if (table.list.items.length === 0) {
        return <EmptyState message={searchQuery ? 'No teams match your search.' : 'No teams yet.'} />;
    }

    return (
        <SortTable table={table} gridCols={gridCols} onKeyDown={handleKeyDown}>
            {table.list.items.map((team, index) => (
                <SortTableRow
                    key={team.id}
                    index={index}
                    active={activeTeamId === team.id}
                    cursor={selectedIndex === index}
                    onClick={() => onRowClick(team.id)}
                    className={gridCols}
                >
                    <div className="flex min-w-0 items-center gap-3 py-2 pr-2">
                        <UserAvatar reference={teamOwnerId(team.id)} size="sm" />
                        <div className="truncate font-medium text-foreground">{team.name}</div>
                    </div>
                    <div className={cn('items-center text-muted-foreground pr-2', createdVisibility)}>
                        {formatDate(team.createdAt)}
                    </div>
                </SortTableRow>
            ))}
        </SortTable>
    );
}
