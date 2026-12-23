// The mail app's one page: a mailbox's message list beside the open message or the composer, in a detail column.
// It reads the mailbox and the message from the URL, whose account the root route provides, and the compose
// prefill from history state. It hands them to the list, the reader and the composer, which share one set of mail
// actions and shortcuts. A line above the list says when Spam deletes mail, that a search shows only its first hits,
// or, in the user's own mailbox, that their away reply is on. A folder list that arrives without the folder on screen
// sends the tab to the Inbox.

import { createFileRoute, useLocation, useNavigate } from '@tanstack/react-router';
import { AppError, isRefusal } from '@workspace/lib/api-error';
import { useAuth } from '@workspace/lib/auth';
import { JUNK_MAX_AGE_DAYS } from '@workspace/lib/constants/mail';
import { canonicalMailbox, MAILBOX_INBOX, MAILBOX_JUNK, mailboxRouteSegment } from '@workspace/lib/constants/mailboxes';
import { usePathInfos } from '@workspace/lib/drive';
import {
    isMailboxBeingDeleted,
    useEmail,
    useEmails,
    useMailAccount,
    useMailboxes,
    useMailboxesBeingDeleted,
} from '@workspace/lib/mail';
import { isSearchQueryEnabled, parseSearchFilters, useSearchQuery } from '@workspace/lib/search';
import { useSpaceSettings } from '@workspace/lib/space';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { EmailSummary, MaildirMailbox } from '@workspace/lib/types/mail';
import { isEmailDraft } from '@workspace/lib/types/mail';
import type { SearchQuery } from '@workspace/lib/types/search';
import { awayReplyState } from '@workspace/lib/types/settings';
import { cleanAddress } from '@workspace/lib/validation';
import { Button } from '@workspace/ui/components/button';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { EmptyState, ErrorState, ListDetailLayout, LoadingState } from '@workspace/ui/components/layout/app';
import { useDialogValue } from '@workspace/ui/hooks/use-dialog-value';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { AwayReplyNotice } from '../components/mail/away-reply-notice';
import { EmailDetail, EmailDetailToolbar } from '../components/mail/email-detail';
import { EmailDraft, EmailDraftToolbar } from '../components/mail/email-draft';
import { EmailList, EmailListToolbar } from '../components/mail/email-list';
import { FolderDialog } from '../components/mail/folder-dialog';
import type { DeleteResult, OneClickMove } from '../components/mail/hooks/use-mail-actions';
import { useMailActions } from '../components/mail/hooks/use-mail-actions';
import { useMailList } from '../components/mail/hooks/use-mail-list';
import { useMailShortcuts } from '../components/mail/hooks/use-mail-shortcuts';
import { MailShortcutsDialog } from '../components/mail/mail-shortcuts-dialog';

// The most messages one search lists, the search route's own maximum.
const SEARCH_LIMIT = 50;

type MailSearchParams = {
    mailId?: string;
    mode?: string;
    to?: string;
    // `<ownerId>/<mountId>/<pathId>,…`: Drive items to attach, sent by another app's Mail to….
    attach?: string;
    // A search hit's terms, highlighted in each email the user opens. The list is not filtered by it.
    q?: string;
};

export const Route = createFileRoute('/_auth/$ownerId/$mailbox')({
    component: MailRoute,
    validateSearch: (search: Record<string, unknown>): MailSearchParams => ({
        mailId: typeof search.mailId === 'string' ? search.mailId : undefined,
        // mode stays 'compose' once auto-save gives a new draft its mailId, so the composer keeps its session.
        mode: typeof search.mode === 'string' ? search.mode : undefined,
        to: typeof search.to === 'string' ? cleanAddress(search.to) : undefined,
        attach: typeof search.attach === 'string' ? search.attach : undefined,
        q: typeof search.q === 'string' ? search.q : undefined,
    }),
});

function MailRoute() {
    const { mailbox } = Route.useParams();
    const { ownerId } = useMailAccount();
    const { user } = useAuth();
    const { mailId, mode, to, attach, q } = Route.useSearch();
    const navigate = useNavigate();
    // Reply, Forward and Compose hand the composer its prefill through history state.
    const { prefillDraft, forwardedParts } = useLocation().state;

    const {
        data: selectedEmail = null,
        isPending: isEmailPending,
        isFetching: isEmailFetching,
        error: emailError,
        refetch: refetchEmail,
    } = useEmail(mailId);
    // The composer reads its draft only as it mounts, so after a reload it waits too. The id auto-save adds mid-session
    // comes with the saved draft already in the cache, so it never waits here.
    const isMissing = !!mailId && !selectedEmail;

    // The composer applies its Drive attachments once, so the list waits until every ?attach= item has resolved.
    const attachRefs = useMemo(() => parseAttachRefs(attach), [attach]);
    const pathQueries = usePathInfos(attachRefs);
    const allSettled = attachRefs.length > 0 && pathQueries.every((query) => !query.isPending);
    const initialDriveAttachments = useMemo<DrivePath[] | undefined>(() => {
        if (!allSettled) return undefined;
        const paths = pathQueries.map((query) => query.data).filter((path): path is DrivePath => !!path);
        return paths.length > 0 ? paths : undefined;
    }, [allSettled, pathQueries]);

    // Drop ?attach= once resolved, or a reload or auto-save's ?mailId rewrite would attach the items again. It stays while
    // the composer waits for its draft, which has to attach them first.
    useEffect(() => {
        if (!allSettled || isMissing) return;
        navigate({
            to: Route.fullPath,
            params: { ownerId, mailbox },
            search: (prev) => ({ ...prev, attach: undefined }),
            state: true,
            replace: true,
        });
    }, [allSettled, isMissing, navigate, ownerId, mailbox]);

    const [searchQuery, setSearchQuery] = useState('');
    const deleteDialog = useDialogValue<EmailSummary[]>();
    const pendingDeleteEmails = deleteDialog.value;
    const {
        emails,
        fetchNextPage,
        hasNextPage,
        isFetchingNextPage,
        isLoading: isEmailsLoading,
        error: emailsError,
    } = useEmails(mailbox);
    const { data: loadedMailboxes } = useMailboxes();
    const beingDeleted = useMailboxesBeingDeleted();
    // Move to folder offers no folder whose delete runs, as the sidebar shows none.
    const mailboxes = useMemo(
        () => (loadedMailboxes ?? []).filter((box) => !isMailboxBeingDeleted(box.path, beingDeleted)),
        [loadedMailboxes, beingDeleted],
    );
    // The messages New folder in Move to folder moves into the folder it makes.
    const newFolderDialog = useDialogValue<string[]>();
    const newFolderIds = newFolderDialog.value;

    // Only an arriving list decides, never a new URL: a rename in this tab moves the URL before the list that names the
    // new folder comes. The search stays, so an open message or composer stays open.
    const leaveIfGone = useEffectEvent((list: readonly MaildirMailbox[]) => {
        if (list.some((box) => box.path === canonicalMailbox(mailbox))) return;
        navigate({
            to: Route.fullPath,
            params: { ownerId, mailbox: mailboxRouteSegment(MAILBOX_INBOX) },
            search: true,
            replace: true,
        });
    });
    useEffect(() => {
        if (loadedMailboxes) leaveIfGone(loadedMailboxes);
    }, [loadedMailboxes]);
    const { data: spaceSettings } = useSpaceSettings();
    const signatureHtml = spaceSettings?.email?.signatures?.[0]?.html;
    // Only the user's own mailbox, as a team's mailbox has no away reply, and only until its last day has passed.
    const ownReply = ownerId === user?.id ? spaceSettings?.email?.awayReply : undefined;
    const replyState = awayReplyState(ownReply, Date.now());
    const awayReply = replyState === 'scheduled' || replyState === 'running' ? ownReply : undefined;

    // Search asks the server's index for this mailbox, and its results replace the paged list while it runs.
    const search: SearchQuery = {
        ...parseSearchFilters(searchQuery),
        ownerId,
        sources: ['mail'],
        mailbox,
        limit: SEARCH_LIMIT,
    };
    const isSearching = isSearchQueryEnabled(search);
    const { data: searchData, isLoading: isSearchLoading, error: searchError } = useSearchQuery(search);
    const listEmails = isSearching ? (searchData?.mail ?? []) : emails;
    const isListLoading = isSearching ? isSearchLoading : isEmailsLoading;

    // The open message may be missing from the list, such as one opened from a notification.
    const actions = useMailActions(selectedEmail ? [selectedEmail, ...listEmails] : listEmails);

    // The ordered rows, selection and cursor live here, not in EmailList, so the shortcuts act on the list shown.
    const { orderedEmails, selection, cursorIndex, setCursorIndex, setCursorById } = useMailList({
        emails: listEmails,
        activeId: mailId,
    });

    // Opening a row also selects it, so the batch keys act on the message the user is reading.
    const openEmail = (emailId: string) => {
        selection.setSelection([emailId]);
        actions.handleRowClick(emailId);
    };

    // The keyboard shortcuts are opt-in, and inert while composing or while their help is open.
    const shortcutsEnabled = spaceSettings?.email?.keyboardShortcuts ?? false;
    const autoAdvance = spaceSettings?.email?.autoAdvance ?? 'older';
    const isComposing = mode === 'compose' || !!selectedEmail?.isDraft;
    const searchInputRef = useRef<HTMLInputElement>(null);
    // Delete and Backspace act only while focus is inside this element.
    const mailSurfaceRef = useRef<HTMLDivElement>(null);
    const [helpOpen, setHelpOpen] = useState(false);

    const confirmIfNeeded = (result: DeleteResult) => {
        if (result.needsConfirmation) deleteDialog.openDialog(result.emails);
    };

    // False when the Trash confirm opened instead, so the view moves on only after a real delete.
    const requestDeleteById = (emailId: string) => {
        const result = actions.deleteEmailByIdOnly(emailId);
        confirmIfNeeded(result);
        return !result.needsConfirmation;
    };

    // The move or delete is not awaited: waiting for the round trip would leave the actioned email on screen.
    // So the next email to open is picked before it starts.
    const actOnOpenEmail = (action: OneClickMove | 'delete') => {
        const id = mailId;
        if (!id) return;
        const idx = orderedEmails.findIndex((e) => e.id === id);
        // An open email missing from the list goes back to the list, not to the top row.
        const landId =
            idx < 0 || autoAdvance === 'list'
                ? undefined
                : autoAdvance === 'older'
                  ? orderedEmails[idx + 1]?.id
                  : orderedEmails[idx - 1]?.id;
        if (action === 'delete') {
            if (!requestDeleteById(id)) return;
        } else {
            actions.moveEmailByIdOnly(id, action);
        }
        if (landId) openEmail(landId);
        else actions.closeDetail();
    };

    useMailShortcuts({
        orderedEmails,
        cursorIndex,
        setCursorIndex,
        setCursorById,
        selection,
        surfaceRef: mailSurfaceRef,
        isComposing,
        helpOpen,
        shortcutsEnabled,
        openEmailId: mailId,
        onRowClick: openEmail,
        closeDetail: actions.closeDetail,
        navigateToMailbox: (target: string) =>
            navigate({ to: Route.fullPath, params: { ownerId, mailbox: target }, search: {} }),
        onCompose: actions.openCompose,
        focusSearch: () => searchInputRef.current?.focus(),
        openHelp: () => setHelpOpen((o) => !o),
        actOnOpenEmail,
        requestDeleteById,
        moveEmailByIdOnly: actions.moveEmailByIdOnly,
        setReadByIds: actions.setReadByIds,
        setFlaggedByIds: actions.setFlaggedByIds,
        archiveEmailsByIds: actions.handleArchiveEmailsByIds,
        reportSpamByIds: actions.handleReportSpamByIds,
        deleteEmailsByIds: (emailIds) => confirmIfNeeded(actions.handleDeleteEmailsByIds(emailIds)),
        onReply: actions.handleReplyEmail,
        onReplyAll: actions.handleReplyAllEmail,
        onForward: actions.handleForwardEmail,
        undoLast: actions.undoLast,
    });

    const [filePickerOpen, setFilePickerOpen] = useState(false);
    // isSendPending alone would leave the Send button live for the composer's flush + access probe,
    // so EmailDraft reports that earlier window here and both it and the toolbar read one flag.
    const [preparingSend, setPreparingSend] = useState(false);
    const isSending = actions.isSendPending || preparingSend;
    const [isAttaching, setIsAttaching] = useState(false);
    const showDetail = !!mailId || mode === 'compose';

    const listToolbar = (
        <EmailListToolbar
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            inputRef={searchInputRef}
            onShowShortcuts={() => setHelpOpen(true)}
        />
    );

    // The detail column has nothing to show yet: the message is still fetched, or its draft waits for a closing save.
    const isWaiting = isMissing || actions.awaitsClosingSave;
    const detailToolbar = isWaiting ? null : isComposing ? (
        <EmailDraftToolbar
            onDelete={() => selectedEmail && confirmIfNeeded(actions.handleDeleteEmailsByIds([selectedEmail.id]))}
            onAttach={() => setFilePickerOpen(true)}
            isSending={isSending}
            isAttaching={isAttaching}
            hasId={!!selectedEmail?.id}
        />
    ) : selectedEmail ? (
        <EmailDetailToolbar
            email={selectedEmail}
            isRead={(orderedEmails.find((e) => e.id === selectedEmail.id) ?? selectedEmail).isRead}
            onDelete={() => actOnOpenEmail('delete')}
            onArchive={() => actOnOpenEmail('archive')}
            onReportSpam={() => actOnOpenEmail('spam')}
            onNotSpam={() => actOnOpenEmail('notSpam')}
            onMoveToFolder={(emailId, folderId) => actions.handleMoveEmailsToFolderByIds([emailId], folderId)}
            onNewFolder={newFolderDialog.openDialog}
            onReply={actions.handleReplyEmail}
            onReplyAll={actions.handleReplyAllEmail}
            onForward={actions.handleForwardEmail}
            onSetRead={actions.handleSetReadByIds}
            mailboxes={mailboxes}
        />
    ) : null;

    // Leaving compose is safe: EmailDraft saves the draft on unmount.
    const detail = !showDetail ? null : isWaiting ? (
        isMissing && !isEmailPending ? (
            <UnopenedEmail error={emailError} onRetry={() => refetchEmail()} />
        ) : (
            <LoadingState />
        )
    ) : isComposing ? (
        <EmailDraft
            // A compose session stays mounted across auto-save's URL update. Another draft mounts anew, because the
            // editor reads its content on mount only.
            key={actions.detailKey}
            ref={actions.composerRef}
            email={isEmailDraft(selectedEmail) ? selectedEmail : null}
            prefillDraft={prefillDraft}
            forwardedParts={forwardedParts}
            to={to}
            initialDriveAttachments={initialDriveAttachments}
            driveAttachmentsPending={attachRefs.length > 0}
            signatureHtml={signatureHtml}
            sendDraft={actions.handleSendEmail}
            onAutoSave={actions.saveDraft}
            onDraftIdAssigned={actions.handleDraftIdAssigned}
            onForwardedPartsSaved={actions.handleForwardedPartsSaved}
            isSending={isSending}
            onPreparingSendChange={setPreparingSend}
            onAttachingChange={setIsAttaching}
            filePickerOpen={filePickerOpen}
            onFilePickerOpenChange={setFilePickerOpen}
        />
    ) : selectedEmail ? (
        <EmailDetail
            email={selectedEmail}
            refetching={isEmailFetching}
            toggleMailRead={actions.handleToggleMailRead}
            highlightTerm={q}
            remoteImagesLoaded={actions.imagesLoadedFor === selectedEmail.id}
            onLoadRemoteImages={() => actions.loadRemoteImages(selectedEmail.id)}
        />
    ) : null;

    return (
        <>
            <MailShortcutsDialog open={helpOpen} onOpenChange={setHelpOpen} enabled={shortcutsEnabled} />
            {pendingDeleteEmails && (
                <ConfirmDialog
                    open={deleteDialog.open}
                    onOpenChange={deleteDialog.setOpen}
                    title={
                        pendingDeleteEmails.length === 1
                            ? 'Delete email'
                            : `Delete ${pendingDeleteEmails.length} emails`
                    }
                    description={
                        <>
                            Delete{' '}
                            {pendingDeleteEmails.length > 1 ? (
                                `${pendingDeleteEmails.length} emails`
                            ) : pendingDeleteEmails[0].subject ? (
                                <strong>{pendingDeleteEmails[0].subject}</strong>
                            ) : (
                                'this email'
                            )}
                            ? This cannot be undone.
                        </>
                    }
                    onConfirm={() => actions.confirmDeleteEmails(pendingDeleteEmails)}
                    confirmText="Delete"
                    destructive
                />
            )}
            {newFolderIds && (
                <FolderDialog
                    open={newFolderDialog.open}
                    onOpenChange={newFolderDialog.setOpen}
                    folder={null}
                    onCreated={(folder) => actions.handleMoveEmailsToFolderByIds(newFolderIds, folder.path)}
                />
            )}
            {/* display:contents, so the ref hangs on a real node without changing the layout. The sidebar moves a message
                dropped on a folder and knows no composer, so a drag saves the open draft as it starts. */}
            <div ref={mailSurfaceRef} className="contents" onDragStart={actions.saveComposer}>
                <ListDetailLayout
                    listToolbar={listToolbar}
                    detail={detail}
                    detailToolbar={detailToolbar}
                    onClose={actions.closeDetail}
                    fillDetail
                >
                    <EmailList
                        // A new mailbox or search text scrolls the list to the top. A refined search
                        // that shrinks the results would otherwise keep a scroll offset past the end.
                        resetKey={`${mailbox}:${searchQuery.trim()}`}
                        orderedEmails={orderedEmails}
                        selection={selection}
                        cursorIndex={cursorIndex}
                        setCursorIndex={setCursorIndex}
                        isLoading={isListLoading}
                        error={isSearching ? searchError : emailsError}
                        // Paging only applies to the live mailbox; search returns a single capped set.
                        hasMore={!isSearching && !!hasNextPage}
                        isFetchingMore={isFetchingNextPage}
                        onLoadMore={fetchNextPage}
                        onRowClick={openEmail}
                        activeRowId={mailId}
                        // The same gate the shortcuts layer uses: while the inline composer owns
                        // typing, the list must not grab or reclaim focus.
                        isComposing={isComposing}
                        mailboxes={mailboxes}
                        onDelete={(emailIds) => confirmIfNeeded(actions.handleDeleteEmailsByIds(emailIds))}
                        onArchive={actions.handleArchiveEmailsByIds}
                        onReportSpam={actions.handleReportSpamByIds}
                        onNotSpam={actions.handleNotSpamByIds}
                        onMoveToFolder={actions.handleMoveEmailsToFolderByIds}
                        onNewFolder={newFolderDialog.openDialog}
                        onReply={actions.handleReplyEmail}
                        onReplyAll={actions.handleReplyAllEmail}
                        onForward={actions.handleForwardEmail}
                        onSetRead={actions.handleSetReadByIds}
                        notice={
                            isSearching && listEmails.length === SEARCH_LIMIT
                                ? `Showing first ${SEARCH_LIMIT} results`
                                : canonicalMailbox(mailbox) === MAILBOX_JUNK && !isSearching
                                  ? `Messages that have been in Spam for more than ${JUNK_MAX_AGE_DAYS} days are deleted.`
                                  : awayReply && <AwayReplyNotice reply={awayReply} />
                        }
                    />
                </ListDetailLayout>
            </div>
        </>
    );
}

// The server says why a message doesn't open, such as a busy moment or a draft too large for the composer.
function UnopenedEmail({ error, onRetry }: { error: Error | null; onRetry: () => void }) {
    if (!error || (error instanceof AppError && error.status === 404)) return <EmptyState message="Email not found" />;
    return (
        <ErrorState
            message="Could not open this email."
            detail={error.message}
            action={!isRefusal(error) && <Button onClick={onRetry}>Try again</Button>}
        />
    );
}

function parseAttachRefs(attach: string | undefined): { ownerId: string; mountId: string; pathId: string }[] {
    if (!attach) return [];
    return attach
        .split(',')
        .map((entry) => entry.split('/'))
        .filter((parts): parts is [string, string, string] => parts.length === 3 && parts.every(Boolean))
        .map(([ownerId, mountId, pathId]) => ({ ownerId, mountId, pathId }));
}
