// The guest list of the event dialogs: a field that adds a guest by address or from the suggestions, and the guests
// below it with their reply and a Remove button. A picked member keeps their reference, which the server stamps, and a
// typed address takes the name of the user's contact for it. Yourself or a guest already listed is refused under the
// field, but a member picked for the address of a guest stamped with someone else, a former member, replaces them. The
// dialog owns the list and, through useGuestInput, the field's text, so its Save adds typed text first.

import { useAuth } from '@workspace/lib/auth';
import { isAttendee } from '@workspace/lib/calendar';
import type { Attendee } from '@workspace/lib/types/calendar';
import type { Reference } from '@workspace/lib/types/owner';
import { Badge } from '@workspace/ui/components/badge';
import { ATTENDEE_STATUS_ICON, ATTENDEE_STATUS_LABEL, AttendeeItem } from '@workspace/ui/components/calendar';
import type { AddedPerson } from '@workspace/ui/components/contacts';
import { ContactAddRow, useContactInput } from '@workspace/ui/components/contacts';
import { Label } from '@workspace/ui/components/label';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { cn, HOVER_REVEAL_CLASS } from '@workspace/ui/lib/utils';
import { X as XIcon } from 'lucide-react';

type GuestList = {
    attendees: readonly Attendee[];
    onChange: (attendees: Attendee[]) => void;
};

type GuestInput = ReturnType<typeof useContactInput> & {
    // The guests with the typed one added, nothing when nothing was typed, or false when the field refuses it and
    // says why.
    commitGuests: () => Attendee[] | undefined | false;
};

export function useGuestInput({ attendees, onChange }: GuestList): GuestInput {
    const { user } = useAuth();
    // The field lets a listed address in again only for its new holder, who replaces the former member.
    const withGuest = (guest: AddedPerson): Attendee[] => [
        ...attendees.filter((a) => a.email.toLowerCase() !== guest.email),
        { email: guest.email, name: guest.displayName, status: 'pending', role: 'required', ref: guest.ref },
    ];
    const input = useContactInput({
        listed: attendees.map((a) => a.email),
        listedRefs: new Map(
            attendees.flatMap((a): [string, Reference][] => (a.ref ? [[a.email.toLowerCase(), a.ref]] : [])),
        ),
        onAdd: (contact) => {
            if (contact.email === user?.email?.toLowerCase()) return 'You cannot invite yourself';
            onChange(withGuest(contact));
        },
    });
    return {
        ...input,
        commitGuests: () => {
            const typed = input.commitTyped();
            if ('refused' in typed) return false;
            return typed.added && withGuest(typed.added);
        },
    };
}

export function AttendeeEditor({ attendees, onChange, input }: GuestList & { input: GuestInput }) {
    return (
        <div className="space-y-2">
            <Label htmlFor="attendee-input" className="sr-only">
                Guests
            </Label>
            <ContactAddRow
                id="attendee-input"
                value={input.value}
                onChange={input.handleChange}
                onSubmit={input.submit}
                onPick={input.pick}
                error={input.error}
                placeholder="Add guests"
            />

            {attendees.length > 0 && (
                <div className="space-y-1">
                    {attendees.map((attendee) => {
                        const StatusIcon = ATTENDEE_STATUS_ICON[attendee.status];
                        return (
                            <div
                                key={attendee.ref ?? attendee.email}
                                className="flex items-center justify-between group"
                            >
                                <AttendeeItem person={attendee} />
                                <div className="flex items-center gap-1">
                                    <Badge variant="outline" className="text-xs gap-1">
                                        <StatusIcon className="h-3 w-3" />
                                        {ATTENDEE_STATUS_LABEL[attendee.status]}
                                    </Badge>
                                    <TooltipButton
                                        icon={XIcon}
                                        tooltipText={`Remove ${attendee.email}`}
                                        className={cn(HOVER_REVEAL_CLASS, 'h-6 w-6')}
                                        onClick={() => onChange(attendees.filter((a) => !isAttendee(a, attendee)))}
                                    />
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
