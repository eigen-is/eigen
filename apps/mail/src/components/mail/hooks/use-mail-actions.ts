// The actions the mail route offers on messages: open and close through useMailDetail, move, delete, flag and read,
// each one request for the whole selection, with a one-step undo, plus reply, reply all and forward, which open the
// composer prefilled through history state. An open draft saves its last edit before it goes, a draft opened again waits
// for the save its composer left, and a finished send closes only its own mail. The route and its keyboard shortcuts
// both call them, so a button and a key do the same thing.

import { useLocation, useNavigate } from '@tanstack/react-router';
import { rethrowUntoasted } from '@workspace/lib/api-error';
import {
    canReportSpam,
    MAILBOX_ARCHIVE,
    MAILBOX_INBOX,
    MAILBOX_JUNK,
    MAILBOX_TRASH,
} from '@workspace/lib/constants/mailboxes';
import { subjectFromMailAttachment } from '@workspace/lib/file-subject';
import { escapeHtml } from '@workspace/lib/html';
import {
    createDraftEmail,
    flattenAddresses,
    formatReplyQuote,
    mailAccountAddresses,
    useDeleteEmails,
    useEmailById,
    useIsDraftSaving,
    useMailAccount,
    useMoveEmails,
    useSendDraft,
    useSetEmailFlags,
    useUpdateDraft,
} from '@workspace/lib/mail';
import type {
    DraftUpdateOptions,
    Email,
    EmailDraft,
    EmailSummary,
    NewDraft,
    SendDraftOptions,
} from '@workspace/lib/types/mail';
import { isListedFile } from '@workspace/lib/types/mail';
import { cleanAddress } from '@workspace/lib/validation';
import type { RefObject } from 'react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { Route } from '../../../routes/_auth.$ownerId.$mailbox';
import type { EmailDraftHandle } from '../email-draft';
import { useMailDetail } from './use-mail-detail';

// The undo slot's one action, with what it takes to go back. `done` stops a second reverse, such as by `z` and then the
// toast's Undo, and `answered` settles once the server answered the action.
type Reversible = { done?: boolean; answered: Promise<unknown> };
type MoveUndo = Reversible & { kind: 'move'; items: { emailId: string; from: string }[] };
type Undoable = MoveUndo | (Reversible & { kind: 'flags'; ids: string[]; read?: boolean; flagged?: boolean });

// The one-click moves, each with where it sends a message and its toast.
export type OneClickMove = 'archive' | 'spam' | 'notSpam';
const ONE_CLICK_MOVES: Record<OneClickMove, { mailbox: string; wording: string }> = {
    archive: { mailbox: MAILBOX_ARCHIVE, wording: 'Archived' },
    spam: { mailbox: MAILBOX_JUNK, wording: 'Reported as spam' },
    notSpam: { mailbox: MAILBOX_INBOX, wording: 'Marked as not spam' },
};

// A one-click key on a message already in its target, or on our own mail as spam, does nothing, so the view stays.
export function canMoveOneClick(mailbox: string, move: OneClickMove): boolean {
    return move === 'spam' ? canReportSpam(mailbox) : ONE_CLICK_MOVES[move].mailbox !== mailbox;
}

// A delete from Trash is for good, so it asks first, with the emails it would remove.
export type DeleteResult = { needsConfirmation: true; emails: EmailSummary[] } | { needsConfirmation: false };

type MailActions = {
    detailKey: string | undefined;
    awaitsClosingSave: boolean;
    composerRef: RefObject<EmailDraftHandle | null>;
    saveComposer: () => void;
    closeDetail: () => void;
    handleRowClick: (emailId: string) => void;
    openCompose: () => void;
    confirmDeleteEmails: (pendingEmails: readonly EmailSummary[]) => Promise<void>;
    handleDeleteEmailsByIds: (emailIds: readonly string[]) => DeleteResult;
    handleMoveEmailsToFolderByIds: (emailIds: readonly string[], folderId: string) => void;
    handleArchiveEmailsByIds: (emailIds: readonly string[]) => void;
    handleReportSpamByIds: (emailIds: readonly string[]) => void;
    handleNotSpamByIds: (emailIds: readonly string[]) => void;
    moveEmailByIdOnly: (emailId: string, move: OneClickMove) => void;
    deleteEmailByIdOnly: (emailId: string) => DeleteResult;
    handleSetReadByIds: (emailIds: readonly string[], isRead: boolean) => void;
    setReadByIds: (rows: readonly EmailSummary[], isRead: boolean) => void;
    setFlaggedByIds: (rows: readonly EmailSummary[], flagged: boolean) => void;
    undoLast: () => void;
    handleReplyEmail: (emailId: string) => Promise<void>;
    handleReplyAllEmail: (emailId: string) => Promise<void>;
    handleForwardEmail: (emailId: string) => Promise<void>;
    handleSendEmail: (mail: NewDraft, options: SendDraftOptions) => Promise<void>;
    handleToggleMailRead: (email: Email, isRead: boolean) => void;
    saveDraft: (draft: NewDraft, options?: DraftUpdateOptions) => Promise<EmailDraft>;
    handleDraftIdAssigned: (id: string) => void;
    handleForwardedPartsSaved: () => void;
    isSendPending: boolean;
    imagesLoadedFor: string | null;
    loadRemoteImages: (emailId: string | null) => void;
};

// `shown` is every row the page shows and the open message: an action finds its emails there, so it sends one request
// and asks the server for no message first.
export function useMailActions(shown: readonly EmailSummary[]): MailActions {
    const { mailbox } = Route.useParams();
    const { mailId, mode } = Route.useSearch();
    const { composeSessionKey } = useLocation().state;
    const navigate = useNavigate();
    const account = useMailAccount();
    const { ownerId } = account;
    const moveMails = useMoveEmails();
    const deleteMails = useDeleteEmails();
    const setFlags = useSetEmailFlags();
    const updateDraft = useUpdateDraft();
    const sendDraftMutation = useSendDraft();
    const getEmailById = useEmailById();

    const composerRef = useRef<EmailDraftHandle>(null);
    const lastAction = useRef<Undoable | null>(null);
    // The one message whose remote images the reader shows, until another is loaded.
    const [imagesLoadedFor, setImagesLoadedFor] = useState<string | null>(null);

    const rowsOf = (ids: readonly string[]): EmailSummary[] => {
        const byId = new Map(shown.map((e) => [e.id, e]));
        return ids.flatMap((id) => byId.get(id) ?? []);
    };

    // A draft that goes takes its composer's last edit along. A save puts a draft back in Drafts, so it comes before the
    // move or delete, and when it fails the draft stays.
    const saveIfOpen = async (ids: readonly string[]) => {
        if (mailId && ids.includes(mailId)) await composerRef.current?.save();
    };
    const moveSaved = async (ids: readonly string[], mailbox: string) => {
        await saveIfOpen(ids);
        return moveMails.mutateAsync({ ids, mailbox });
    };

    // The raw mutations, or the undo would record itself. It waits for the action's answer, or an undo pressed at once
    // could reach the server first.
    const reverse = (action: Undoable) => {
        if (action.done) return;
        action.done = true;
        void action.answered.then(() => {
            if (action.kind === 'move') {
                for (const [from, items] of Map.groupBy(action.items, (item) => item.from)) {
                    moveMails.mutate({ ids: items.map((item) => item.emailId), mailbox: from });
                }
            } else {
                setFlags.mutate({ ids: action.ids, read: action.read, flagged: action.flagged });
            }
        });
        toast.success('Undone');
    };

    // The `z` key empties the slot before it reverses what was in it.
    const undoLast = () => {
        const action = lastAction.current;
        if (!action) return;
        lastAction.current = null;
        reverse(action);
    };

    // For the destructive moves. The button reverses this snapshot, and the slot clears only when it still holds this
    // action, so `z` won't undo twice.
    const undoToast = (message: string, action: Undoable) => {
        toast.success(message, {
            action: {
                label: 'Undo',
                onClick: () => {
                    if (lastAction.current === action) lastAction.current = null;
                    reverse(action);
                },
            },
        });
    };

    // The slot is taken at once, so `z` undoes the latest action. The answer then cuts the undo down to what moved, and
    // a move of which nothing succeeded gives the slot up.
    const moveWithUndo = (rows: readonly EmailSummary[], mailbox: string, wording: string) => {
        if (rows.length === 0) return;
        const giveUp = () => {
            action.items = [];
            if (lastAction.current === action) lastAction.current = null;
        };
        const ids = rows.map((e) => e.id);
        const answered = moveSaved(ids, mailbox).then(({ failed }) => {
            const stayed = new Set(failed.map((f) => f.id));
            action.items = action.items.filter((item) => !stayed.has(item.emailId));
            const moved = action.items.length;
            if (moved === 0) return giveUp();
            undoToast(moved === 1 ? wording : `${moved} ${wording.charAt(0).toLowerCase()}${wording.slice(1)}`, action);
        }, giveUp);
        const action: MoveUndo = {
            kind: 'move',
            items: rows.map((e) => ({ emailId: e.id, from: e.mailbox })),
            answered,
        };
        lastAction.current = action;
    };

    const moveOneClick = (rows: readonly EmailSummary[], move: OneClickMove): EmailSummary[] => {
        const { mailbox, wording } = ONE_CLICK_MOVES[move];
        const moving = rows.filter((e) => canMoveOneClick(e.mailbox, move));
        moveWithUndo(moving, mailbox, wording);
        return moving;
    };

    // Emails in Trash go for good, so they wait for the confirm; the rest move to Trash at once.
    const deleteRows = (rows: readonly EmailSummary[]): DeleteResult => {
        const inTrash = rows.filter((e) => e.mailbox === MAILBOX_TRASH);
        moveWithUndo(
            rows.filter((e) => e.mailbox !== MAILBOX_TRASH),
            MAILBOX_TRASH,
            'Moved to Trash',
        );
        return inTrash.length > 0 ? { needsConfirmation: true, emails: inTrash } : { needsConfirmation: false };
    };

    const detail = useMailDetail();
    // What the detail column shows: a message by its id, or one compose session, also once auto-save gave it an id.
    const detailKey = mode === 'compose' ? `compose-${composeSessionKey ?? 'fresh'}` : mailId;
    const detailKeyRef = useRef(detailKey);
    detailKeyRef.current = detailKey;
    // The composer reads its draft only as it mounts, and one that just closed on this draft may still be saving it.
    // So a draft that is not on screen yet waits for that answer, and one that is on screen never waits again.
    const draftSaving = useIsDraftSaving(mailId);
    const [shownKey, setShownKey] = useState<string>();
    const awaitsClosingSave = draftSaving && shownKey !== detailKey;
    const nextShownKey = awaitsClosingSave ? undefined : detailKey;
    if (shownKey !== nextShownKey) setShownKey(nextShownKey);
    // A batch closes the open message at once when it is among the emails that go. A single message's key moves on to
    // the next message itself.
    const closeIfAmong = (ids: readonly string[]) => {
        if (mailId && ids.includes(mailId)) detail.close();
    };

    const handleSendEmail = async (mail: NewDraft, options: SendDraftOptions) => {
        await sendDraftMutation.mutateAsync({ draft: mail, ...options });
        // The user may have opened another mail while this one went out.
        if (detailKeyRef.current === detailKey) detail.close();
    };

    // Adds ?mailId=... so a reload lands on the same draft. Mode and history state stay, or the EmailDraft remount key
    // would flip and lose the typing. The forwarded parts stay too: that save may have run while one still uploaded.
    const handleDraftIdAssigned = (id: string) => {
        navigate({
            to: Route.fullPath,
            params: { ownerId, mailbox },
            search: (prev) => ({ ...prev, mailId: id, mode: 'compose' }),
            state: true,
            replace: true,
        });
    };

    // A saved draft holds every part the forward carries, so a reload must not attach them a second time.
    const handleForwardedPartsSaved = () => {
        navigate({
            to: Route.fullPath,
            params: { ownerId, mailbox },
            search: true,
            state: (prev) => ({ ...prev, forwardedParts: undefined }),
            replace: true,
        });
    };

    const handleDeleteEmailsByIds = (emailIds: readonly string[]): DeleteResult => {
        const rows = rowsOf(emailIds);
        const result = deleteRows(rows);
        closeIfAmong(rows.filter((e) => e.mailbox !== MAILBOX_TRASH).map((e) => e.id));
        return result;
    };

    // Rows already as asked are left out, and one Undoable holds every row the request changes. The hook toasts a
    // failed change, so its undo only waits for the answer.
    const setReadByIds = (rows: readonly EmailSummary[], isRead: boolean) => {
        const ids = rows.filter((e) => e.isRead !== isRead).map((e) => e.id);
        if (ids.length === 0) return;
        lastAction.current = {
            kind: 'flags',
            ids,
            read: !isRead,
            answered: setFlags.mutateAsync({ ids, read: isRead }).catch(() => {}),
        };
    };

    const setFlaggedByIds = (rows: readonly EmailSummary[], flagged: boolean) => {
        const ids = rows.filter((e) => e.isFlagged !== flagged).map((e) => e.id);
        if (ids.length === 0) return;
        lastAction.current = {
            kind: 'flags',
            ids,
            flagged: !flagged,
            answered: setFlags.mutateAsync({ ids, flagged }).catch(() => {}),
        };
    };

    // flattenAddresses expands RFC 2822 groups: a bare group container has no address, and would reach the composer
    // as `Team <>` and fail the send-path canonicalizer.
    const reply = async (emailId: string, all: boolean) => {
        const email = await getEmailById(emailId);
        if (!email) return;
        const sender = email.replyTo || email.from;
        const recipients = [email.to, email.cc].flat().flatMap((field) => flattenAddresses(field?.value));
        const sentTo = new Set(recipients.map((a) => cleanAddress(a.address)));
        // With two of the account's addresses on the mail, nothing says which one the sender meant.
        const answered = mailAccountAddresses(account).filter((a) => sentTo.has(cleanAddress(a)));
        const from = answered.length === 1 ? answered[0] : account.address;
        const mine = new Set(mailAccountAddresses(account).map(cleanAddress));
        const everyone = [...flattenAddresses(sender?.value), ...recipients].filter(
            (addr) => !mine.has(cleanAddress(addr.address)),
        );
        const prior = email.references ? (Array.isArray(email.references) ? email.references : [email.references]) : [];
        detail.open({
            prefillDraft: {
                ...createDraftEmail({
                    from: { value: [{ name: '', address: from }], text: '' },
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
        if (!email) return;
        // Every part the reader shows as a chip goes along, an inline image included: the quote drops images.
        detail.open({
            prefillDraft: createDraftEmail({ subject: `FW: ${email.subject}`, html: formatEmailQuote(email) }),
            forwardedParts: email.attachments
                .filter(isListedFile)
                .map(({ index, filename, contentType, size }) =>
                    subjectFromMailAttachment(ownerId, email.id, index, { filename, contentType, size }),
                ),
        });
    };

    const handleToggleMailRead = (email: Email, isRead: boolean) => {
        setFlags.mutate({ ids: [email.id], read: isRead });
    };

    return {
        detailKey,
        awaitsClosingSave,
        composerRef,
        saveComposer: () => void composerRef.current?.save().catch(rethrowUntoasted),
        closeDetail: detail.close,
        handleRowClick: detail.open,
        openCompose: () => detail.open({}),
        confirmDeleteEmails: async (pendingEmails) => {
            const ids = pendingEmails.map((e) => e.id);
            await saveIfOpen(ids);
            const { failed } = await deleteMails.mutateAsync({ ids });
            const kept = new Set(failed.map((f) => f.id));
            closeIfAmong(ids.filter((id) => !kept.has(id)));
        },
        handleDeleteEmailsByIds,
        handleMoveEmailsToFolderByIds: (emailIds, folderId) => {
            moveSaved(emailIds, folderId).catch(rethrowUntoasted);
            closeIfAmong(emailIds);
        },
        handleArchiveEmailsByIds: (emailIds) =>
            closeIfAmong(moveOneClick(rowsOf(emailIds), 'archive').map((e) => e.id)),
        handleReportSpamByIds: (emailIds) => closeIfAmong(moveOneClick(rowsOf(emailIds), 'spam').map((e) => e.id)),
        handleNotSpamByIds: (emailIds) => closeIfAmong(moveOneClick(rowsOf(emailIds), 'notSpam').map((e) => e.id)),
        moveEmailByIdOnly: (emailId, move) => {
            moveOneClick(rowsOf([emailId]), move);
        },
        deleteEmailByIdOnly: (emailId) => deleteRows(rowsOf([emailId])),
        handleSetReadByIds: (emailIds, isRead) => setReadByIds(rowsOf(emailIds), isRead),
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
