// The detail of one team on the Admin app's teams page: its name, picture and settings, then groups such as its extra
// mail addresses, its mounts and its members, and a danger zone at the foot that deletes the team. The organization's
// default team, which every user joins, can't be deleted, so it has no danger zone. A user's detail has the same
// groups, so the two read as one design.

import { useNavigate } from '@tanstack/react-router';
import { useRemoveTeam } from '@workspace/lib/admin';
import { usePublicConfig } from '@workspace/lib/public';
import type { OrgTeam } from '@workspace/lib/types/admin';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { DangerZone, DangerZoneRow } from '@workspace/ui/components/delete/danger-zone';
import { useState } from 'react';
import { BackupSection } from './backup-section';
import { TeamAliasesSection } from './team-aliases-section';
import { TeamMembersSection } from './team-members-section';
import { TeamMountsSection } from './team-mounts-section';
import { TeamSettingsSection } from './team-settings-section';

type TeamDetailProps = {
    team: OrgTeam;
    organizationId: string;
};

export function TeamDetail({ team, organizationId }: TeamDetailProps) {
    const { data: config } = usePublicConfig();
    const [showDelete, setShowDelete] = useState(false);
    const removeTeam = useRemoveTeam(organizationId);
    const navigate = useNavigate();

    // The team is gone, so a settings draft left open has nothing to save to.
    const handleRemove = async () => {
        await removeTeam.mutateAsync(team.id);
        await navigate({ to: '/teams', search: {}, ignoreBlocker: true });
    };

    return (
        <div>
            <TeamSettingsSection team={team} organizationId={organizationId} />
            <TeamAliasesSection teamId={team.id} />
            <TeamMountsSection teamId={team.id} />
            <BackupSection ownerId={teamOwnerId(team.id)} ownerName={team.name} />
            <TeamMembersSection team={team} />

            {/* The server refuses to delete the team every user joins; its Members say so. */}
            {team.id !== config?.defaultTeamId && (
                <>
                    <DangerZone>
                        <DangerZoneRow
                            description="Delete this team with its drives, their files, its calendar and its mail."
                            buttonLabel="Delete team"
                            onClick={() => setShowDelete(true)}
                        />
                    </DangerZone>
                    <ConfirmDialog
                        size="lg"
                        open={showDelete}
                        onOpenChange={setShowDelete}
                        title="Delete team"
                        description={
                            <>
                                Delete <strong>{team.name}</strong>? Its drives, their files, its calendar and its mail
                                are deleted too. This cannot be undone.
                            </>
                        }
                        onConfirm={handleRemove}
                        confirmText="Delete"
                        destructive
                    />
                </>
            )}
        </div>
    );
}
