// Mail's message list and the search toolbar above it, which on a phone also holds Compose. The list draws the messages
// of the open mailbox or search in a virtualized scroller and composes the shared list hooks: keyboard navigation,
// selection, drag and one context menu for every row. The mail route owns the order and the keyboard cursor and passes
// both in, so the shortcuts layer reads the same cursor.

import { MAILBOX_SENT } from '@workspace/lib/constants/mailboxes';
import { formatDateTime } from '@workspace/lib/date';
import type { EmailSummary, MaildirMailbox } from '@workspace/lib/types/mail';
import { ContextMenuAnchor } from '@workspace/ui/components/context-menu';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from '@workspace/ui/components/dropdown-menu';
import {
    EmptyState,
    LIST_SCROLL_ID,
    LoadErrorState,
    LoadingState,
    useLayout,
} from '@workspace/ui/components/layout/app';
import { KebabTrigger, Toolbar } from '@workspace/ui/components/layout/toolbar';
import { SearchBar } from '@workspace/ui/components/search-bar/search-bar';
import { UnreadDot } from '@workspace/ui/components/unread-dot';
import { useKeyboardListNavigation } from '@workspace/ui/hooks/use-keyboard-list-navigation';
import { useListDrag } from '@workspace/ui/hooks/use-list-drag';
import type { UseListSelectionReturn } from '@workspace/ui/hooks/use-list-selection';
import { useListVirtualizer } from '@workspace/ui/hooks/use-list-virtualizer';
import { useLongPress } from '@workspace/ui/hooks/use-long-press';
import { useSelectableContextMenu } from '@workspace/ui/hooks/use-selectable-context-menu';
import { cn } from '@workspace/ui/lib/utils';
import { Keyboard, Paperclip, Reply, Star } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import { useEffect, useRef } from 'react';
import { EmailComposeButton } from './email-compose-button';
import { EmailContextMenu } from './email-context-menu';

// A first guess only: every row is measured, since a long sender line can wrap to a second line.
const ROW_HEIGHT = 77;

type EmailListToolbarProps = {
    searchQuery: string;
    onSearchChange: (query: string) => void;
    // The `/` shortcut focuses the search field through this.
    inputRef?: RefObject<HTMLInputElement | null>;
    // Opens the shortcuts cheat sheet. The `?` key opens it only while the keyboard shortcuts setting is on, and it is
    // off by default. So this ⋮ is the one way to find the sheet, and it shows at every width.
    onShowShortcuts: () => void;
};

export function EmailListToolbar({ searchQuery, onSearchChange, inputRef, onShowShortcuts }: EmailListToolbarProps) {
    const { isMobile } = useLayout();

    return (
        <Toolbar>
            <SearchBar
                placeholder="Search emails..."
                value={searchQuery}
                onChange={onSearchChange}
                inputClassName="h-8 bg-background"
                inputRef={inputRef}
            />
            <DropdownMenu>
                <KebabTrigger />
                <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={onShowShortcuts}>
                        <Keyboard /> Keyboard shortcuts
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
            {isMobile && <EmailComposeButton condensed />}
        </Toolbar>
    );
}

type EmailListProps = {
    // The mail route holds these through useMailList, in the order they show.
    orderedEmails: EmailSummary[];
    selection: UseListSelectionReturn<EmailSummary>;
    cursorIndex: number;
    setCursorIndex: (index: number) => void;
    onRowClick: (emailId: string) => void;
    activeRowId?: string;
    // The list then neither takes nor reclaims the focus, or the arrows would switch conversations under a half-written
    // reply.
    isComposing?: boolean;
    isLoading?: boolean;
    error?: Error | null;
    // Changes when the list shows another view, such as another mailbox or a search that starts or ends. The list then
    // scrolls back to the top.
    resetKey?: string;
    // Paging: the list asks for the next page as the cursor or the scroll nears the end of what is loaded.
    hasMore?: boolean;
    isFetchingMore?: boolean;
    onLoadMore?: () => void;
    onReply: (emailId: string) => void;
    onReplyAll: (emailId: string) => void;
    onForward: (emailId: string) => void;
    onSetRead: (emailIds: string[], isRead: boolean) => void;
    onArchive: (emailIds: string[]) => void;
    onReportSpam: (emailIds: string[]) => void;
    onNotSpam: (emailIds: string[]) => void;
    onDelete: (emailIds: string[]) => void;
    onMoveToFolder: (emailIds: string[], folderId: string) => void;
    onNewFolder: (emailIds: string[]) => void;
    mailboxes?: MaildirMailbox[];
    // A line above the rows about the open mailbox or search, such as Spam's expiry or the away reply.
    notice?: ReactNode;
};

export function EmailList({
    orderedEmails,
    selection,
    cursorIndex,
    setCursorIndex,
    isLoading,
    error,
    resetKey,
    hasMore,
    isFetchingMore,
    onLoadMore,
    activeRowId,
    isComposing,
    onRowClick,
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
    mailboxes = [],
    notice,
}: EmailListProps) {
    const tableRef = useRef<HTMLDivElement>(null);

    // The search toolbar and the notice sit outside this scroller, so the rows start at its top.
    const {
        virtualizer,
        rows: virtualItems,
        spacerStyle,
        rowProps,
    } = useListVirtualizer({
        items: orderedEmails,
        getKey: (email) => email.id,
        scrollRef: tableRef,
        estimateSize: () => ROW_HEIGHT,
        resetKey,
    });

    // The cursor also moves outside the list's own key handler, such as by j and k in the shortcuts layer.
    useEffect(() => {
        if (cursorIndex >= 0) virtualizer.scrollToIndex(cursorIndex);
    }, [cursorIndex, virtualizer]);

    // The next page loads as the drawn rows near the end, or at once when a change emptied them. Never after a failed
    // load, which would be asked for again forever.
    useEffect(() => {
        const last = virtualItems.at(-1);
        const nearEnd = orderedEmails.length === 0 || (last && last.index >= orderedEmails.length - 1 - 6);
        if (hasMore && !isFetchingMore && !error && nearEnd) onLoadMore?.();
    }, [virtualItems, hasMore, isFetchingMore, error, orderedEmails.length, onLoadMore]);

    const drag = useListDrag({ selection, getId: (e) => e.id, dragType: 'email' });

    // The rows are drawn inline, with no component to call a hook in, so one useLongPress serves them all, and
    // bind(email) carries the pressed row.
    const { contextMenu, handleContextMenu, openAt, openBelow } = useSelectableContextMenu({
        selection,
        getId: (e) => e.id,
    });
    const longPress = useLongPress(openAt);

    // There is no onDelete: Delete and Backspace live in useMailShortcuts, which also covers an open conversation, and
    // the list only swallows the key.
    const { handleKeyDown } = useKeyboardListNavigation({
        items: orderedEmails,
        getId: (e) => e.id,
        onSelect: onRowClick,
        containerRef: tableRef,
        selection,
        scrollToIndex: (index) => virtualizer.scrollToIndex(index),
        reclaimFocus: !isComposing,
        cursorIndex,
        onCursorChange: setCursorIndex,
        // The menu key opens the menu at the row, as a right-click would.
        onMenu: (email, _index, anchor) => openBelow(anchor, email),
    });

    const contextRows = contextMenu.item
        ? selection.selectedItems.length > 1
            ? selection.selectedItems
            : [contextMenu.item]
        : [];
    const contextIds = contextRows.map((e) => e.id);
    const isSingleSelect = contextIds.length === 1;
    // A search shows rows from many mailboxes, so the menu goes by the rows' own: rows that share one get its menu, such
    // as Not spam in Spam, and a mix gets the menu of none.
    const contextMailbox = contextRows.every((e) => e.mailbox === contextRows[0].mailbox)
        ? (contextRows[0]?.mailbox ?? '')
        : '';

    // A failed refetch leaves the rows it has on screen.
    if (error && orderedEmails.length === 0) {
        return <LoadErrorState what="emails" error={error} />;
    }

    return (
        <div className="w-full h-full flex flex-col overflow-hidden bg-background">
            {notice && (
                <div className="shrink-0 border-b app-gutter-x py-2 text-xs text-muted-foreground">{notice}</div>
            )}
            <div
                data-scroll-restoration-id={LIST_SCROLL_ID}
                className="flex-1 overflow-y-auto outline-none"
                tabIndex={0}
                onKeyDown={handleKeyDown}
                ref={tableRef}
            >
                {orderedEmails.length > 0 ? (
                    <div style={spacerStyle}>
                        {virtualItems.map((vi) => {
                            const email = orderedEmails[vi.index];
                            const index = vi.index;
                            const formattedDate = formatDateTime(email.receivedAt);
                            const isOpen = activeRowId === email.id;
                            // In Sent the sender is always the user, so the row names who it went to.
                            const correspondent = email.mailbox === MAILBOX_SENT ? email.toShort : email.fromShort;

                            return (
                                <div key={email.id} {...rowProps(vi)}>
                                    <div
                                        className={cn(
                                            'relative flex items-start py-2 app-gutter-x eigen-list-item',
                                            index > 0 && 'border-t border-border',
                                            // The open row gets the full active look, stripe and wash.
                                            isOpen && 'eigen-list-item-active',
                                            // The keyboard cursor on another row gets the stripe only.
                                            !isOpen && cursorIndex === index && 'eigen-list-item-cursor',
                                            selection.isSelected(email.id) && 'eigen-list-item-selected',
                                        )}
                                        onClick={(e) => {
                                            selection.handleItemClick(email.id, e);
                                            if (!e.shiftKey && !e.metaKey && !e.ctrlKey) {
                                                onRowClick(email.id);
                                            }
                                        }}
                                        onContextMenu={(e) => handleContextMenu(e, email)}
                                        {...longPress.bind(email)}
                                        {...drag.getDragProps(email)}
                                    >
                                        {/* Both marks sit centered in the row's left gutter, so the text keeps the list's one left
                                        edge: the dot beside the sender, the arrow beside the subject. */}
                                        {!email.isRead && (
                                            <span
                                                aria-hidden
                                                className="absolute left-0 top-3.5 flex w-(--app-gutter-x) justify-center"
                                            >
                                                <UnreadDot className="static bg-(--app-current-color)" />
                                            </span>
                                        )}
                                        {email.isReplied && (
                                            <span
                                                aria-hidden
                                                className="absolute left-0 top-8.5 flex w-(--app-gutter-x) justify-center"
                                            >
                                                <Reply className="h-3 w-3 text-muted-foreground" />
                                            </span>
                                        )}
                                        <div className="flex-1 min-w-0">
                                            {/* Not items-baseline: the star is no text and would shift the date up. */}
                                            <div className="flex justify-between items-center">
                                                <div
                                                    className={cn(
                                                        'text-sm font-medium text-foreground',
                                                        !email.isRead && 'font-semibold',
                                                    )}
                                                >
                                                    {correspondent || 'Unknown'}
                                                </div>
                                                <div className="flex items-center gap-1 ml-2 shrink-0">
                                                    {email.isFlagged && (
                                                        // As tall as the date's text, so a flagged row's line grows
                                                        // no taller and the date stays put.
                                                        <Star
                                                            aria-hidden
                                                            className="h-3 w-3 shrink-0 fill-current"
                                                            style={{ color: 'var(--app-current-color)' }}
                                                        />
                                                    )}
                                                    <span className="text-xs text-muted-foreground whitespace-nowrap">
                                                        {formattedDate}
                                                    </span>
                                                </div>
                                            </div>
                                            <div
                                                className={cn(
                                                    'text-sm truncate mt-0.5 text-foreground',
                                                    !email.isRead && 'font-medium',
                                                )}
                                            >
                                                {email.subject}
                                            </div>
                                            <div className="text-xs truncate text-muted-foreground mt-0.5 flex items-center">
                                                <span className="truncate">{email.textShort}</span>
                                                {email.hasAttachments && (
                                                    <Paperclip className="h-3 w-3 ml-1 shrink-0 text-muted-foreground" />
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                ) : isLoading || hasMore ? (
                    <LoadingState />
                ) : (
                    <EmptyState message="No emails found" />
                )}
            </div>

            <ContextMenuAnchor contextMenu={contextMenu} className="w-56">
                <EmailContextMenu
                    messageIds={contextIds}
                    isSingleSelect={isSingleSelect}
                    hasUnread={contextRows.some((e) => !e.isRead)}
                    mailboxes={mailboxes}
                    currentMailboxId={contextMailbox}
                    onReply={onReply}
                    onReplyAll={onReplyAll}
                    onForward={onForward}
                    onSetRead={onSetRead}
                    onArchive={onArchive}
                    onReportSpam={onReportSpam}
                    onNotSpam={onNotSpam}
                    onDelete={onDelete}
                    onMoveToFolder={onMoveToFolder}
                    onNewFolder={onNewFolder}
                    onClose={contextMenu.close}
                />
            </ContextMenuAnchor>
        </div>
    );
}
