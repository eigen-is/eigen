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

    // Runs as a message opens, not as the list changes, so j and k move freely while one stays open. One the list lacks,
    // such as a new draft, leaves the cursor on the row that has it, so j goes on from there.
    const onOpen = useEffectEvent((id: string) => {
        const listed = orderedEmails.some((e) => e.id === id);
        if (!selection.isSelected(id)) selection.clearSelection();
        selection.setCursor(listed ? id : (selection.cursorId ?? id));
    });
    useEffect(() => {
        if (activeId) onOpen(activeId);
    }, [activeId]);

    return { orderedEmails, selection };
}
