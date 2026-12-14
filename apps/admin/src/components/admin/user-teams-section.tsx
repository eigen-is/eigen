// The Teams section of a user's detail in the Admin app: the teams the user is in, each with a remove button that asks
// first, and an Add to team button that opens the team picker. It is the user-side twin of a team's Members section and
// changes membership through the same mutations. The organization's default team, which every user joins, has no
// remove button.

import { usePublicConfig } from '@workspace/lib/public';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { Button } from '@workspace/ui/components/button';
import { SettingsSection } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { UserAvatar } from '@workspace/ui/components/user';
import { useDialogValue } from '@workspace/ui/hooks/use-dialog-value';
import { X } from 'lucide-react';
import { useState } from 'react';
import { AddToTeamDialog } from './add-to-team-dialog';
import { DetailList } from './detail-list';
import { RemoveFromTeamDialog } from './remove-from-team-dialog';

export function UserTeamsSection({ user }: { user: AdminUserRow }) {
    const [showAddDialog, setShowAddDialog] = useState(false);
    const removeDialog = useDialogValue<AdminUserRow['teams'][number]>();
    const { data: config } = usePublicConfig();
    const teams = [...user.teams].sort((a, b) => a.name.localeCompare(b.name));

    return (
        <SettingsSection
            title={`Teams (${teams.length})`}
            action={
                <Button variant="outline" size="sm" onClick={() => setShowAddDialog(true)}>
                    Add to team
                </Button>
            }
        >
            <AddToTeamDialog open={showAddDialog} onOpenChange={setShowAddDialog} users={[user]} />

            {teams.length === 0 ? (
                <p className="text-sm text-muted-foreground">Not in any team yet.</p>
            ) : (
                <DetailList>
                    {teams.map((team) => (
                        <div key={team.id} className="flex items-center gap-3 py-2">
                            <UserAvatar reference={teamOwnerId(team.id)} size="sm" />
                            <span className="flex-1 min-w-0 truncate text-sm font-medium">{team.name}</span>
                            {team.id !== config?.defaultTeamId && (
                                <TooltipButton
                                    icon={X}
                                    tooltipText={`Remove from ${team.name}`}
                                    className="h-7 w-7 shrink-0"
                                    onClick={() => removeDialog.openDialog(team)}
                                />
                            )}
                        </div>
                    ))}
                </DetailList>
            )}

            {removeDialog.value && (
                <RemoveFromTeamDialog
                    open={removeDialog.open}
                    onOpenChange={removeDialog.setOpen}
                    team={removeDialog.value}
                    member={{ userId: user.id, name: user.name }}
                />
            )}
        </SettingsSection>
    );
}
