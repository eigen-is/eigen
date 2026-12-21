// One open message: its toolbar of actions, the headers, the body and its attachments. The mail route shows it
// beside the list. Opening an unread message marks it read.

import { getMailMessageDownloadUrl } from '@workspace/lib/api';
import { canReportSpam, MAILBOX_ARCHIVE, MAILBOX_JUNK, MAILBOX_SENT } from '@workspace/lib/constants/mailboxes';
import { useMailAccount } from '@workspace/lib/mail';
import type { Email, MaildirMailbox } from '@workspace/lib/types/mail';
import { isCalendarPart } from '@workspace/lib/types/mail';
import { DropdownMenu, DropdownMenuContent } from '@workspace/ui/components/dropdown-menu';
import { KebabTrigger, Toolbar, TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { MessageView } from '@workspace/ui/components/mail';
import { Separator } from '@workspace/ui/components/separator';
import { printDocument } from '@workspace/ui/lib/print-element';
import { AlertTriangle, Archive, Forward, Inbox, Reply, ReplyAll, Trash2 } from 'lucide-react';
import { useEffect, useEffectEvent, useRef } from 'react';
import { CalendarInviteWidget } from './calendar-invite-widget';
import { EmailContextMenu } from './email-context-menu';
import { ReadAttachments } from './read-attachments';

type EmailDetailToolbarProps = {
    email: Email;
    // As the list has it: the open message's own flags can be stale.
    isRead: boolean;
    onReply: (emailId: string) => void;
    onReplyAll: (emailId: string) => void;
    onForward: (emailId: string) => void;
    onSetRead: (emailIds: string[], isRead: boolean) => void;
    onArchive: (emailId: string) => void;
    onReportSpam: (emailId: string) => void;
    onNotSpam: (emailId: string) => void;
    onDelete: (emailId: string) => void;
    onMoveToFolder: (emailId: string, folderId: string) => void;
    onNewFolder: (emailIds: string[]) => void;
    mailboxes: MaildirMailbox[];
};

export function EmailDetailToolbar({
    email,
    isRead,
    onReply,
    onReplyAll,
    onForward,
    onSetRead,
    onArchive,
    onReportSpam,
    onNotSpam,
    onDelete,
    onMoveToFolder,
    onNewFolder,
    mailboxes,
}: EmailDetailToolbarProps) {
    return (
        <Toolbar>
            <div className="flex items-center gap-1">
                {email.mailbox !== MAILBOX_ARCHIVE && (
                    <TooltipButton icon={Archive} tooltipText="Archive" onClick={() => onArchive(email.id)} />
                )}
                {email.mailbox === MAILBOX_JUNK && (
                    <TooltipButton icon={Inbox} tooltipText="Not spam" onClick={() => onNotSpam(email.id)} />
                )}
                {canReportSpam(email.mailbox) && (
                    <TooltipButton
                        icon={AlertTriangle}
                        tooltipText="Report spam"
                        onClick={() => onReportSpam(email.id)}
                    />
                )}
                <TooltipButton icon={Trash2} tooltipText="Delete" onClick={() => onDelete(email.id)} />
            </div>
            <div className="flex items-center gap-1">
                <TooltipButton icon={Reply} tooltipText="Reply" onClick={() => onReply(email.id)} />
                <TooltipButton icon={ReplyAll} tooltipText="Reply all" onClick={() => onReplyAll(email.id)} />
                <TooltipButton icon={Forward} tooltipText="Forward" onClick={() => onForward(email.id)} />
                <Separator orientation="vertical" className="h-6 mx-1" />
                <DropdownMenu>
                    <KebabTrigger />
                    <DropdownMenuContent className="w-56">
                        <EmailContextMenu
                            messageIds={[email.id]}
                            isSingleSelect
                            hasUnread={!isRead}
                            mailboxes={mailboxes}
                            currentMailboxId={email.mailbox}
                            onReply={onReply}
                            onReplyAll={onReplyAll}
                            onForward={onForward}
                            onSetRead={onSetRead}
                            onArchive={(ids) => {
                                for (const id of ids) onArchive(id);
                            }}
                            onReportSpam={(ids) => {
                                for (const id of ids) onReportSpam(id);
                            }}
                            onNotSpam={(ids) => {
                                for (const id of ids) onNotSpam(id);
                            }}
                            onDelete={(ids) => {
                                for (const id of ids) onDelete(id);
                            }}
                            onMoveToFolder={(ids, folderId) => {
                                for (const id of ids) onMoveToFolder(id, folderId);
                            }}
                            onNewFolder={onNewFolder}
                            onPrint={() => printDocument()}
                        />
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
        </Toolbar>
    );
}

type EmailDetailProps = {
    email: Email;
    refetching: boolean;
    toggleMailRead: (mail: Email, isRead: boolean) => void;
    highlightTerm?: string;
    remoteImagesLoaded: boolean;
    onLoadRemoteImages: () => void;
};

export function EmailDetail({
    email,
    refetching,
    toggleMailRead,
    highlightTerm,
    remoteImagesLoaded,
    onLoadRemoteImages,
}: EmailDetailProps) {
    const { ownerId } = useMailAccount();
    const openedId = useRef<string | null>(null);

    // toggleMailRead is a new function on every render, so the Effect Event reads the latest.
    const markRead = useEffectEvent((mail: Email) => {
        toggleMailRead(mail, true);
    });

    // On opening only: a team's message another member marks unread while it is open here stays unread. An old copy
    // that says read may be wrong, so it waits for its refetch.
    useEffect(() => {
        if (openedId.current === email.id || (email.isRead && refetching)) return;
        openedId.current = email.id;
        if (!email.isRead) markRead(email);
    }, [email, refetching]);

    return (
        <div className="flex flex-col h-full bg-background">
            {/* Always a scrollbar: the body scales to the pane's width, so one that came and went would oscillate. */}
            <div className="app-gutter flex-1 overflow-y-scroll" data-document="email-detail">
                <MessageView
                    ownerId={ownerId}
                    subject={email.subject}
                    from={email.from}
                    senderRef={email.senderRef}
                    replyTo={email.replyTo}
                    to={email.to}
                    cc={email.cc}
                    bcc={email.bcc}
                    date={email.date}
                    html={email.html}
                    text={email.text}
                    htmlOmitted={email.htmlOmitted}
                    onDownloadOriginal={() => window.open(getMailMessageDownloadUrl(ownerId, email.id), '_blank')}
                    isSent={email.mailbox === MAILBOX_SENT}
                    highlightTerm={highlightTerm}
                    remoteImagesLoaded={remoteImagesLoaded}
                    onLoadRemoteImages={onLoadRemoteImages}
                    attachments={<ReadAttachments emailId={email.id} attachments={email.attachments} />}
                    footer={email.attachments.map(
                        (attachment) =>
                            isCalendarPart(attachment) && (
                                <CalendarInviteWidget
                                    key={attachment.index}
                                    invite={attachment.calendarInvite}
                                    held={email.mailbox === MAILBOX_JUNK && email.spam === true}
                                />
                            ),
                    )}
                />
            </div>
        </div>
    );
}
