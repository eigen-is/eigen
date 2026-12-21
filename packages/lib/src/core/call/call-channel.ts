// How the call window and the other Eigen pages of one browser talk. The window says who is in its call and who speaks,
// and a page's call bar asks it to mute or leave. Only one window has the call: it holds a browser lock, which the
// browser frees when the window closes or crashes, so a page can tell a call that is gone.

import type { CallKnock, CallPerson, CallPlace, ShownDocument } from '@workspace/lib/types/call';

export const CALL_LOCK = 'eigen-call';
const CHANNEL = 'eigen-call';

export type CurrentCall = {
    place: CallPlace;
    title: string;
    people: (CallPerson & { speaking: boolean })[];
    muted: boolean;
    knocks: CallKnock[];
    showing: ShownDocument | null;
};

export type CallMessage =
    | { type: 'state'; call: CurrentCall | null }
    // A page that just opened asks for the state.
    | { type: 'hello' }
    | { type: 'toggle-microphone' }
    | { type: 'leave' };

export type CallChannel = { post: (message: CallMessage) => void; close: () => void };

export function openCallChannel(onMessage: (message: CallMessage) => void): CallChannel {
    const channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (event: MessageEvent<CallMessage>) => onMessage(event.data);
    return { post: (message) => channel.postMessage(message), close: () => channel.close() };
}

export async function isCallLockHeld(): Promise<boolean> {
    const { held = [] } = await navigator.locks.query();
    return held.some((lock) => lock.name === CALL_LOCK);
}
