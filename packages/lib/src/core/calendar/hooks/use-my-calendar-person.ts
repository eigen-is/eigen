// The signed-in user as an event line names them: their stamp, and their address for a line with none. Calendar views
// ask it to find the user's own line, such as for an invitation's reply or a chip's pending look.

import { useAuth, useMyReference } from '@workspace/lib/auth';
import type { CalendarPerson } from '@workspace/lib/types/calendar';

export function useMyCalendarPerson(): CalendarPerson {
    const { user } = useAuth();
    return { ref: useMyReference(), email: user?.email };
}
