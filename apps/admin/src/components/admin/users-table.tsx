// The list of accounts on the Admin app's users and guests pages, with the toolbar above it that
// searches the list, creates a user and allows SSO for every member who may use it. A click on a row opens
// that account's detail, as the arrow keys do; a Shift- or Cmd-click selects several users, and the context menu
// on the selection adds them to a team. Columns appear as the list grows wider, so a narrow list beside an open detail keeps
// only the name.

import { formatDate, formatTimeAgo } from '@workspace/lib/date';
import { formatFileSize } from '@workspace/lib/format';
import type { AdminUserRow, OrgRole } from '@workspace/lib/types/admin';
import { referenceOf } from '@workspace/lib/types/owner';
import type { HomeSizeResponse } from '@workspace/lib/types/settings';
import { Badge } from '@workspace/ui/components/badge';
import { ContextMenuAnchor } from '@workspace/ui/components/context-menu';
import { DropdownMenuItem } from '@workspace/ui/components/dropdown-menu';
import { EmptyState } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { SearchBar } from '@workspace/ui/components/search-bar/search-bar';
import { UserAvatar } from '@workspace/ui/components/user';
import { useDialogValue } from '@workspace/ui/hooks/use-dialog-value';
import { useKeyboardListNavigation } from '@workspace/ui/hooks/use-keyboard-list-navigation';
import { useListSelection } from '@workspace/ui/hooks/use-list-selection';
import { useLongPress } from '@workspace/ui/hooks/use-long-press';
import { useSelectableContextMenu } from '@workspace/ui/hooks/use-selectable-context-menu';
import { cn } from '@workspace/ui/lib/utils';
import { Building2, Check, Plus, UsersRound } from 'lucide-react';
import { useMemo, useState } from 'react';
import { AddToTeamDialog } from './add-to-team-dialog';
import { AllowSsoDialog } from './allow-sso-dialog';
import { CreateUserDialog } from './create-user-dialog';
import { ROLE_LABELS } from './role-select';
import type { SortColumn } from './sort-table';
import { SortTable, SortTableRow, useSortTable } from './sort-table';

const roleBadgeVariant: Record<OrgRole, 'default' | 'secondary' | 'outline'> = {
    owner: 'default',
    admin: 'secondary',
    member: 'outline',
};

type AdminUsersToolbarProps = {
    searchQuery: string;
    onSearchChange: (query: string) => void;
    // A guest account comes from its own code sign-in, so the guests page has nothing to create.
    guests?: boolean;
    users: readonly AdminUserRow[];
};

export function AdminUsersToolbar({ searchQuery, onSearchChange, guests, users }: AdminUsersToolbarProps) {
    const [showCreateDialog, setShowCreateDialog] = useState(false);
    const [showAllowSso, setShowAllowSso] = useState(false);
    const eligible = users.filter((u) => u.sso === 'eligible');
    return (
        <div className="flex items-center justify-between w-full gap-2">
            <SearchBar
                placeholder={guests ? 'Search guests...' : 'Search users...'}
                value={searchQuery}
                onChange={onSearchChange}
                inputClassName="h-8 bg-background"
            />
            {!guests && (
                <>
                    <TooltipButton
                        icon={Plus}
                        tooltipText="Create user"
                        className="shrink-0"
                        onClick={() => setShowCreateDialog(true)}
                    />
                    <CreateUserDialog open={showCreateDialog} onOpenChange={setShowCreateDialog} />
                </>
            )}
            {eligible.length > 0 && (
                <>
                    <TooltipButton
                        icon={Building2}
                        tooltipText="Allow SSO for everyone"
                        className="shrink-0"
                        onClick={() => setShowAllowSso(true)}
                    />
                    <AllowSsoDialog open={showAllowSso} onOpenChange={setShowAllowSso} members={eligible} />
                </>
            )}
        </div>
    );
}

// Whole class names, so Tailwind's JIT sees each one. A hidden cell takes no track, so the tracks at each width line
// up with the cells visible there. The 2FA cell follows Role in the row but appears at 650px, after Email, so from then
// on its track is the third.
const gridCols = cn(
    'grid-cols-[minmax(0,1fr)]',
    '@[420px]:grid-cols-[minmax(0,1fr)_120px]',
    '@[550px]:grid-cols-[minmax(0,1.5fr)_120px_minmax(0,1.5fr)]',
    '@[650px]:grid-cols-[minmax(0,1.5fr)_120px_60px_minmax(0,1.5fr)]',
    '@[750px]:grid-cols-[minmax(0,1.5fr)_120px_60px_minmax(0,1.5fr)_110px]',
    '@[850px]:grid-cols-[minmax(0,1.5fr)_120px_60px_minmax(0,1.5fr)_110px_minmax(0,1fr)]',
    '@[950px]:grid-cols-[minmax(0,1.5fr)_120px_60px_minmax(0,1.5fr)_110px_minmax(0,1fr)_110px]',
    '@[1050px]:grid-cols-[minmax(0,1.5fr)_120px_60px_minmax(0,1.5fr)_110px_minmax(0,1fr)_110px_110px]',
);

// Per-column visibility, shared by header and body cells so they collapse together. Name is
// always visible; the rest appear at the width their track is added above.
const COL_VISIBILITY = {
    role: 'hidden @[420px]:flex',
    email: 'hidden @[550px]:flex',
    twoFactor: 'hidden @[650px]:flex',
    disk: 'hidden @[750px]:flex',
    teams: 'hidden @[850px]:flex',
    lastActive: 'hidden @[950px]:flex',
    joined: 'hidden @[1050px]:flex',
};

// A guest has no role, 2FA, teams or storage of its own, so the guests page keeps name, email and last active.
const guestGridCols = cn(
    'grid-cols-[minmax(0,1fr)]',
    '@[550px]:grid-cols-[minmax(0,1.5fr)_minmax(0,1.5fr)]',
    '@[850px]:grid-cols-[minmax(0,1.5fr)_minmax(0,1.5fr)_110px]',
);
const GUEST_COL_VISIBILITY: typeof COL_VISIBILITY = {
    ...COL_VISIBILITY,
    role: 'hidden',
    twoFactor: 'hidden',
    disk: 'hidden',
    teams: 'hidden',
    lastActive: 'hidden @[850px]:flex',
    joined: 'hidden',
};

// The Teams column's text, which its sort compares too.
const teamNames = (u: AdminUserRow) => u.teams.map((t) => t.name).join(', ');

// Ascending puts everyone without 2FA together on top, the list to work through before requiring it.
const TWO_FACTOR_ORDER: Record<AdminUserRow['twoFactor'], number> = { off: 0, sso: 1, on: 2 };

const TWO_FACTOR_SPOKEN: Record<AdminUserRow['twoFactor'], string> = {
    on: '2FA on',
    off: '2FA off',
    sso: '2FA through SSO',
};

const searchFieldsOf = (u: AdminUserRow) => [u.name, u.email];

function columnsOf(
    visibility: typeof COL_VISIBILITY,
    usage: Record<string, HomeSizeResponse> = {},
): SortColumn<AdminUserRow>[] {
    return [
        { label: 'Name', dir: 'asc', value: (u) => u.name, className: 'flex' },
        { label: 'Role', dir: 'asc', value: (u) => u.role ?? '', className: visibility.role },
        {
            label: '2FA',
            tooltip: '2FA for password sign-in',
            dir: 'asc',
            value: (u) => TWO_FACTOR_ORDER[u.twoFactor],
            className: visibility.twoFactor,
        },
        { label: 'Email', dir: 'asc', value: (u) => u.email, className: visibility.email },
        { label: 'Disk', dir: 'desc', value: (u) => usage[u.id]?.total.used ?? 0, className: visibility.disk },
        { label: 'Teams', dir: 'asc', value: teamNames, className: visibility.teams },
        {
            label: 'Last active',
            dir: 'desc',
            value: (u) => u.lastActiveAt?.getTime() ?? 0,
            className: visibility.lastActive,
        },
        { label: 'Joined', dir: 'desc', value: (u) => u.createdAt.getTime(), className: visibility.joined },
    ];
}

type AdminUsersTableProps = {
    users: readonly AdminUserRow[];
    usage?: Record<string, HomeSizeResponse>;
    searchQuery: string;
    activeUserId?: string;
    onRowClick: (userId: string) => void;
    guests?: boolean;
};

export function AdminUsersTable({ users, usage, searchQuery, activeUserId, onRowClick, guests }: AdminUsersTableProps) {
    const picker = useDialogValue<readonly AdminUserRow[]>();
    const grid = guests ? guestGridCols : gridCols;
    const visibility = guests ? GUEST_COL_VISIBILITY : COL_VISIBILITY;

    const columns = useMemo(() => columnsOf(visibility, usage), [visibility, usage]);
    const table = useSortTable(users, columns, searchQuery, searchFieldsOf);

    // Only org members can join a team. A guest or an orphan without a member row still shows, but takes no part in
    // the selection or its menu.
    const isSelectable = (u: AdminUserRow) => !guests && u.role !== null;
    const selection = useListSelection({
        items: table.list.items.filter(isSelectable),
        getId: (u) => u.id,
        openId: activeUserId,
    });
    const { contextMenu, handleContextMenu, openAt, openBelow } = useSelectableContextMenu({
        selection,
        getId: (u) => u.id,
    });
    const longPress = useLongPress(openAt);
    const { selectedIndex, handleKeyDown } = useKeyboardListNavigation({
        ...table.list,
        activeId: activeUserId,
        getId: (u) => u.id,
        onSelect: onRowClick,
        selection,
        onMenu: (u, _index, row) => {
            if (isSelectable(u)) openBelow(row, u);
        },
    });

    const menuUsers = contextMenu.item
        ? selection.selectedCount > 1
            ? selection.selectedItems
            : [contextMenu.item]
        : [];

    if (table.list.items.length === 0) {
        const none = guests ? 'No guest users' : 'No users found';
        const noMatch = guests ? 'No guests match your search.' : 'No users match your search.';
        return <EmptyState message={searchQuery ? noMatch : none} />;
    }

    return (
        <SortTable table={table} gridCols={grid} onKeyDown={handleKeyDown}>
            {table.list.items.map((u, index) => {
                const selectable = isSelectable(u);
                return (
                    <SortTableRow
                        key={u.id}
                        index={index}
                        active={activeUserId === u.id}
                        cursor={selectedIndex === index}
                        onClick={(e) => {
                            // A Shift- or Cmd-click builds the selection; a plain click opens the detail too.
                            if (selectable) {
                                selection.handleItemClick(u.id, e);
                                if (e.shiftKey || e.metaKey || e.ctrlKey) return;
                            }
                            onRowClick(u.id);
                        }}
                        onContextMenu={selectable ? (e) => handleContextMenu(e, u) : undefined}
                        {...(selectable ? longPress.bind(u) : undefined)}
                        className={cn(grid, selectable && selection.isSelected(u.id) && 'eigen-list-item-selected')}
                    >
                        <div className="flex min-w-0 items-center gap-3 py-2 pr-2">
                            <UserAvatar
                                reference={referenceOf({ id: u.id, email: u.email, isGuest: !!guests })}
                                size="sm"
                                className={cn(u.deactivatedAt && 'opacity-50')}
                            />
                            <div className="min-w-0">
                                <div
                                    className={cn(
                                        'truncate font-medium',
                                        u.deactivatedAt ? 'text-muted-foreground line-through' : 'text-foreground',
                                    )}
                                >
                                    {u.name}
                                </div>
                                {u.deactivatedAt && <span className="sr-only">Deactivated</span>}
                                <div className="truncate text-xs text-muted-foreground @[550px]:hidden">{u.email}</div>
                            </div>
                        </div>

                        <div className={cn('flex-wrap items-center gap-1 pr-2', visibility.role)}>
                            {u.role ? (
                                <Badge variant={roleBadgeVariant[u.role]} className="text-xs">
                                    {ROLE_LABELS[u.role]}
                                </Badge>
                            ) : (
                                <Badge variant="outline" className="text-xs text-muted-foreground">
                                    No organization
                                </Badge>
                            )}
                            {u.sso === 'linked' && (
                                <Badge variant="secondary" className="text-xs">
                                    SSO
                                </Badge>
                            )}
                        </div>

                        {/* The row is one button, read as one name, so the cell says in words what its mark shows. */}
                        <div className={cn('items-center pr-2', visibility.twoFactor)}>
                            <span className="sr-only">{TWO_FACTOR_SPOKEN[u.twoFactor]}</span>
                            {u.twoFactor === 'on' && <Check className="h-4 w-4" aria-hidden="true" />}
                            {u.twoFactor === 'off' && (
                                <span className="text-muted-foreground/50" aria-hidden="true">
                                    —
                                </span>
                            )}
                            {u.twoFactor === 'sso' && (
                                <span className="text-xs text-muted-foreground" aria-hidden="true">
                                    SSO
                                </span>
                            )}
                        </div>

                        <div className={cn('min-w-0 items-center text-muted-foreground pr-2', visibility.email)}>
                            <span className="truncate">{u.email}</span>
                        </div>

                        <div className={cn('items-center text-muted-foreground pr-2', visibility.disk)}>
                            {usage?.[u.id] ? formatFileSize(usage[u.id].total.used) : '—'}
                        </div>

                        <div className={cn('min-w-0 items-center text-muted-foreground pr-2', visibility.teams)}>
                            <span className="truncate">{teamNames(u) || '—'}</span>
                        </div>

                        <div className={cn('items-center text-muted-foreground pr-2', visibility.lastActive)}>
                            {u.lastActiveAt ? formatTimeAgo(u.lastActiveAt) : '—'}
                        </div>

                        <div className={cn('items-center text-muted-foreground pr-2', visibility.joined)}>
                            {formatDate(u.createdAt)}
                        </div>
                    </SortTableRow>
                );
            })}

            {!guests && (
                <>
                    <ContextMenuAnchor contextMenu={contextMenu} className="min-w-[200px]">
                        <DropdownMenuItem
                            onClick={() => {
                                picker.openDialog(menuUsers);
                                contextMenu.close();
                            }}
                        >
                            <UsersRound className="h-4 w-4" />
                            Add to team…
                        </DropdownMenuItem>
                    </ContextMenuAnchor>
                    <AddToTeamDialog open={picker.open} onOpenChange={picker.setOpen} users={picker.value ?? []} />
                </>
            )}
        </SortTable>
    );
}
