// The dialog that gives a team one more extra mail address, which the Add button of the team's Extra addresses section
// opens. The admin types the part before the mail domain. A name no extra address may have, or an address the team
// already has, is refused under the field, and so is one the server finds taken, until other text is typed.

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
    // The main one and the extra ones.
    teamAddresses: readonly string[];
};

export function AddTeamAliasDialog({ open, onOpenChange, ...form }: AddTeamAliasDialogProps) {
    return (
        <FormDialog open={open} onOpenChange={onOpenChange} title="Add extra address">
            <AddTeamAliasForm {...form} />
        </FormDialog>
    );
}

function AddTeamAliasForm({
    teamId,
    mailDomain,
    teamAddresses,
}: Omit<AddTeamAliasDialogProps, 'open' | 'onOpenChange'>) {
    // As the form opened, since an added address joins the list while the dialog is still closing.
    const [held] = useState(teamAddresses);
    const [localPart, setLocalPart] = useState('');
    const addAlias = useAddTeamAlias(teamId);
    const typed = localPart.trim();
    const address = memberAddress(typed, mailDomain);
    const duplicate = held.includes(address) ? 'The team already has this address' : null;
    const problem = typed ? (validateAliasLocalPart(typed) ?? duplicate) : 'Add an address';

    return (
        <FormDialogForm
            changed={localPart !== ''}
            submitLabel="Add"
            onSubmit={async () => {
                if (problem) return false;
                try {
                    await addAlias.mutateAsync(address);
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
