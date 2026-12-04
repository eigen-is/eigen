// The actions the mail route offers on messages: open and close through useMailDetail, move, delete, flag and read,
// with a one-step undo, plus reply, reply all and forward, which open the composer prefilled through history state.
// The route and its keyboard shortcuts both call them, so a button and a key do the same thing. Report spam and Not
// spam tell the move what to teach the spam filter, and their undo teaches the opposite.

import { useNavigate } from '@tanstack/react-router';
import { isRefusal } from '@workspace/lib/api-error';
import { useAuth } from '@workspace/lib/auth';
import { MAILBOX_ARCHIVE, MAILBOX_INBOX, MAILBOX_JUNK, MAILBOX_TRASH } from '@workspace/lib/constants/mailboxes';
import { subjectFromMailAttachment } from '@workspace/lib/file-subject';
import { escapeHtml } from '@workspace/lib/html';
import {
    createDraftEmail,
    flattenAddresses,
    formatReplyQuote,
    useDeleteEmail,
    useEmailById,
    useMoveEmail,
    useSendDraft,
    useToggleFlaggedEmail,
    useToggleReadEmail,
    useUpdateDraft,
} from '@workspace/lib/mail';
import type {
    DraftUpdateOptions,
    Email,
    EmailDraft,
    EmailSummary,
    NewDraft,
    SpamTraining,
} from '@workspace/lib/types/mail';
import { isListedFile } from '@workspace/lib/types/mail';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { Route } from '../../../routes/_auth.$filterType.$filterId';
import { useMailDetail } from './use-mail-detail';

// Undo has one slot, as in Gmail: only the latest reversible action is kept. `done` stops one action from being
// reversed twice, such as by `z` and then its toast's Undo.
type Undoable = { done?: boolean } & (
    | { kind: 'move'; items: { emailId: string; from: string; train?: SpamTraining }[] }
    | { kind: 'read'; items: { emailId: string; prevIsRead: boolean }[] }
    | { kind: 'flag'; items: { emailId: string; prevIsFlagged: boolean }[] }
);

// The one-click moves, each with where it sends a message, what it teaches the spam filter and its toast.
export type OneClickMove = 'archive' | 'spam' | 'notSpam';
const ONE_CLICK_MOVES: Record<OneClickMove, { mailbox: string; train?: SpamTraining; wording: string }> = {
    archive: { mailbox: MAILBOX_ARCHIVE, wording: 'Archived' },
    spam: { mailbox: MAILBOX_JUNK, train: 'spam', wording: 'Reported as spam' },
    notSpam: { mailbox: MAILBOX_INBOX, train: 'ham', wording: 'Marked as not spam' },
};
const UNDO_TRAINING: Record<SpamTraining, SpamTraining> = { spam: 'ham', ham: 'spam' };

// A one-click move of a message already in its target does nothing, so the view stays on it too, and no undo would
// teach the filter the opposite of what the message is.
export function isAlreadyIn(mailbox: string, move: OneClickMove): boolean {
    return ONE_CLICK_MOVES[move].mailbox === mailbox;
}

// A delete from Trash is for good, so it asks first, with the emails it would remove.
type DeleteResult = { needsConfirmation: true; emails: Email[] } | { needsConfirmation: false };

type MailActions = {
    closeDetail: () => void;
    handleRowClick: (emailId: string) => void;
    openCompose: () => void;
    handleDeleteEmail: (mail: Email) => Promise<DeleteResult>;
    confirmDeleteEmails: (pendingEmails: Email[], keepFailed: (failed: Email[]) => void) => Promise<void>;
    handleDeleteEmailsByIds: (emailIds: string[]) => Promise<DeleteResult>;
    handleMoveEmailToFolderById: (emailId: string, folderId: string) => Promise<void>;
    handleMoveEmailsToFolderByIds: (emailIds: string[], folderId: string) => Promise<void>;
    handleArchiveEmailsByIds: (emailIds: string[]) => Promise<void>;
    handleReportSpamByIds: (emailIds: string[]) => Promise<void>;
    handleNotSpamByIds: (emailIds: string[]) => Promise<void>;
    moveEmailByIdOnly: (emailId: string, move: OneClickMove) => Promise<void>;
    deleteEmailByIdOnly: (emailId: string) => Promise<DeleteResult>;
    setReadById: (emailId: string, isRead: boolean, currentIsRead: boolean) => Promise<void>;
    setFlaggedById: (emailId: string, flagged: boolean, currentFlagged: boolean) => Promise<void>;
    setReadByIds: (rows: EmailSummary[], isRead: boolean) => void;
    setFlaggedByIds: (rows: EmailSummary[], flagged: boolean) => void;
    undoLast: () => Promise<void>;
    handleReplyEmail: (emailId: string) => Promise<void>;
    handleReplyAllEmail: (emailId: string) => Promise<void>;
    handleForwardEmail: (emailId: string) => Promise<void>;
    handleSendEmail: (mail: NewDraft, grantAccessRefIds?: string[]) => Promise<void>;
    handleToggleMailRead: (email: Email, isRead: boolean) => void;
    saveDraft: (draft: NewDraft, options?: DraftUpdateOptions) => Promise<EmailDraft>;
    handleDraftIdAssigned: (id: string) => void;
    handleForwardedPartsSaved: () => void;
    isSendPending: boolean;
    imagesLoadedFor: string | null;
    loadRemoteImages: (emailId: string | null) => void;
};

export function useMailActions(): MailActions {
    const { filterType, filterId } = Route.useParams();
    const { mailId } = Route.useSearch();
    const navigate = useNavigate();
    const { user } = useAuth();
    const deleteMail = useDeleteEmail();
    const moveMail = useMoveEmail();
    const toggleMailRead = useToggleReadEmail();
    const toggleMailFlagged = useToggleFlaggedEmail();
    const updateDraft = useUpdateDraft();
    const sendDraftMutation = useSendDraft();
    const getEmailById = useEmailById();

    const lastAction = useRef<Undoable | null>(null);
    // The one message whose remote images the reader shows, until another is loaded.
    const [imagesLoadedFor, setImagesLoadedFor] = useState<string | null>(null);

    const emailsByIds = async (emailIds: readonly string[]) =>
        (await Promise.all(emailIds.map((id) => getEmailById(id)))).filter((e): e is Email => !!e);

    // Reverses the passed snapshot with the raw mutations, or the undo would record itself, so an old toast undoes the
    // action it was shown for. The {...email, isRead/isFlagged: !prev} spread defeats each mutation's own no-op guard.
    const reverse = async (action: Undoable) => {
        if (action.done) return;
        action.done = true;
        for (const item of action.items) {
            const email = await getEmailById(item.emailId);
            if (!email) continue;
            if ('from' in item) moveMail.mutate({ email, mailbox: item.from, train: item.train });
            else if ('prevIsRead' in item)
                toggleMailRead.mutate({ email: { ...email, isRead: !item.prevIsRead }, isRead: item.prevIsRead });
            else
                toggleMailFlagged.mutate({
                    email: { ...email, isFlagged: !item.prevIsFlagged },
                    isFlagged: item.prevIsFlagged,
                });
        }
        toast.success('Undone');
    };

    // The `z` key empties the slot before it reverses what was in it.
    const undoLast = async () => {
        const action = lastAction.current;
        if (!action) return;
        lastAction.current = null;
        await reverse(action);
    };

    // For the destructive moves. The button reverses this snapshot, and the slot clears only when it still holds this
    // action, so `z` won't undo twice.
    const undoToast = (message: string, action: Undoable) => {
        toast.success(message, {
            action: {
                label: 'Undo',
                onClick: () => {
                    if (lastAction.current === action) lastAction.current = null;
                    void reverse(action);
                },
            },
        });
    };

    const detail = useMailDetail();
    // A batch closes the open message only when it is among the emails that went.
    const closeIfAmong = (emails: readonly Email[]) => {
        if (emails.some((e) => e.id === mailId)) detail.close();
    };

    const handleSendEmail = async (mail: NewDraft, grantAccessRefIds?: string[]) => {
        await sendDraftMutation.mutateAsync({ draft: mail, grantAccessRefIds });
        detail.close();
    };

    // Adds ?mailId=... so a reload lands on the same draft. Mode and history state stay, or the EmailDraft remount key
    // would flip and lose the typing. The forwarded parts stay too: that save may have run while one still uploaded.
    const handleDraftIdAssigned = (id: string) => {
        navigate({
            to: Route.fullPath,
            params: { filterType, filterId },
            search: (prev) => ({ ...prev, mailId: id, mode: 'compose' }),
            state: true,
            replace: true,
        });
    };

    // A saved draft holds every part the forward carries, so a reload must not attach them a second time.
    const handleForwardedPartsSaved = () => {
        navigate({
            to: Route.fullPath,
            params: { filterType, filterId },
            search: true,
            state: (prev) => ({ ...prev, forwardedParts: undefined }),
            replace: true,
        });
    };

    const handleDeleteEmail = async (mail: Email): Promise<DeleteResult> => {
        if (mail.mailbox === MAILBOX_TRASH) {
            return { needsConfirmation: true, emails: [mail] };
        }
        await deleteMail.mutateAsync(mail);
        detail.close();
        return { needsConfirmation: false };
    };

    // On a failure, `keepFailed` narrows the dialog to the emails worth another try and the first failure is rethrown.
    // Its mutation already toasted it, so the dialog shows no second message.
    const confirmDeleteEmails = async (pendingEmails: Email[], keepFailed: (failed: Email[]) => void) => {
        const results = await Promise.allSettled(pendingEmails.map((mail) => deleteMail.mutateAsync(mail)));
        closeIfAmong(pendingEmails.filter((_, i) => results[i].status === 'fulfilled'));
        const failures = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
        if (failures.length === 0) return;
        // A refused email, such as one already gone, gets the same no again, so only the others stay for a retry. A
        // refusal closes the dialog, so it is thrown only when no failure is worth another try.
        const retry = pendingEmails.filter((_, i) => {
            const result = results[i];
            return result.status === 'rejected' && !isRefusal(result.reason);
        });
        if (retry.length > 0) keepFailed(retry);
        throw (failures.find((f) => !isRefusal(f.reason)) ?? failures[0]).reason;
    };

    // Built from the fulfilled results only: each mutation reports its own failure, so a partial failure must not claim
    // the full count nor offer to undo what never moved.
    const handleDeleteEmailsByIds = async (emailIds: string[]): Promise<DeleteResult> => {
        const emails = await emailsByIds(emailIds);
        const trashEmails = emails.filter((e) => e.mailbox === MAILBOX_TRASH);
        const nonTrashEmails = emails.filter((e) => e.mailbox !== MAILBOX_TRASH);

        let moved: Email[] = [];
        if (nonTrashEmails.length > 0) {
            const results = await Promise.allSettled(nonTrashEmails.map((mail) => deleteMail.mutateAsync(mail)));
            moved = nonTrashEmails.filter((_, i) => results[i].status === 'fulfilled');
            if (moved.length > 0) {
                const action: Undoable = {
                    kind: 'move',
                    items: moved.map((e) => ({ emailId: e.id, from: e.mailbox })),
                };
                lastAction.current = action;
                undoToast(`${moved.length} moved to Trash`, action);
            }
        }
        if (trashEmails.length > 0) {
            return { needsConfirmation: true, emails: trashEmails };
        }
        closeIfAmong(moved);
        return { needsConfirmation: false };
    };

    const handleMoveEmailToFolderById = async (emailId: string, folderId: string) => {
        const email = await getEmailById(emailId);
        if (!email) return;
        await moveMail.mutateAsync({ email, mailbox: folderId });
        detail.close();
    };

    const handleMoveEmailsToFolderByIds = async (emailIds: string[], folderId: string) => {
        const emails = await emailsByIds(emailIds);
        const results = await Promise.allSettled(
            emails.map((mail) => moveMail.mutateAsync({ email: mail, mailbox: folderId })),
        );
        closeIfAmong(emails.filter((_, i) => results[i].status === 'fulfilled'));
    };

    // One toast and one Undoable for every message that moved.
    const moveEmailsByIdsWithUndo = async (emailIds: string[], move: OneClickMove) => {
        const { mailbox, train, wording } = ONE_CLICK_MOVES[move];
        const emails = (await emailsByIds(emailIds)).filter((e) => !isAlreadyIn(e.mailbox, move));
        const results = await Promise.allSettled(
            emails.map((mail) => moveMail.mutateAsync({ email: mail, mailbox, train })),
        );
        const moved = emails.filter((_, i) => results[i].status === 'fulfilled');
        if (moved.length > 0) {
            const undoTrain = train && UNDO_TRAINING[train];
            const action: Undoable = {
                kind: 'move',
                items: moved.map((e) => ({ emailId: e.id, from: e.mailbox, train: undoTrain })),
            };
            lastAction.current = action;
            undoToast(`${moved.length} ${wording.toLowerCase()}`, action);
        }
        closeIfAmong(moved);
    };

    // The undo slot is taken at once, so `z` undoes the latest action. mutateAsync, since mutate's own callbacks fire
    // only for the latest call, and a quick second key would drop the first toast and the slot's release.
    const moveEmailByIdOnly = async (emailId: string, move: OneClickMove) => {
        const { mailbox, train, wording } = ONE_CLICK_MOVES[move];
        const email = await getEmailById(emailId);
        if (!email || isAlreadyIn(email.mailbox, move)) return;
        const action: Undoable = {
            kind: 'move',
            items: [{ emailId, from: email.mailbox, train: train && UNDO_TRAINING[train] }],
        };
        lastAction.current = action;
        const moved = await moveMail.mutateAsync({ email, mailbox, train }).then(
            () => true,
            () => false,
        );
        if (!moved) {
            if (lastAction.current === action) lastAction.current = null;
            return;
        }
        undoToast(wording, action);
    };

    const deleteEmailByIdOnly = async (emailId: string): Promise<DeleteResult> => {
        const email = await getEmailById(emailId);
        if (!email) return { needsConfirmation: false };
        if (email.mailbox === MAILBOX_TRASH) return { needsConfirmation: true, emails: [email] };
        // The undo slot is taken at once, so `z` undoes the latest action. The toast waits for the delete, and a failed
        // delete gives the slot up.
        const action: Undoable = { kind: 'move', items: [{ emailId, from: email.mailbox }] };
        lastAction.current = action;
        void deleteMail.mutateAsync(email).then(
            () => undoToast('Moved to Trash', action),
            () => {
                if (lastAction.current === action) lastAction.current = null;
            },
        );
        return { needsConfirmation: false };
    };

    // The detail can carry a stale flag (staleTime: Infinity), which would make the mutation's own no-op guard skip a
    // real change. So this pre-guards on the fresh value and overwrites the detail's field with it.
    const setReadById = async (emailId: string, isRead: boolean, currentIsRead: boolean) => {
        if (currentIsRead === isRead) return;
        const email = await getEmailById(emailId);
        if (!email) return;
        toggleMailRead.mutate({ email: { ...email, isRead: currentIsRead }, isRead });
        lastAction.current = { kind: 'read', items: [{ emailId, prevIsRead: currentIsRead }] };
    };

    const setFlaggedById = async (emailId: string, flagged: boolean, currentFlagged: boolean) => {
        if (currentFlagged === flagged) return;
        const email = await getEmailById(emailId);
        if (!email) return;
        toggleMailFlagged.mutate({ email: { ...email, isFlagged: currentFlagged }, isFlagged: flagged });
        lastAction.current = { kind: 'flag', items: [{ emailId, prevIsFlagged: currentFlagged }] };
    };

    // Records one Undoable holding every changed item, so `z` reverts all of them. The rows are what the mutation
    // wants, so a select-all fetches nothing.
    const setReadByIds = (rows: EmailSummary[], isRead: boolean) => {
        const undoItems: { emailId: string; prevIsRead: boolean }[] = [];
        for (const row of rows) {
            if (row.isRead === isRead) continue;
            toggleMailRead.mutate({ email: row, isRead });
            undoItems.push({ emailId: row.id, prevIsRead: row.isRead });
        }
        if (undoItems.length > 0) lastAction.current = { kind: 'read', items: undoItems };
    };

    const setFlaggedByIds = (rows: EmailSummary[], flagged: boolean) => {
        const undoItems: { emailId: string; prevIsFlagged: boolean }[] = [];
        for (const row of rows) {
            if (row.isFlagged === flagged) continue;
            toggleMailFlagged.mutate({ email: row, isFlagged: flagged });
            undoItems.push({ emailId: row.id, prevIsFlagged: row.isFlagged });
        }
        if (undoItems.length > 0) lastAction.current = { kind: 'flag', items: undoItems };
    };

    // flattenAddresses expands RFC 2822 groups: a bare group container has no address, and would reach the composer as
    // `Team <>` and fail the send-path canonicaliser.
    const reply = async (emailId: string, all: boolean) => {
        const email = await getEmailById(emailId);
        if (!email) return;
        const sender = email.replyTo || email.from;
        const myEmail = user?.email?.toLowerCase();
        const everyone = [sender, email.to, email.cc]
            .flatMap((field) => (Array.isArray(field) ? field : [field]))
            .flatMap((field) => flattenAddresses(field?.value))
            .filter((addr) => addr.address.toLowerCase() !== myEmail);
        const prior = email.references ? (Array.isArray(email.references) ? email.references : [email.references]) : [];
        detail.open({
            prefillDraft: {
                ...createDraftEmail({
                    to: all ? { value: everyone, text: '' } : sender,
                    subject: replySubject(email.subject),
                    html: formatEmailQuote(email),
                    ...(email.messageId && { inReplyTo: email.messageId, references: [...prior, email.messageId] }),
                }),
                repliedToId: email.id,
            },
        });
    };

    const handleForwardEmail = async (emailId: string) => {
        const email = await getEmailById(emailId);
        if (!email || !user) return;
        // Every part the reader shows as a chip goes along, an inline image included: the quote drops images.
        detail.open({
            prefillDraft: createDraftEmail({ subject: `FW: ${email.subject}`, html: formatEmailQuote(email) }),
            forwardedParts: email.attachments
                .filter(isListedFile)
                .map(({ index, filename, contentType, size }) =>
                    subjectFromMailAttachment(user.id, email.id, index, { filename, contentType, size }),
                ),
        });
    };

    const handleToggleMailRead = (email: Email, isRead: boolean) => {
        toggleMailRead.mutate({ email, isRead });
    };

    return {
        closeDetail: detail.close,
        handleRowClick: detail.open,
        openCompose: () => detail.open({}),
        handleDeleteEmail,
        confirmDeleteEmails,
        handleDeleteEmailsByIds,
        handleMoveEmailToFolderById,
        handleMoveEmailsToFolderByIds,
        handleArchiveEmailsByIds: (emailIds: string[]) => moveEmailsByIdsWithUndo(emailIds, 'archive'),
        handleReportSpamByIds: (emailIds: string[]) => moveEmailsByIdsWithUndo(emailIds, 'spam'),
        handleNotSpamByIds: (emailIds: string[]) => moveEmailsByIdsWithUndo(emailIds, 'notSpam'),
        moveEmailByIdOnly,
        deleteEmailByIdOnly,
        setReadById,
        setFlaggedById,
        setReadByIds,
        setFlaggedByIds,
        undoLast,
        handleReplyEmail: (emailId: string) => reply(emailId, false),
        handleReplyAllEmail: (emailId: string) => reply(emailId, true),
        handleForwardEmail,
        handleSendEmail,
        handleToggleMailRead,
        saveDraft: (draft: NewDraft, options: DraftUpdateOptions = {}) =>
            updateDraft.mutateAsync({ draft, ...options }),
        handleDraftIdAssigned,
        handleForwardedPartsSaved,
        isSendPending: sendDraftMutation.isPending,
        imagesLoadedFor,
        loadRemoteImages: setImagesLoadedFor,
    };
}

// The composer has no image node, so a quote carries text and links only.
function formatEmailQuote(email: Email): string {
    const from = email.from?.value[0];
    // The server sanitizes the HTML when it parses the message, and the plain text is escaped here, so both are
    // safe in the blockquote.
    const content = email.html || (email.text ? escapeHtml(email.text).replace(/\n/g, '<br>') : '');
    return formatReplyQuote({ name: from?.name || '', address: from?.address || '' }, email.date, content);
}

function replySubject(subject: string): string {
    return subject.startsWith('RE:') ? subject : `RE: ${subject}`;
}
