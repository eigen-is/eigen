// The Sharing part of Edit calendar: add a person by email or pick a member, set each one's access or remove them, and
// the footer's Share with team. Each change only edits the dialog's list of shares, which Save sends whole once it was
// edited, a stored share as it came, so a former member's goes back unchanged. A picked member goes by reference and a
// typed person by address, for the server to resolve. The dialog owns the field's text through useShareInput, so its
// Save counts typed text as a change and adds it first.

import { useAuth, useMyReference } from '@workspace/lib/auth';
import { CALENDAR_PERMISSION_LABELS } from '@workspace/lib/constants/calendar';
import { useMyTeams } from '@workspace/lib/home';
import { usePeople } from '@workspace/lib/public';
import type { CalendarShare } from '@workspace/lib/types/calendar';
import { CALENDAR_SHARE_PERMISSIONS } from '@workspace/lib/types/calendar';
import type { Reference } from '@workspace/lib/types/owner';
import { parseReference, teamOwnerId } from '@workspace/lib/types/owner';
import { cleanAddress, FIELD_MESSAGES } from '@workspace/lib/validation';
import type { AddedPerson } from '@workspace/ui/components/contacts';
import { ContactAddRow, useContactInput } from '@workspace/ui/components/contacts';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { FooterTool } from '@workspace/ui/components/form-dialog';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectSeparator,
    SelectTrigger,
    SelectValue,
} from '@workspace/ui/components/select';
import { UserItem } from '@workspace/ui/components/user';
import { Users } from 'lucide-react';
import { useId, useMemo } from 'react';

type CalendarShareEditorProps = {
    shares: CalendarShare[] | null;
    onChange: (shares: CalendarShare[] | null) => void;
};

type ShareInput = ReturnType<typeof useContactInput> & {
    // The shares with the typed person added, nothing when nothing was typed, or false when the field refuses it and
    // says why.
    commitShares: () => CalendarShare[] | undefined | false;
};

export function useShareInput({ shares, onChange }: CalendarShareEditorProps): ShareInput {
    const { user } = useAuth();
    const currentShares = shares ?? [];
    const targetOf = (person: AddedPerson) => person.ref ?? parseReference(person.email)?.ref;
    const withShare = (targetId: Reference): CalendarShare[] => [...currentShares, { targetId, permission: 'read' }];
    const listedRefs = useMemo(() => (shares ?? []).map((s) => s.targetId), [shares]);
    const people = usePeople(listedRefs);
    const input = useContactInput({
        // A listed member's address today names them too, since the server would turn it into their reference.
        listed: [
            ...listedRefs,
            ...listedRefs.flatMap((ref) => (people[ref]?.kind === 'member' ? [people[ref].resolvedEmail] : [])),
        ],
        onAdd: (person) => {
            if (person.email === cleanAddress(user?.email ?? '')) return 'You cannot share a calendar with yourself';
            const targetId = targetOf(person);
            if (!targetId) return FIELD_MESSAGES.invalidEmail;
            onChange(withShare(targetId));
        },
    });
    return {
        ...input,
        commitShares: () => {
            const typed = input.commitTyped();
            if ('refused' in typed) return false;
            const targetId = typed.added && targetOf(typed.added);
            return targetId && withShare(targetId);
        },
    };
}

export function CalendarShareEditor({ shares, onChange, input }: CalendarShareEditorProps & { input: ShareInput }) {
    const currentShares = shares ?? [];
    const myRef = useMyReference();
    const id = useId();
    const excludeIds = currentShares.map((s) => s.targetId);
    if (myRef) excludeIds.push(myRef);

    const handlePermissionChange = (targetId: string, permission: string) => {
        const next = CALENDAR_SHARE_PERMISSIONS.find((p) => p === permission);
        if (permission === 'remove') {
            onChange(currentShares.filter((s) => s.targetId !== targetId));
        } else if (next) {
            onChange(currentShares.map((s) => (s.targetId === targetId ? { ...s, permission: next } : s)));
        }
    };

    return (
        <div className="space-y-3">
            <h4 className="text-sm font-medium">Sharing</h4>

            <ContactAddRow
                id="share-contact"
                value={input.value}
                onChange={input.handleChange}
                onSubmit={input.submit}
                onPick={input.pick}
                error={input.error}
                excludeIds={excludeIds}
            />

            {currentShares.length > 0 && (
                <div className="space-y-2">
                    <h4 className="text-sm font-medium text-muted-foreground">People with access</h4>
                    {currentShares.map((share) => (
                        <div key={share.targetId} className="flex items-center justify-between">
                            <UserItem id={`${id}-${share.targetId}`} reference={share.targetId} />
                            <Select
                                defaultValue={share.permission}
                                onValueChange={(value) => handlePermissionChange(share.targetId, value)}
                            >
                                <SelectTrigger aria-labelledby={`${id}-${share.targetId}`} className="h-7 w-32">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {Object.entries(CALENDAR_PERMISSION_LABELS).map(([permission, label]) => (
                                        <SelectItem key={permission} value={permission}>
                                            {label}
                                        </SelectItem>
                                    ))}
                                    <SelectSeparator />
                                    <SelectItem value="remove" variant="destructive">
                                        Remove
                                    </SelectItem>
                                </SelectContent>
                            </Select>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

// The footer's Share with team: a menu of the user's teams, each added as a viewer.
export function ShareWithTeamButton({ shares, onChange }: CalendarShareEditorProps) {
    const { data: myTeams } = useMyTeams();
    if (!myTeams || myTeams.length === 0) return null;
    const currentShares = shares ?? [];

    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <FooterTool icon={Users} label="Share with team" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
                {myTeams.map((team) => (
                    <DropdownMenuItem
                        key={team.id}
                        onClick={() =>
                            onChange([...currentShares, { targetId: teamOwnerId(team.id), permission: 'read' }])
                        }
                        disabled={currentShares.some((s) => s.targetId === teamOwnerId(team.id))}
                    >
                        <Users />
                        {team.name}
                    </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
