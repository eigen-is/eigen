// An event's guests, read-only: the organizer first, then everyone else with their reply, under a tally of the replies,
// or their count when the payload left guests out, with a button that copies the addresses. It shows wherever someone
// reads an event's guests, such as its detail card. It also owns how a guest and a reply read, for other views of the
// guests such as the editor that collects them: a stamped line is the person its stamp names, a former member included,
// and a bare one as any address reads, never as who holds it now.

import { guestMatcher } from '@workspace/lib/calendar';
import { copyToClipboard } from '@workspace/lib/clipboard';
import { usePeople } from '@workspace/lib/public';
import { remainingLine } from '@workspace/lib/transfer';
import type { Attendee, Organizer } from '@workspace/lib/types/calendar';
import { emailReference, referenceKind } from '@workspace/lib/types/owner';
import { cleanAddress } from '@workspace/lib/validation';
import { Check, CircleDashed, ClipboardCopy, HelpCircle, X as XIcon } from 'lucide-react';
import { Badge } from '../badge';
import { TooltipButton } from '../layout/toolbar/tooltip-button';
import { CollapsibleUserList } from '../user/collapsible-user-list';
import { UserItem } from '../user/user-item';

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
    // Guests a capped payload did not carry.
    remaining?: number;
};

export function AttendeeList({ attendees, organizer, remaining = 0 }: AttendeeListProps) {
    const isOrganizer = guestMatcher(organizer ?? {});
    const filteredAttendees = attendees.filter((a) => !isOrganizer(a));
    // An organizer the file lists only as organizer has no reply of their own, and organizing is accepting.
    const organizerReply = attendees.find(isOrganizer)?.status ?? 'accepted';

    const count = filteredAttendees.length + (organizer ? 1 : 0) + remaining;
    // The replies of the listed guests are the whole event's only when the payload carried them all.
    const statuses = filteredAttendees.map((a) => a.status);
    if (organizer) statuses.push(organizerReply);
    const title = remaining === 0 ? buildAttendeeSummary(statuses) : `${count.toLocaleString('en')} guests`;

    // A person copies at their address today, as the line's may be someone else's now, and a deleted account copies
    // none. A team's lookup names no address, so the line's own is copied.
    const listed = organizer ? [organizer, ...filteredAttendees] : filteredAttendees;
    const refs = listed.flatMap((line) => (line.ref ? [line.ref] : []));
    const people = usePeople(refs);
    const handleCopyEmails = () => {
        const emails = listed.flatMap((line) => {
            const email =
                line.ref && referenceKind(line.ref) !== 'team'
                    ? people[line.ref]?.resolvedEmail
                    : cleanAddress(line.email);
            return email ? [email] : [];
        });
        const copied = remaining > 0 ? `${emails.length} of ${count.toLocaleString('en')} emails` : 'Emails';
        copyToClipboard(emails.join(', '), `${copied} copied to clipboard`);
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
            {remaining > 0 && <p className="text-xs text-muted-foreground">{remainingLine(remaining, 'guest')}</p>}
        </CollapsibleUserList>
    );
}

export function AttendeeItem({ person }: { person: Attendee | Organizer }) {
    return (
        <UserItem
            reference={person.ref ?? emailReference(person.email)}
            name={person.name || cleanAddress(person.email)}
            email={person.email}
        />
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
