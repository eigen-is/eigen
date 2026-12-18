// The etag a form's Save answers to, so a save can't overwrite a change the form never showed: the live etag until the
// user types, then the one typing began on. A refusal lets it move on once, to the record the toast says to check.
// A form over a record that keeps changing under it uses this, such as a contact's or a calendar event's.

import { useState } from 'react';
import { isStaleWrite } from './api-error';

export type HeldEtag = {
    heldEtag: string;
    // Runs a Save that sends the held etag. A rejection stays one, and a stale etag counts as a refusal.
    saveHeld: <T>(write: () => Promise<T>) => Promise<T>;
};

export function useHeldEtag(liveEtag: string, typing: boolean, onRefused?: () => void): HeldEtag {
    const [heldEtag, setHeldEtag] = useState(liveEtag);
    const [refused, setRefused] = useState(false);
    if (heldEtag !== liveEtag && (refused || !typing)) {
        setHeldEtag(liveEtag);
        setRefused(false);
    }

    return {
        heldEtag,
        saveHeld: (write) =>
            write().catch((error: unknown) => {
                if (isStaleWrite(error)) {
                    setRefused(true);
                    onRefused?.();
                }
                throw error;
            }),
    };
}
