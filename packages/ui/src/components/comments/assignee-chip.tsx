// Who a card is assigned to, as an avatar and a name, in the card's meta row and its edit form. The name is what
// usePerson shows for the stored reference, such as "Anna Jansen (deleted)" for a former member.

import { usePerson } from '@workspace/lib/public';
import type { Reference } from '@workspace/lib/types/owner';
import { MemberAvatar } from './member-avatar';

export function AssigneeChip({ reference }: { reference: Reference }) {
    const { displayName } = usePerson(reference);
    return (
        <>
            {/* self-center keeps the avatar centered when the wrapper aligns by baseline (card meta row). */}
            <MemberAvatar reference={reference} className="self-center" />
            <span className="min-w-0 truncate">{displayName}</span>
        </>
    );
}
