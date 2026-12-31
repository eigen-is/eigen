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

    // Runs as a message opens, not as the list changes, so j and k move freely while one stays open.
    const onOpen = useEffectEvent((id: string) => {
        if (!selection.isSelected(id)) selection.clearSelection();
        selection.setCursor(id);
    });
    // Opening a row selected it, and a selection wins over the cursor, so the keys would act on the closed message
    // wherever j went. The cursor stays, and so does a selection the user built.
    const onClose = useEffectEvent((id: string) => {
        if (selection.selectedIds.size === 1 && selection.isSelected(id)) selection.setSelection([]);
    });
    useEffect(() => {
        if (!activeId) return;
        onOpen(activeId);
        return () => onClose(activeId);
    }, [activeId]);

    return { orderedEmails, selection };
}
