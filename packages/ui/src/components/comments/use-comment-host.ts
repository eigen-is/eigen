// The comment half of every editor that shows comments, such as Docs or a Stickies board: the comment lifecycle, and
// its open state in the page's URL, the list level as ?panel= and the open thread as ?chat=, under the detail history
// rule. It reads that search itself and writes every open and close, and a landing's ?card= becomes its card's ?chat=.
// A caller such as the comments column builds on it. It hands the components the bundle they take, the lifecycle with
// its opens and the card a delete is asked for.

import { useNavigate } from '@tanstack/react-router';
import { findCardIdByChatName, useCommentLifecycle } from '@workspace/lib/comments';
import type { CommentCard, DocumentPanel } from '@workspace/lib/types/comments';
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { useDetailHistory } from '../../hooks/use-detail-history';
import { useDialogValue } from '../../hooks/use-dialog-value';
import type { EigenDocEditorSearch } from '../drive/eigendoc-config';
import { useEigenDocEditorSearch } from '../drive/eigendoc-config';

export type CommentHostArgs = Omit<Parameters<typeof useCommentLifecycle>[0], 'chat'> & {
    // The list a closed thread goes back to, or none to close.
    listPanel: DocumentPanel | undefined;
};

export type CommentLifecycleBundle = ReturnType<typeof useCommentLifecycle> & {
    // Opens a card's thread, or with null closes it the way the host closes a thread. Stable, for memoized cards.
    setOpenCardId: (cardId: string | null) => void;
    // A host that reveals a card's anchor first passes its own openCard. A chat no card holds opens while its row
    // stays, as deleted.
    openChat: (chatName: string, openCard?: (cardId: string) => void) => void;
    openCardForEdit: (cardId: string) => void;
    openCardEditing: boolean;
    setOpenCardEditing: (editing: boolean) => void;
    setHasDraft: (hasDraft: boolean) => void;
    // Closes a comment's thread, if it is open, after you deleted the comment.
    closeDeleted: (chatName: string) => void;
    // Asks before the card goes, in the dialog CommentLifecycleDialogs mounts.
    requestDelete: (cardId: string) => void;
    deleteDialog: ReturnType<typeof useDialogValue<CommentCard>>;
};

export type CommentHost = {
    lifecycle: CommentLifecycleBundle;
    // Whether only the URL opened the open thread, such as a link, a reload or forward.
    landed: boolean;
    // Whether the open thread's reply box takes the focus: only when a click here opened it.
    focusComposer: boolean;
    // Whether the open thread holds an unsent reply, which is lost as the thread closes.
    hasDraft: boolean;
    // Opens a thread the person you follow opened, if this document has a comment for it.
    openFollowed: (chatName: string) => void;
    showList: (panel: DocumentPanel) => void;
    close: () => void;
};

export function useCommentHost({ listPanel, ...lifecycleArgs }: CommentHostArgs): CommentHost {
    const { panel, chat, card } = useEigenDocEditorSearch();
    const navigate = useNavigate();
    const history = useDetailHistory<EigenDocEditorSearch>(!!panel || !!chat, (next, { replace, state }) =>
        navigate({
            to: '.',
            search: (prev: EigenDocEditorSearch) => ({ ...prev, panel: next?.panel, chat: next?.chat }),
            replace,
            state,
        }),
    );
    const lifecycle = useCommentLifecycle({ ...lifecycleArgs, chat });
    const { cards, allComments, openCard, openCardDeleted, chatMissing } = lifecycle;
    // The thread an open here asked for, set before the URL has it.
    const [opened, setOpened] = useState<{ chat: string; focus: boolean } | null>(null);
    const [shown, setShown] = useState({ chat, deleted: false });
    if (chat !== shown.chat) {
        setShown({ chat, deleted: false });
        // Back or forward to a thread is a landing, also to one a click opened before.
        if (opened?.chat !== chat) setOpened(null);
    }
    // Edit mode is pinned to a card id, so Edit can name a card before the URL opens it.
    const [editCardId, setEditCardId] = useState<string | null>(null);
    const [hasDraft, setHasDraft] = useState(false);
    const deleteDialog = useDialogValue<CommentCard>();

    const focusComposer = !!opened?.focus && opened.chat === chat;
    // An undo can bring the comment back while you type in the document, so its reply box must not take the focus then.
    if (focusComposer && openCardDeleted) setOpened({ ...opened, focus: false });

    const openThread = (chatName: string, focus = true) => {
        setOpened({ chat: chatName, focus });
        history.open({ panel, chat: chatName });
    };
    // The server's row of a comment, which outlives its card.
    const hasRow = (chatName: string) => allComments.some((entry) => entry.chatName === chatName);
    const closeThread = () => (listPanel ? history.open({ panel: listPanel }) : history.close());
    const openCardNow = (cardId: string | null) => {
        if (!cardId) closeThread();
        else if (cards[cardId]) openThread(cards[cardId].chatName);
    };
    const openCardRef = useRef(openCardNow);
    openCardRef.current = openCardNow;
    const setOpenCardId = useCallback((cardId: string | null) => openCardRef.current(cardId), []);

    // Your delete can be both, and a back lands later, so a close for each would go back twice and leave the page.
    const gone = chatMissing || shown.deleted;
    const closeGone = useEffectEvent(closeThread);
    useEffect(() => {
        if (gone) closeGone();
    }, [gone]);

    // A card id names only a card, so it waits for the cards alone.
    const resolveCard = useEffectEvent((cardId: string) =>
        navigate({
            to: '.',
            search: (prev: EigenDocEditorSearch) => ({ ...prev, chat: cards[cardId]?.chatName, card: undefined }),
            replace: true,
            state: true,
        }),
    );
    useEffect(() => {
        if (card && lifecycleArgs.ready) resolveCard(card);
    }, [card, lifecycleArgs.ready]);

    // The edit ends with its card, such as on back, another card's link or a delete, so the card opens again in its view.
    const openCardId = openCardDeleted ? null : (openCard?.id ?? null);
    useEffect(() => setEditCardId((id) => (id === openCardId ? id : null)), [openCardId]);

    return {
        lifecycle: {
            ...lifecycle,
            setOpenCardId,
            openChat: (chatName, openCardById = setOpenCardId) => {
                const cardId = findCardIdByChatName(cards, chatName);
                if (cardId) openCardById(cardId);
                else if (hasRow(chatName)) openThread(chatName);
            },
            openCardForEdit: (cardId) => {
                setEditCardId(cardId);
                if (cards[cardId]) openThread(cards[cardId].chatName, false);
            },
            // A deleted card can stay active for a moment, and its changed form would ask before the thread closes.
            openCardEditing: !gone && !!openCardId && openCardId === editCardId,
            // A slow save of a card you left ends only its own edit.
            setOpenCardEditing: (editing) =>
                setEditCardId((id) => (editing ? openCardId : id === openCardId ? null : id)),
            setHasDraft,
            closeDeleted: (chatName) =>
                setShown((prev) => (prev.chat === chatName ? { chat: chatName, deleted: true } : prev)),
            requestDelete: (cardId) => deleteDialog.openDialog(cards[cardId]),
            deleteDialog,
        },
        hasDraft,
        landed: !opened,
        focusComposer,
        openFollowed: (chatName) => {
            if (findCardIdByChatName(cards, chatName) || hasRow(chatName)) openThread(chatName, false);
        },
        showList: (next) => history.open({ panel: next }),
        close: history.close,
    };
}
