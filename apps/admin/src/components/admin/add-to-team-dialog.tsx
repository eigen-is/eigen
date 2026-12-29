// The dialog that adds one or more users to a team, from the Users list's menu and a user's Teams section. The pick
// adds everyone and closes the dialog. A team every user is already in is left out, and so is the default team, which
// every user joins.

import { useTeams } from '@workspace/lib/admin';
import { usePublicConfig } from '@workspace/lib/public';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { FormDialog } from '@workspace/ui/components/form-dialog';
import { UserAvatar } from '@workspace/ui/components/user';
import { AddPicker } from './add-picker';

type AddToTeamDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    users: readonly AdminUserRow[];
};

export function AddToTeamDialog({ open, onOpenChange, users }: AddToTeamDialogProps) {
    const { data: config } = usePublicConfig();

    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            title="Add to team"
            description={
                users.length === 1 ? `Choose a team for ${users[0].name}.` : `Choose a team for ${users.length} users.`
            }
        >
            {/* The content mounts only while the dialog is open, so the teams load when it opens. */}
            {config && (
                <TeamPicker
                    users={users}
                    organizationId={config.orgId}
                    defaultTeamId={config.defaultTeamId}
                    onAdded={() => onOpenChange(false)}
                />
            )}
        </FormDialog>
    );
}

type TeamPickerProps = {
    users: readonly AdminUserRow[];
    organizationId: string;
    defaultTeamId: string | undefined;
    onAdded: () => void;
};

function TeamPicker({ users, organizationId, defaultTeamId, onAdded }: TeamPickerProps) {
    const { data: orgTeams, error } = useTeams(organizationId);
    const teams = orgTeams?.filter((team) => team.id !== defaultTeamId);
    const outside = (teamId: string) => users.filter((u) => !u.teams.some((t) => t.id === teamId));
    const rows = teams
        ?.filter((team) => outside(team.id).length > 0)
        .map(({ id, name }) => ({
            id,
            name,
            label: (
                <>
                    <UserAvatar reference={teamOwnerId(id)} size="sm" />
                    <span className="flex-1 min-w-0 truncate font-medium">{name}</span>
                </>
            ),
        }));

    return (
        <AddPicker
            what="teams"
            placeholder="Search teams..."
            rows={rows}
            error={error}
            noneText={teams?.length === 0 ? 'There are no teams yet.' : 'Already in every team.'}
            // Only the users not in the team yet, since better-auth refuses a second add.
            addOf={(teamId) => ({ teamId, userIds: outside(teamId).map((u) => u.id) })}
            onAdded={onAdded}
        />
    );
}
