// The Email aliases section of a team's detail in the Admin app: the addresses that take mail for the team beside its
// main one, each with a button that removes it after a confirmation, and an Add button that opens a dialog for one more.
// It shows only while this server hosts mail and the team has a main address, which the settings above it give.

import { TEAM_ALIASES_MAX } from '@workspace/lib/constants/settings';
import { usePublicConfig } from '@workspace/lib/public';
import { useRemoveTeamAlias, useTeamSettings } from '@workspace/lib/team';
import { Button } from '@workspace/ui/components/button';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { SettingsSection } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { useDialogValue } from '@workspace/ui/hooks/use-dialog-value';
import { X } from 'lucide-react';
import { useState } from 'react';
import { AddTeamAliasDialog } from './add-team-alias-dialog';
import { DetailList } from './detail-list';

export function TeamAliasesSection({ teamId }: { teamId: string }) {
    const [showAddDialog, setShowAddDialog] = useState(false);
    const removeDialog = useDialogValue<string>();
    const removeAlias = useRemoveTeamAlias(teamId);
    const { data: settings } = useTeamSettings(teamId);
    const { data: config } = usePublicConfig();

    if (!config?.mailEnabled || !settings?.address) return null;

    const { address, aliases, mailbox } = settings;
    const full = aliases.length >= TEAM_ALIASES_MAX;
    const removing = removeDialog.value;

    return (
        <SettingsSection
            title={`Email aliases (${aliases.length})`}
            description={[
                `More addresses for this team. Mail sent to an alias arrives just like mail sent to ${address}.`,
                mailbox && 'Members can also write from an alias.',
                full && `A team can have up to ${TEAM_ALIASES_MAX} aliases.`,
            ]
                .filter(Boolean)
                .join(' ')}
            action={
                <Button variant="outline" size="sm" disabled={full} onClick={() => setShowAddDialog(true)}>
                    Add
                </Button>
            }
        >
            <AddTeamAliasDialog
                open={showAddDialog}
                onOpenChange={setShowAddDialog}
                teamId={teamId}
                mailDomain={config.mailDomain}
                teamAddresses={[address, ...aliases]}
            />

            {aliases.length === 0 ? (
                <p className="text-sm text-muted-foreground">No email aliases yet.</p>
            ) : (
                <DetailList>
                    {aliases.map((alias) => (
                        <div key={alias} className="flex items-center gap-3 py-2">
                            <span className="flex-1 min-w-0 truncate text-sm">{alias}</span>
                            <TooltipButton
                                icon={X}
                                tooltipText={`Remove ${alias}`}
                                className="h-7 w-7 shrink-0"
                                onClick={() => removeDialog.openDialog(alias)}
                            />
                        </div>
                    ))}
                </DetailList>
            )}

            {removing && (
                <ConfirmDialog
                    size="lg"
                    open={removeDialog.open}
                    onOpenChange={removeDialog.setOpen}
                    title="Remove email alias"
                    description={
                        <>
                            Remove <strong>{removing}</strong>? Mail to it is refused from now on, and a person or
                            another team can take the address.
                        </>
                    }
                    onConfirm={() => removeAlias.mutateAsync(removing)}
                    confirmText="Remove"
                    destructive
                />
            )}
        </SettingsSection>
    );
}
