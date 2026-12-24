// The other people in an open document, one row per person however many tabs they have, for the pictures in the top bar.
// A collab editor, such as a sheet or a board, calls useDocumentPeople once with its provider, and the hook hands the
// people to the top bar through the layout, as the route hands it the document's title. They come from the live presence
// states, so a reader without a socket sees nobody and is seen by nobody.

import { useAuth } from '@workspace/lib/auth';
import { readHexColor, userColor } from '@workspace/lib/constants/colors';
import { useCallback, useEffect, useState } from 'react';
import type { WebsocketProvider } from 'y-websocket';
import { useLayout } from '../layout/app/layout-context';
import { useAwarenessValue } from './use-awareness-value';

// The server checks the user id on a state and nothing else, so the name counts only for a guest, whom no lookup names.
export type DocumentPerson = { userId: string; name: string; color: string };

// Someone who reloads the page or loses the connection is back within this time, so their picture doesn't blink.
const LEAVE_GRACE_MS = 2_000;

export function useDocumentPeople(provider: WebsocketProvider | null): readonly DocumentPerson[] {
    const { user } = useAuth();
    const { setDocumentPeople } = useLayout();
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

    useEffect(() => {
        setDocumentPeople(people);
        return () => setDocumentPeople([]);
    }, [people, setDocumentPeople]);

    return people;
}

function readPeople(states: readonly unknown[], myId: string | undefined): DocumentPerson[] {
    const people = new Map<string, DocumentPerson>();
    for (const state of states) {
        if (typeof state !== 'object' || state === null || !('user' in state)) continue;
        const { user } = state;
        if (typeof user !== 'object' || user === null || !('userId' in user)) continue;
        const { userId } = user;
        if (typeof userId !== 'string' || userId === myId) continue;
        const name = 'name' in user && typeof user.name === 'string' ? user.name : '';
        const color = ('color' in user && readHexColor(user.color)) || userColor(userId);
        people.set(userId, { userId, name, color });
    }
    return [...people.values()];
}

// Who was shown keeps their place and a newcomer joins at the end, so no picture moves under a click.
function inShownOrder(shown: readonly DocumentPerson[], present: readonly DocumentPerson[]): readonly DocumentPerson[] {
    const byId = new Map(present.map((person) => [person.userId, person]));
    const next = [...new Set([...shown.map(({ userId }) => userId), ...byId.keys()])].flatMap(
        (userId) => byId.get(userId) ?? [],
    );
    return next.length === shown.length && next.every((person, i) => person === shown[i]) ? shown : next;
}
