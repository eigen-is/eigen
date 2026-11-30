// An event's guests, read-only: the organizer first, then everyone else with their reply, under a tally of the replies,
// or their count when the tally is unknown, with a button that copies the addresses. It also owns how a guest and a
// reply read, for other views of the guests such as the editor that collects them: a stamped line is the person its
// stamp names, a former member included, and a bare one only what the line says. It shows wherever someone reads an
// event's guests, such as its detail card.

import { getPublicAvatarUrl } from '@workspace/lib/api';
import { isAttendee } from '@workspace/lib/calendar';
import { copyToClipboard } from '@workspace/lib/clipboard';
import { usePeople } from '@workspace/lib/public';
import type { Attendee, Organizer } from '@workspace/lib/types/calendar';
import { cn } from '@workspace/ui/lib/utils';
import { Check, CircleDashed, ClipboardCopy, HelpCircle, X as XIcon } from 'lucide-react';
import { Avatar, AvatarImage } from '../avatar';
import { Badge } from '../badge';
import { TooltipButton } from '../layout/toolbar/tooltip-button';
import { CollapsibleUserList } from '../user/collapsible-user-list';
import { USER_ITEM_AVATAR_SIZE, UserItem } from '../user/user-item';

export const ATTENDEE_STATUS_ICON: Record<Attendee['status'], typeof Check> = {
    accepted: Check,
    declined: XIcon,
    tentative: HelpCircle,
    pending: CircleDashed,
};

export const ATTENDEE_STATUS_LABEL: Record<Attendee['status'], string> = {
    accepted: 'Accepted',
    declined: 'Declined',
    tentative: 'Maybe',
    pending: 'Pending',
};

type AttendeeListProps = {
    attendees: readonly Attendee[];
    organizer?: Organizer | null;
    // Guests a capped payload did not carry: they count in the header, but there is no reply to show.
    remaining?: number;
};

export function AttendeeList({ attendees, organizer, remaining = 0 }: AttendeeListProps) {
    const isOrganizer = (attendee: Attendee) => !!organizer && isAttendee(attendee, organizer);
    const filteredAttendees = attendees.filter((a) => !isOrganizer(a));
    // An organizer the file lists only as organizer has no reply of their own, and organizing is accepting.
    const organizerReply = attendees.find(isOrganizer)?.status ?? 'accepted';

    const count = filteredAttendees.length + (organizer ? 1 : 0) + remaining;
    // The host names the list, with a caption or an icon, so the header is the tally, whose parts add up to the count.
    // The replies of the listed guests are the whole event's only when the payload carried them all.
    const statuses = filteredAttendees.map((a) => a.status);
    if (organizer) statuses.push(organizerReply);
    const title = remaining === 0 ? buildAttendeeSummary(statuses) : `${count} guests`;

    // A stamped line copies its person's address today: one with none names a deleted account, and the address on its
    // line may be someone else's now. Until every lookup answers, a copy would leave out the guests still unknown.
    const listed = organizer ? [organizer, ...filteredAttendees] : filteredAttendees;
    const refs = listed.flatMap((line) => (line.ref ? [line.ref] : []));
    const people = usePeople(refs);
    const handleCopyEmails = () => {
        const emails = listed.flatMap((line) => {
            const email = line.ref ? people[line.ref]?.resolvedEmail : line.email;
            return email ? [email] : [];
        });
        copyToClipboard(emails.join(', '), 'Emails copied to clipboard');
    };

    return (
        <CollapsibleUserList
            title={title}
            count={count}
            actions={
                <TooltipButton
                    icon={ClipboardCopy}
                    tooltipText="Copy emails"
                    variant="ghost"
                    className="h-7 w-7"
                    onClick={handleCopyEmails}
                    disabled={!refs.every((ref) => ref in people)}
                />
            }
        >
            {organizer && (
                <div className="flex items-center justify-between">
                    <AttendeeItem person={organizer} />
                    <Badge variant="outline" className="text-xs">
                        Organizer
                    </Badge>
                </div>
            )}
            {filteredAttendees.map((attendee, index) => {
                const StatusIcon = ATTENDEE_STATUS_ICON[attendee.status];
                // Index beside the address: a file may list the same one twice.
                return (
                    <div key={`${index}-${attendee.email}`} className="flex items-center justify-between">
                        <AttendeeItem person={attendee} />
                        <Badge variant="outline" className="text-xs gap-1">
                            <StatusIcon className="h-3 w-3" />
                            {ATTENDEE_STATUS_LABEL[attendee.status]}
                        </Badge>
                    </div>
                );
            })}
        </CollapsibleUserList>
    );
}

// A bare line asks no lookup, which would show whoever holds its address now.
export function AttendeeItem({ person }: { person: Attendee | Organizer }) {
    if (person.ref) return <UserItem reference={person.ref} />;
    const name = person.name || person.email;
    return (
        <div className="flex min-w-0 items-center">
            <Avatar className={cn(USER_ITEM_AVATAR_SIZE, 'print-exact select-none')}>
                <AvatarImage src={getPublicAvatarUrl('')} alt={name} />
            </Avatar>
            <div className="ml-3 min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-foreground">{name}</p>
                {person.name && <p className="truncate text-xs text-muted-foreground">{person.email}</p>}
            </div>
        </div>
    );
}

function buildAttendeeSummary(statuses: readonly Attendee['status'][]): string {
    const counts: Partial<Record<Attendee['status'], number>> = {};
    for (const status of statuses) {
        counts[status] = (counts[status] ?? 0) + 1;
    }
    const parts: string[] = [];
    if (counts.accepted) parts.push(`${counts.accepted} accepted`);
    if (counts.tentative) parts.push(`${counts.tentative} maybe`);
    if (counts.pending) parts.push(`${counts.pending} pending`);
    if (counts.declined) parts.push(`${counts.declined} declined`);
    return parts.join(', ');
}
