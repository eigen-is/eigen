// The call this browser is in, whichever window holds it, for the call bar on every Eigen page. The first reader opens
// the channel to the call window, and the last one closes it.

import { useSyncExternalStore } from 'react';
import type { CallChannel, CurrentCall } from '../call-channel';
import { isCallLockHeld, openCallChannel } from '../call-channel';

// A window that crashed says no goodbye, so its lock is looked at.
const LOCK_CHECK_MS = 3000;

const readers = new Set<() => void>();
let current: CurrentCall | null = null;
let channel: CallChannel | undefined;
let lockTimer: ReturnType<typeof setInterval> | undefined;

function setCurrent(call: CurrentCall | null): void {
    current = call;
    for (const notify of readers) notify();
}

async function dropWhenGone(): Promise<void> {
    if (current && !(await isCallLockHeld())) setCurrent(null);
}

function subscribe(onChange: () => void): () => void {
    readers.add(onChange);
    if (!channel) {
        channel = openCallChannel((message) => {
            if (message.type === 'state') setCurrent(message.call);
        });
        channel.post({ type: 'hello' });
        lockTimer = setInterval(dropWhenGone, LOCK_CHECK_MS);
    }
    return () => {
        readers.delete(onChange);
        if (readers.size > 0) return;
        clearInterval(lockTimer);
        channel?.close();
        channel = undefined;
        current = null;
    };
}

export function useCurrentCall(): CurrentCall | null {
    return useSyncExternalStore(
        subscribe,
        () => current,
        () => null,
    );
}

export function toggleCallMicrophone(): void {
    channel?.post({ type: 'toggle-microphone' });
}

export function leaveCurrentCall(): void {
    channel?.post({ type: 'leave' });
}
