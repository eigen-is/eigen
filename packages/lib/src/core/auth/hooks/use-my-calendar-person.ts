// The signed-in user as an event line names them: their stamp, and their address for a line with none. Calendar views
// ask it to find the user's own line, such as for an invitation's reply or a chip's pending look.

import type { CalendarPerson } from '@workspace/lib/types/calendar';
import { useAuth } from '../auth-context';
import { useMyReference } from './use-my-reference';

export function useMyCalendarPerson(): CalendarPerson {
    const { user } = useAuth();
    return { ref: useMyReference(), email: user?.email };
}
