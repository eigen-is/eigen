// The dialog that gives a team one more extra mail address, which the Add button of the team's Extra addresses section
// opens. The admin types the part before the mail domain. A name no extra address may have is refused under the field,
// and so is an address the server finds taken, until other text is typed.

import { isTeamAddressTaken, useAddTeamAlias } from '@workspace/lib/team';
import { ALIAS_LOCAL_PART_MAX_LENGTH, memberAddress, validateAliasLocalPart } from '@workspace/lib/validation';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { TextField } from '@workspace/ui/components/text-field';
import { useState } from 'react';

type AddTeamAliasDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    teamId: string;
    mailDomain: string;
};

export function AddTeamAliasDialog({ open, onOpenChange, teamId, mailDomain }: AddTeamAliasDialogProps) {
    return (
        <FormDialog open={open} onOpenChange={onOpenChange} title="Add extra address">
            <AddTeamAliasForm teamId={teamId} mailDomain={mailDomain} />
        </FormDialog>
    );
}

function AddTeamAliasForm({ teamId, mailDomain }: { teamId: string; mailDomain: string }) {
    const [localPart, setLocalPart] = useState('');
    const addAlias = useAddTeamAlias(teamId);
    const typed = localPart.trim();
    const problem = typed ? validateAliasLocalPart(typed) : 'Add an address';

    return (
        <FormDialogForm
            changed={localPart !== ''}
            submitLabel="Add"
            onSubmit={async () => {
                if (problem) return false;
                try {
                    await addAlias.mutateAsync(memberAddress(typed, mailDomain));
                } catch (error) {
                    if (isTeamAddressTaken(error)) return false;
                    throw error;
                }
            }}
        >
            <TextField
                label="Address"
                endAddon={`@${mailDomain}`}
                maxLength={ALIAS_LOCAL_PART_MAX_LENGTH}
                value={localPart}
                onChange={(value) => {
                    setLocalPart(value);
                    if (addAlias.error) addAlias.reset();
                }}
                problem={problem}
                error={isTeamAddressTaken(addAlias.error) && addAlias.error.message}
            />
        </FormDialogForm>
    );
}
