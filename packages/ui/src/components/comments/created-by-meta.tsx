// "Created by Anna on 5 Jan 2026, 14:30" in an opened card's meta row. The creator is the reference the card stores,
// so a card made before 0.5.0, which holds an address, shows that address and never today's holder of it.

import { formatDateTime } from '@workspace/lib/date';
import type { Reference } from '@workspace/lib/types/owner';
import { UserNameCard } from '../user/user-name-card';

type CreatedByMetaProps = {
    reference: Reference;
    createdAt: Date | number;
};

export function CreatedByMeta({ reference, createdAt }: CreatedByMetaProps) {
    return (
        <>
            Created by <UserNameCard reference={reference} className="font-medium hover:underline" /> on{' '}
            {formatDateTime(createdAt)}
        </>
    );
}
