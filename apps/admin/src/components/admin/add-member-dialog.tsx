// The dialog that adds users to a team one at a time, from a team's Members section. It searches the users who are not
// members yet, and a click, or the arrow keys and Enter, adds one through useAddTeamMembers while the dialog stays open
// for the next.

import { useAddTeamMembers } from '@workspace/lib/admin';
import type { OrgMember } from '@workspace/lib/types/admin';
import { referenceOf } from '@workspace/lib/types/owner';
import { textMatcher } from '@workspace/lib/types/search';
import { EigenLoader } from '@workspace/ui/components/braket/eigen-loader';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@workspace/ui/components/command';
import { FormDialog } from '@workspace/ui/components/form-dialog';
import { LoadStatus } from '@workspace/ui/components/layout/app';
import { UserItem } from '@workspace/ui/components/user';
import { Plus } from 'lucide-react';
import { useMemo, useState } from 'react';

type AddMemberDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    teamId: string;
    // Undefined until the users and the team's members load, or when that failed.
    availableMembers: readonly OrgMember[] | undefined;
    error: Error | null;
};

export function AddMemberDialog({ open, onOpenChange, teamId, availableMembers, error }: AddMemberDialogProps) {
    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            title="Add member to team"
            description="Search your users and add one to the team."
        >
            {availableMembers ? (
                <MemberPicker teamId={teamId} availableMembers={availableMembers} />
            ) : (
                <LoadStatus what="users" error={error} />
            )}
        </FormDialog>
    );
}

function MemberPicker({ teamId, availableMembers }: { teamId: string; availableMembers: readonly OrgMember[] }) {
    const [search, setSearch] = useState('');
    const addMembers = useAddTeamMembers();

    const filtered = useMemo(() => {
        const matches = textMatcher(search);
        return availableMembers.filter((m) => matches(m.name, m.email)).sort((a, b) => a.name.localeCompare(b.name));
    }, [availableMembers, search]);

    return (
        <Command label="Search users" shouldFilter={false}>
            <CommandInput placeholder="Search by name or email..." value={search} onValueChange={setSearch} autoFocus />
            <CommandList className="max-h-64" label="Users">
                <CommandEmpty>
                    {availableMembers.length === 0
                        ? 'All members are already in this team.'
                        : 'No members match your search.'}
                </CommandEmpty>
                {filtered.map((m) => (
                    <CommandItem
                        key={m.userId}
                        value={m.userId}
                        disabled={addMembers.isPending}
                        className="gap-3 py-2"
                        onSelect={() => {
                            addMembers.mutate({ teamId, userIds: [m.userId] });
                            setSearch('');
                        }}
                    >
                        <UserItem
                            reference={referenceOf({ id: m.userId, email: m.email, isGuest: false })}
                            className="flex-1 min-w-0"
                        />
                        {addMembers.isPending && addMembers.variables.userIds.includes(m.userId) ? (
                            <EigenLoader className="eigen-late" />
                        ) : (
                            <Plus />
                        )}
                    </CommandItem>
                ))}
            </CommandList>
        </Command>
    );
}
