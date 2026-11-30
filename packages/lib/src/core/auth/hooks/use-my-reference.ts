// The signed-in user's own reference, the one a share entry or a history row stores for them: a member's id or a
// guest's address. Views compare it with the references they show, such as to tell "You" from anyone else.

import type { Reference } from '@workspace/lib/types/owner';
import { referenceOf } from '@workspace/lib/types/owner';
import { useAuth } from '../auth-context';
import { useIsGuest } from './use-is-guest';

export function useMyReference(): Reference | undefined {
    const { user } = useAuth();
    const isGuest = useIsGuest();
    return user ? referenceOf({ id: user.id, email: user.email, isGuest }) : undefined;
}
