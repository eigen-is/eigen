// The Members section of a team's detail in the Admin app: the team's members, each with a button that
// takes them out after a confirmation, and an Add button that picks one of the organization's members to
// join. The organization's default team, which every user joins, has no remove buttons. A user's detail
// has the same section the other way round, the teams that user is in.

import { useMembers } from '@workspace/lib/admin';
import { usePublicConfig } from '@workspace/lib/public';
import { useTeamMembers } from '@workspace/lib/team';
import type { OrgTeam } from '@workspace/lib/types/admin';
import { Button } from '@workspace/ui/components/button';
import { SettingsSection } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { UserItem } from '@workspace/ui/components/user';
import { useDialogValue } from '@workspace/ui/hooks/use-dialog-value';
import { X } from 'lucide-react';
import { useState } from 'react';
import { AddMemberDialog } from './add-member-dialog';
import { DetailList } from './detail-list';
import { RemoveFromTeamDialog } from './remove-from-team-dialog';

export function TeamMembersSection({ team }: { team: OrgTeam }) {
    const [showAddDialog, setShowAddDialog] = useState(false);

    const { data: teamMembers = [], isPending } = useTeamMembers(team.id);
    const { data: allMembers = [] } = useMembers();
    const removeDialog = useDialogValue<(typeof teamMembers)[number]>();
    const removing = removeDialog.value;
    const { data: config } = usePublicConfig();
    const isDefaultTeam = team.id === config?.defaultTeamId;

    const teamMemberUserIds = new Set(teamMembers.map((m) => m.userId));
    const availableMembers = allMembers.filter((m) => !teamMemberUserIds.has(m.userId));

    return (
        <SettingsSection
            title={isPending ? 'Members' : `Members (${teamMembers.length})`}
            description={
                isDefaultTeam && "This is the organization's default team. Every user joins it, so it can't be deleted."
            }
            action={
                <Button variant="outline" size="sm" onClick={() => setShowAddDialog(true)}>
                    Add
                </Button>
            }
        >
            <AddMemberDialog
                open={showAddDialog}
                onOpenChange={setShowAddDialog}
                teamId={team.id}
                availableMembers={availableMembers}
            />

            {teamMembers.length === 0 && !isPending && <p className="text-sm text-muted-foreground">No members yet.</p>}
            {teamMembers.length > 0 && (
                <DetailList>
                    {[...teamMembers]
                        .sort((a, b) => a.name.localeCompare(b.name))
                        .map((member) => (
                            <div key={member.userId} className="flex items-center gap-3 py-2">
                                <UserItem reference={member.ref} className="flex-1 min-w-0" />
                                {!isDefaultTeam && (
                                    <TooltipButton
                                        icon={X}
                                        tooltipText={`Remove ${member.name || member.email} from team`}
                                        className="h-7 w-7 shrink-0"
                                        onClick={() => removeDialog.openDialog(member)}
                                    />
                                )}
                            </div>
                        ))}
                </DetailList>
            )}

            {removing && (
                <RemoveFromTeamDialog
                    open={removeDialog.open}
                    onOpenChange={removeDialog.setOpen}
                    team={team}
                    member={{ userId: removing.userId, name: removing.name || removing.email }}
                />
            )}
        </SettingsSection>
    );
}
