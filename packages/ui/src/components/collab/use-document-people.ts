// The other people in an open document, one row per person however many tabs they have, for the pictures in the top bar
// and for following one of them. useFollow reads them for its editor. They come from the live presence states, so a
// reader without a socket sees nobody and is seen by nobody.

import { useAuth } from '@workspace/lib/auth';
import { readHexColor, userColor } from '@workspace/lib/constants/colors';
import { isRecord } from '@workspace/lib/guards';
import { useCallback, useEffect, useState } from 'react';
import type { WebsocketProvider } from 'y-websocket';
import { useAwarenessValue } from './use-awareness-value';

// The server checks the user id on a state and nothing else, so the name counts only for a guest, whom no lookup names.
export type DocumentPerson = { userId: string; name: string; color: string };

// Someone who reloads the page or loses the connection is back within this time, so their picture doesn't blink.
const LEAVE_GRACE_MS = 2_000;

export function useDocumentPeople(provider: WebsocketProvider | null): readonly DocumentPerson[] {
    const { user } = useAuth();
    const myId = user?.id;
    const read = useCallback((states: ReadonlyMap<number, unknown>) => readPeople([...states.values()], myId), [myId]);
    const present = useAwarenessValue(provider, read);
    const [people, setPeople] = useState<readonly DocumentPerson[]>(present);

    useEffect(() => {
        setPeople((shown) => {
            const gone = shown.filter((person) => !present.some(({ userId }) => userId === person.userId));
            return inShownOrder(shown, [...present, ...gone]);
        });
        const timer = setTimeout(() => setPeople((shown) => inShownOrder(shown, present)), LEAVE_GRACE_MS);
        return () => clearTimeout(timer);
    }, [present]);

    return people;
}

function readPeople(states: readonly unknown[], myId: string | undefined): DocumentPerson[] {
    const people = new Map<string, DocumentPerson>();
    for (const state of states) {
        const person = readPerson(state);
        if (person && person.userId !== myId) people.set(person.userId, person);
    }
    return [...people.values()];
}

// Who a tab's awareness state says it belongs to. A state without a user is nobody.
export function readPerson(state: unknown): DocumentPerson | null {
    if (!isRecord(state) || !isRecord(state.user)) return null;
    const { userId, name, color } = state.user;
    if (typeof userId !== 'string') return null;
    return { userId, name: typeof name === 'string' ? name : '', color: readHexColor(color) ?? userColor(userId) };
}

// Who was shown keeps their place and a newcomer joins at the end, so no picture moves under a click.
function inShownOrder(shown: readonly DocumentPerson[], present: readonly DocumentPerson[]): readonly DocumentPerson[] {
    const byId = new Map(present.map((person) => [person.userId, person]));
    const next = [...new Set([...shown.map(({ userId }) => userId), ...byId.keys()])].flatMap(
        (userId) => byId.get(userId) ?? [],
    );
    return next.length === shown.length && next.every((person, i) => person === shown[i]) ? shown : next;
}
