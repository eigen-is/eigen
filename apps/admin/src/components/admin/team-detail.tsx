// The detail of one team on the Admin app's teams page: its name, avatar and settings, then its mounts, backups and
// members as sections, and a danger zone at the foot that deletes the team. The organization's default team, which
// every user joins, can't be deleted, so it has no danger zone and its detail says so there. A user's detail has the
// same section layout, so the two read as one design.

import { useNavigate } from '@tanstack/react-router';
import { useRemoveTeam } from '@workspace/lib/admin';
import { usePublicConfig } from '@workspace/lib/public';
import type { OrgTeam } from '@workspace/lib/types/admin';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { DangerZone, DangerZoneRow } from '@workspace/ui/components/delete/danger-zone';
import { Separator } from '@workspace/ui/components/separator';
import { useState } from 'react';
import { BackupSection } from './backup-section';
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
        <div className="space-y-6">
            <TeamSettingsSection team={team} organizationId={organizationId} />

            <Separator />

            <TeamMountsSection teamId={team.id} />

            <Separator />

            <BackupSection ownerId={teamOwnerId(team.id)} ownerName={team.name} />

            <Separator />

            <TeamMembersSection team={team} />

            {team.id === config?.defaultTeamId ? (
                <>
                    <Separator />
                    <p className="text-xs text-muted-foreground">
                        This is the organization's default team, which every user joins. It can't be deleted.
                    </p>
                </>
            ) : (
                <>
                    <DangerZone>
                        <DangerZoneRow
                            description="Delete this team with its drives, their files and its calendar."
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
                                Delete team <strong>{team.name}</strong>? Its drives, their files and its calendar are
                                deleted too.
                                <span className="mt-2 block">This cannot be undone.</span>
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
