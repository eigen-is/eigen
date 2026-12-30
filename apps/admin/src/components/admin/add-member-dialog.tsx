// The dialog that adds users to a team one at a time, from a team's Members section. It offers the users who are not
// members yet, and stays open after each pick, for the next.

import type { OrgMember } from '@workspace/lib/types/admin';
import { referenceOf } from '@workspace/lib/types/owner';
import { FormDialog } from '@workspace/ui/components/form-dialog';
import { UserItem } from '@workspace/ui/components/user';
import { AddPicker } from './add-picker';

type AddMemberDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    teamId: string;
    // Undefined until the users and the team's members load, or when that failed.
    availableMembers: readonly OrgMember[] | undefined;
    error: Error | null;
};

export function AddMemberDialog({ open, onOpenChange, teamId, availableMembers, error }: AddMemberDialogProps) {
    const rows = availableMembers?.map(({ userId: id, name, email }) => {
        const reference = referenceOf({ id, email, isGuest: false });
        return { id, name, email, label: <UserItem reference={reference} className="flex-1 min-w-0" /> };
    });
    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            title="Add member to team"
            description="Search your users and add one to the team."
        >
            <AddPicker
                what="users"
                placeholder="Search by name or email..."
                rows={rows}
                error={error}
                noneText="All members are already in this team."
                addOf={(userId) => ({ teamId, userIds: [userId] })}
            />
        </FormDialog>
    );
}
