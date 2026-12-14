// The time now, for a view that marks today or the current time. The month, the hour grid and the schedule read it, so a
// calendar left open past midnight moves on to the new day.

import { useEffect, useState } from 'react';

export function useNow(): Date {
    const [now, setNow] = useState(() => new Date());
    // Ticks on the minute, and at once when the tab shows again, since a hidden tab's timers run late.
    useEffect(() => {
        const tick = () => setNow(new Date());
        const timer = setTimeout(tick, 60_000 - (now.getTime() % 60_000));
        document.addEventListener('visibilitychange', tick);
        return () => {
            clearTimeout(timer);
            document.removeEventListener('visibilitychange', tick);
        };
    }, [now]);
    return now;
}
