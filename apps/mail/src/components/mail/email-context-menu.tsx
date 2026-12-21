// The menu of things to do with one message or a selection of them, such as reply, archive, move or delete. Places
// such as the message list's right-click show it. Move to folder ends with New folder, whose dialog its owner mounts,
// since this menu unmounts as it closes.

import { getMailMessageDownloadUrl } from '@workspace/lib/api';
import {
    canReportSpam,
    MAILBOX_ARCHIVE,
    MAILBOX_JUNK,
    mailboxDisplayName,
    specialMailboxFromFlags,
} from '@workspace/lib/constants/mailboxes';
import { useMailAccount } from '@workspace/lib/mail';
import type { MaildirMailbox } from '@workspace/lib/types/mail';
import { MenuSections } from '@workspace/ui/components/context-menu';
import {
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
} from '@workspace/ui/components/dropdown-menu';
import {
    AlertTriangle,
    Archive,
    Download,
    FolderInput,
    FolderPlus,
    Forward,
    Inbox,
    Mail,
    MailOpen,
    Printer,
    Reply,
    ReplyAll,
    Trash2,
} from 'lucide-react';

type EmailContextMenuProps = {
    messageIds: string[];
    isSingleSelect: boolean;
    // Whether any of the messages is unread: one row marks them all read, or else all unread.
    hasUnread: boolean;
    mailboxes: MaildirMailbox[];
    currentMailboxId: string;
    onReply?: (emailId: string) => void;
    onReplyAll?: (emailId: string) => void;
    onForward?: (emailId: string) => void;
    onSetRead?: (emailIds: string[], isRead: boolean) => void;
    onArchive?: (emailIds: string[]) => void;
    onReportSpam?: (emailIds: string[]) => void;
    onNotSpam?: (emailIds: string[]) => void;
    onDelete?: (emailIds: string[]) => void;
    onMoveToFolder?: (emailIds: string[], folderId: string) => void;
    // Makes a folder and moves the messages into it.
    onNewFolder?: (emailIds: string[]) => void;
    onClose?: () => void;
    onPrint?: (emailId: string) => void;
};

export function EmailContextMenu({
    messageIds,
    isSingleSelect,
    hasUnread,
    mailboxes,
    currentMailboxId,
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
    onClose,
    onPrint,
}: EmailContextMenuProps) {
    const { ownerId } = useMailAccount();
    const firstId = messageIds[0] || '';

    const run = (fn: () => void) => () => {
        fn();
        onClose?.();
    };

    return (
        <MenuSections
            open={
                isSingleSelect && (
                    <>
                        <DropdownMenuItem onClick={run(() => onReply?.(firstId))}>
                            <Reply />
                            Reply
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={run(() => onReplyAll?.(firstId))}>
                            <ReplyAll />
                            Reply all
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={run(() => onForward?.(firstId))}>
                            <Forward />
                            Forward
                        </DropdownMenuItem>
                    </>
                )
            }
            organize={
                <>
                    <DropdownMenuItem onClick={run(() => onSetRead?.(messageIds, hasUnread))}>
                        {hasUnread ? <MailOpen /> : <Mail />}
                        {hasUnread ? 'Mark as read' : 'Mark as unread'}
                    </DropdownMenuItem>
                    {currentMailboxId !== MAILBOX_ARCHIVE && (
                        <DropdownMenuItem onClick={run(() => onArchive?.(messageIds))}>
                            <Archive />
                            {isSingleSelect ? 'Archive' : `Archive ${messageIds.length} emails`}
                        </DropdownMenuItem>
                    )}
                    {currentMailboxId === MAILBOX_JUNK && (
                        <DropdownMenuItem onClick={run(() => onNotSpam?.(messageIds))}>
                            <Inbox />
                            Not spam
                        </DropdownMenuItem>
                    )}
                    {canReportSpam(currentMailboxId) && (
                        <DropdownMenuItem onClick={run(() => onReportSpam?.(messageIds))}>
                            <AlertTriangle />
                            Report spam
                        </DropdownMenuItem>
                    )}
                    <DropdownMenuSub>
                        <DropdownMenuSubTrigger>
                            <FolderInput />
                            Move to folder
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent className="w-48">
                            {mailboxes
                                .filter((mailbox) => mailbox.path !== currentMailboxId)
                                .map((mailbox) => {
                                    const special = specialMailboxFromFlags(mailbox.flags);
                                    return (
                                        <DropdownMenuItem
                                            key={mailbox.path}
                                            onClick={run(() => onMoveToFolder?.(messageIds, mailbox.path))}
                                        >
                                            {special ? special.label : mailboxDisplayName(mailbox.path)}
                                        </DropdownMenuItem>
                                    );
                                })}
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onClick={run(() => onNewFolder?.(messageIds))}>
                                <FolderPlus />
                                New folder
                            </DropdownMenuItem>
                        </DropdownMenuSubContent>
                    </DropdownMenuSub>
                </>
            }
            output={
                isSingleSelect && (
                    <>
                        <DropdownMenuItem
                            onClick={run(() => window.open(getMailMessageDownloadUrl(ownerId, firstId), '_blank'))}
                        >
                            <Download />
                            Download
                        </DropdownMenuItem>
                        {onPrint && (
                            <DropdownMenuItem onClick={run(() => onPrint(firstId))}>
                                <Printer />
                                Print
                            </DropdownMenuItem>
                        )}
                    </>
                )
            }
            destructive={
                <DropdownMenuItem variant="destructive" onClick={run(() => onDelete?.(messageIds))}>
                    <Trash2 />
                    {isSingleSelect ? 'Delete' : `Delete ${messageIds.length} emails`}
                </DropdownMenuItem>
            }
        />
    );
}
