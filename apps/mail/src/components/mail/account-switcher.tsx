// The account on screen at the top of Mail's sidebar, and the menu that switches to another: the user's own and each
// of their teams' with a mailbox, with the unread count of its inbox. Someone with one account sees nothing here.
// Condensed, it shows the account's picture alone.

import { useNavigate } from '@tanstack/react-router';
import { MAILBOX_INBOX, mailboxRouteSegment } from '@workspace/lib/constants/mailboxes';
import type { MailAccount } from '@workspace/lib/mail';
import { useInboxUnread, useMailAccount, useMailAccounts } from '@workspace/lib/mail';
import { parseReference } from '@workspace/lib/types/owner';
import { Button } from '@workspace/ui/components/button';
import {
    ChoiceMenuItems,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { useLayout } from '@workspace/ui/components/layout/app';
import { UserAvatar } from '@workspace/ui/components/user';
import { cn } from '@workspace/ui/lib/utils';
import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';

export function AccountSwitcher({ condensed }: { condensed: boolean }) {
    const { accounts } = useMailAccounts();
    if (accounts.length < 2) return null;
    return <AccountMenu accounts={accounts} condensed={condensed} />;
}

function AccountMenu({ accounts, condensed }: { accounts: readonly MailAccount[]; condensed: boolean }) {
    const account = useMailAccount();
    const navigate = useNavigate();
    const { setSidebarOpen } = useLayout();

    const switchTo = (ownerId: string) => {
        navigate({ to: '/$ownerId/$mailbox', params: { ownerId, mailbox: mailboxRouteSegment(MAILBOX_INBOX) } });
        // The inbox already on screen is no navigation, which would close the phone's sidebar.
        setSidebarOpen(false);
    };

    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button
                    variant="ghost"
                    aria-label={`Account: ${account.name}, ${account.address}`}
                    className={cn(
                        'mb-2 h-auto py-1.5',
                        condensed ? 'w-10 px-0' : 'w-full justify-start gap-2.5 px-2.5',
                    )}
                >
                    <UserAvatar reference={parseReference(account.ownerId)?.ref} name={account.name} size="sm" />
                    {!condensed && (
                        <>
                            <AccountLines account={account} />
                            <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
                        </>
                    )}
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-72 max-w-[calc(100vw-1rem)]">
                <ChoiceMenuItems
                    value={account.ownerId}
                    options={accounts.map((option) => ({
                        value: option.ownerId,
                        label: (
                            <AccountLines account={option}>
                                <InboxUnread ownerId={option.ownerId} />
                            </AccountLines>
                        ),
                    }))}
                    onChange={switchTo}
                />
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

function AccountLines({ account, children }: { account: MailAccount; children?: ReactNode }) {
    return (
        <span className="min-w-0 flex-1 text-left">
            <span className="flex items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate font-medium">{account.name}</span>
                {children}
            </span>
            <span className="block truncate text-xs font-normal text-muted-foreground">{account.address}</span>
        </span>
    );
}

// It mounts with the open menu, so a closed one asks for no count.
function InboxUnread({ ownerId }: { ownerId: string }) {
    const unread = useInboxUnread(ownerId);
    if (!unread) return null;
    return <span className="shrink-0 text-xs text-muted-foreground">{unread} unread</span>;
}
