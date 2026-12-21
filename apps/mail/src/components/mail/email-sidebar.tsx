// Mail's sidebar for the account on screen: the account switcher, the compose button, the special mailboxes such as
// Inbox and Sent with their unread counts, and the folders made here or in another mail client, which the + and each
// folder's pencil make, rename and delete. A mailbox row takes a dragged message as a move into it. With the user's own
// account it also warns when their storage is nearly full.

import {
    mailboxDisplayName,
    mailboxRouteSegment,
    SIDEBAR_MAILBOXES,
    specialMailboxFromFlags,
} from '@workspace/lib/constants/mailboxes';
import { useMailAccount, useMailboxes, useMailboxesBeingDeleted, useMoveEmails } from '@workspace/lib/mail';
import { CUSTOM_MAILBOX_ICON, MAILBOX_ICONS } from '@workspace/lib/mailbox-icons';
import type { MaildirMailbox } from '@workspace/lib/types/mail';
import { parseOwnerId } from '@workspace/lib/types/owner';
import { StorageUsage } from '@workspace/ui/components/home';
import { EditableSidebarItem, SidebarBody, SidebarSection } from '@workspace/ui/components/layout/sidebar';
import { DroppableSidebarItem } from '@workspace/ui/components/layout/sidebar/droppable-sidebar-item';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar/tooltip-button';
import { useDialogValue } from '@workspace/ui/hooks/use-dialog-value';
import type { LucideIcon } from 'lucide-react';
import { Plus } from 'lucide-react';
import type { ReactNode } from 'react';
import { useMemo } from 'react';
import { AccountSwitcher } from './account-switcher';
import { EmailComposeButton } from './email-compose-button';
import { FolderDialog } from './folder-dialog';

type SidebarMailbox = {
    path: string;
    name: string;
    icon: ReactNode;
    unread: number;
};

const renderIcon = (Icon: LucideIcon) => <Icon className="h-4 w-4" />;

const defaultMailboxes: SidebarMailbox[] = SIDEBAR_MAILBOXES.map((box) => ({
    path: box.path,
    name: box.label,
    icon: renderIcon(MAILBOX_ICONS[box.path]),
    unread: 0,
}));

export function EmailSidebar({ condensed }: { condensed: boolean }) {
    const { ownerId } = useMailAccount();
    // The last list the server sent, which a failed refetch keeps; missing until a first load succeeds.
    const { data: mailboxes, isLoading } = useMailboxes();
    const moveEmails = useMoveEmails();
    const moveTo = (ids: string[], mailbox: string) => moveEmails.mutate({ ids, mailbox });
    const beingDeleted = useMailboxesBeingDeleted();
    // The folder to edit, or null for a new one.
    const folderDialog = useDialogValue<MaildirMailbox | null>();

    // The special mailboxes in sidebar order, or the defaults without counts until a list arrives.
    const standardMailboxList = useMemo(() => {
        if (!mailboxes) return defaultMailboxes;
        const bySpecialPath = new Map<string, SidebarMailbox>();
        for (const mailbox of mailboxes) {
            const special = specialMailboxFromFlags(mailbox.flags);
            if (!special) continue;
            bySpecialPath.set(special.path, {
                path: mailbox.path,
                name: special.label,
                icon: renderIcon(MAILBOX_ICONS[special.path]),
                unread: mailbox.unread,
            });
        }
        return SIDEBAR_MAILBOXES.flatMap((box) => bySpecialPath.get(box.path) ?? []);
    }, [mailboxes]);

    // Every other folder in the Maildir is one the user made, here or in a mail app. Its label is the full hierarchy
    // with `/` for the Maildir++ `.`, so a nested folder reads as the path it is. A folder whose delete runs empties
    // before it goes, so it is hidden meanwhile, its subfolders with it.
    const customMailboxList = useMemo(() => {
        if (!mailboxes) return [];
        const deleted = (path: string) =>
            [...beingDeleted].some((gone) => path === gone || path.startsWith(`${gone}.`));
        return mailboxes
            .filter((mailbox) => !specialMailboxFromFlags(mailbox.flags) && !deleted(mailbox.path))
            .map((mailbox) => ({
                mailbox,
                item: {
                    path: mailbox.path,
                    name: mailboxDisplayName(mailbox.path),
                    icon: renderIcon(CUSTOM_MAILBOX_ICON),
                    unread: mailbox.unread,
                },
            }));
    }, [mailboxes, beingDeleted]);

    return (
        <SidebarBody>
            <AccountSwitcher condensed={condensed} />
            <EmailComposeButton condensed={condensed} />

            <SidebarSection condensed={condensed} loading={isLoading}>
                {standardMailboxList.map((item) => (
                    <MailboxRow key={item.path} item={item} condensed={condensed} onMoveToFolder={moveTo} />
                ))}
            </SidebarSection>

            <SidebarSection
                condensed={condensed}
                title="Folders"
                action={
                    <TooltipButton
                        icon={Plus}
                        tooltipText="Add new folder"
                        onClick={() => folderDialog.openDialog(null)}
                    />
                }
            >
                {customMailboxList.map(({ mailbox, item }) => (
                    <EditableSidebarItem
                        key={item.path}
                        editLabel="Edit folder"
                        onEdit={() => folderDialog.openDialog(mailbox)}
                        condensed={condensed}
                    >
                        <MailboxRow
                            item={item}
                            condensed={condensed}
                            onMoveToFolder={moveTo}
                            className={condensed ? undefined : 'pr-8 group-hover:bg-muted group-hover:text-foreground'}
                        />
                    </EditableSidebarItem>
                ))}
            </SidebarSection>

            {/* It tells the user's own storage, which a team's mail doesn't fill. */}
            {parseOwnerId(ownerId).type !== 'team' && (
                <StorageUsage className="mt-auto" condensed={condensed} onlyWhenNearlyFull />
            )}

            {folderDialog.value !== undefined && (
                <FolderDialog
                    open={folderDialog.open}
                    onOpenChange={folderDialog.setOpen}
                    folder={folderDialog.value}
                />
            )}
        </SidebarBody>
    );
}

function MailboxRow({
    item,
    condensed,
    onMoveToFolder,
    className,
}: {
    item: SidebarMailbox;
    condensed: boolean;
    onMoveToFolder: (emailIds: string[], mailbox: string) => void;
    className?: string;
}) {
    const { ownerId } = useMailAccount();

    return (
        <DroppableSidebarItem
            icon={item.icon}
            label={item.unread > 0 ? `${item.name} (${item.unread})` : item.name}
            to="/$ownerId/$mailbox"
            params={{ ownerId, mailbox: mailboxRouteSegment(item.path) }}
            condensed={condensed}
            className={className}
            acceptTypes={['email']}
            onDrop={(data) => onMoveToFolder(data.ids, item.path)}
        />
    );
}
