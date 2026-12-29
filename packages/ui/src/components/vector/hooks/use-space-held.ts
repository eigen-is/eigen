// Whether Space is down, which turns a drag on the canvas into a pan and the cursor into a hand. The canvas asks it on
// every render. Space typed in a field doesn't count, and a window that loses the focus drops it.

import { useEffect, useState } from 'react';
import { isTypingTarget } from '../../../hooks/is-typing-target';

export function useSpaceHeld(): boolean {
    const [spaceHeld, setSpaceHeld] = useState(false);
    useEffect(() => {
        const down = (e: KeyboardEvent) => {
            if (e.code === 'Space' && !e.repeat && !isTypingTarget()) setSpaceHeld(true);
        };
        const up = (e: KeyboardEvent) => {
            if (e.code === 'Space') setSpaceHeld(false);
        };
        // The keyup goes to the window that has the focus by then.
        const blur = () => setSpaceHeld(false);
        document.addEventListener('keydown', down);
        document.addEventListener('keyup', up);
        window.addEventListener('blur', blur);
        return () => {
            document.removeEventListener('keydown', down);
            document.removeEventListener('keyup', up);
            window.removeEventListener('blur', blur);
        };
    }, []);
    return spaceHeld;
}
