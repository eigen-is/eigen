// The popover that picks who a card is assigned to, opened from the assignee in a card's meta row or its edit form:
// Me and Unassigned pinned above the members who can read the document. It hands back the picked reference.

import type { EffectiveMember } from '@workspace/lib/types/drive-access';
import type { Reference } from '@workspace/lib/types/owner';
import { Popover, PopoverContent, PopoverTrigger } from '@workspace/ui/components/popover';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { MemberCommandList, PinnedAssigneeRows } from './member-command-list';

type AssigneePickerProps = {
    value: Reference | null;
    onChange: (ref: Reference | null) => void;
    members: readonly EffectiveMember[];
    children: ReactNode;
};

export function AssigneePicker({ value, onChange, members, children }: AssigneePickerProps) {
    const [open, setOpen] = useState(false);
    const select = (ref: Reference | null) => {
        onChange(ref);
        setOpen(false);
    };
    return (
        // Modal, or the card dialog's scroll lock swallows the wheel over the member list.
        <Popover open={open} onOpenChange={setOpen} modal>
            <PopoverTrigger asChild>{children}</PopoverTrigger>
            <PopoverContent className="w-64 p-0" align="start">
                <MemberCommandList
                    members={members}
                    selected={value}
                    onSelect={select}
                    header={<PinnedAssigneeRows selected={value} onSelect={select} meLabel="Assign to me" />}
                />
            </PopoverContent>
        </Popover>
    );
}
