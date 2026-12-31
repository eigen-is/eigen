// The message list's rows in the order they show, and its selection with the keyboard cursor, in one hook. The mail
// route owns it, so the list it draws and the shortcuts it handles act on the same rows.

import type { EmailSummary } from '@workspace/lib/types/mail';
import type { UseListSelectionReturn } from '@workspace/ui/hooks/use-list-selection';
import { useListSelection } from '@workspace/ui/hooks/use-list-selection';
import { useEffect, useEffectEvent, useMemo } from 'react';

type UseMailListOptions = {
    emails: readonly EmailSummary[];
    activeId?: string;
};

type UseMailListReturn = {
    orderedEmails: EmailSummary[];
    selection: UseListSelectionReturn<EmailSummary>;
};

export function useMailList({ emails, activeId }: UseMailListOptions): UseMailListReturn {
    // The server's order, newest received first and then id, over the loaded pages or the search hits, so a
    // search ranked by relevance reads like the list and a page boundary never moves.
    const orderedEmails = useMemo(() => {
        return [...emails].sort(
            (a, b) => b.receivedAt.getTime() - a.receivedAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
        );
    }, [emails]);

    const selection = useListSelection({ items: orderedEmails, getId: (e) => e.id });

    // Only a row that newly opens takes the cursor, so j and k move freely while one stays open. A message the list
    // doesn't have, such as a new draft, leaves the cursor and the selection alone.
    const openRowId = orderedEmails.find((e) => e.id === activeId)?.id;
    const onOpen = useEffectEvent((id: string) => {
        if (!selection.isSelected(id)) selection.clearSelection();
        selection.setCursor(id);
    });
    useEffect(() => {
        if (openRowId) onOpen(openRowId);
    }, [openRowId]);

    return { orderedEmails, selection };
}
