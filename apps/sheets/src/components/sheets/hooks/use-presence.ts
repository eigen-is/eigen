// A sheet's presence over Yjs awareness: it publishes this window's identity and cursor, and hands the grid every
// peer's cursor to draw. The sheet editor calls it once, and calls the callback it returns when the selection changes.
// While the person follows someone the cursor stays unpublished: another sheet has a cell of theirs nobody chose.

import { useMyReference } from '@workspace/lib/auth';
import { userColor } from '@workspace/lib/constants/colors';
import type { AuthUser } from '@workspace/lib/types/auth';
import type { WorkbookInstance } from '@workspace/sheet';
import { presencesFromPeers } from '@workspace/sheet';
import { useAwarenessValue } from '@workspace/ui/components/collab';
import { useCallback, useEffect, useRef } from 'react';
import type { WebsocketProvider } from 'y-websocket';

type PublishSelection = (sheetId: string, r: number, c: number) => void;

export function usePresence(
    provider: WebsocketProvider | null,
    workbookRef: React.RefObject<WorkbookInstance | null>,
    user: AuthUser | null,
    synced: boolean,
    follows: boolean,
): PublishSelection {
    const selectionRef = useRef<{ sheetId: string; r: number; c: number } | null>(null);
    const publishedRef = useRef('');

    // The hook omits this client, so a same-user entry is the user's other window and shows like any peer.
    const presences = useAwarenessValue(provider, presencesFromPeers);

    const myRef = useMyReference();
    useEffect(() => {
        if (!provider || !user || !myRef || !synced) return;
        provider.awareness.setLocalStateField('user', {
            name: user.name,
            color: userColor(myRef),
            userId: user.id,
        });
    }, [provider, user, myRef, synced]);

    useEffect(() => {
        if (!provider || !user || !synced) return;
        workbookRef.current?.setPresences(presences);
    }, [provider, user, synced, workbookRef, presences]);

    const publish = useCallback(() => {
        if (!provider || follows || !selectionRef.current) return;
        const key = JSON.stringify(selectionRef.current);
        if (key === publishedRef.current) return;
        publishedRef.current = key;
        provider.awareness.setLocalStateField('selection', selectionRef.current);
    }, [provider, follows]);
    useEffect(publish, [publish]);

    return useCallback(
        (sheetId: string, r: number, c: number) => {
            selectionRef.current = { sheetId, r, c };
            publish();
        },
        [publish],
    );
}
