// The time now, for a view that depends on it, such as a calendar that marks today or a line that says when something
// ends, so a page left open past midnight moves on to the new day.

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
