// Mail's Gmail-style keyboard shortcuts, such as `j`/`k`, `e` to archive and `g i` for Inbox. The mail route calls
// it, so every key acts on the rows, cursor and selection the list shows. The set is off unless the user turned it
// on, and while composing or with a dialog open. Delete, Backspace and the platform's undo key work without the
// opt-in.

import type { LetterKey } from '@tanstack/react-hotkeys';
import { useHotkey, useHotkeys } from '@tanstack/react-hotkeys';
import { UNDO_HOTKEY } from '@workspace/lib/constants/hotkeys';
import { MAILBOX_DRAFTS, MAILBOX_INBOX, MAILBOX_SENT, mailboxRouteSegment } from '@workspace/lib/constants/mailboxes';
import type { EmailSummary } from '@workspace/lib/types/mail';
import { useDialogOpen } from '@workspace/ui/hooks/use-dialog-open';
import { currentRowIndex } from '@workspace/ui/hooks/use-keyboard-list-navigation';
import type { UseListSelectionReturn } from '@workspace/ui/hooks/use-list-selection';
import type { RefObject } from 'react';
import type { OneClickMove } from './use-mail-actions';
import { canMoveOneClick } from './use-mail-actions';

type UseMailShortcutsOptions = {
    orderedEmails: readonly EmailSummary[];
    selection: UseListSelectionReturn<EmailSummary>;
    surfaceRef: RefObject<HTMLElement | null>;
    isComposing: boolean;
    helpOpen: boolean;
    shortcutsEnabled: boolean;
    openEmailId: string | undefined;
    onRowClick: (emailId: string) => void;
    closeDetail: () => void;
    navigateToMailbox: (mailbox: string) => void;
    onCompose: () => void;
    focusSearch: () => void;
    openHelp: () => void;
    actOnOpenEmail: (action: OneClickMove | 'delete') => void;
    // False when it opened the Trash confirm instead of deleting.
    requestDeleteById: (emailId: string) => boolean;
    moveEmailByIdOnly: (emailId: string, move: OneClickMove) => void;
    setReadByIds: (rows: readonly EmailSummary[], isRead: boolean) => void;
    setFlaggedByIds: (rows: readonly EmailSummary[], flagged: boolean) => void;
    archiveEmailsByIds: (emailIds: readonly string[]) => void;
    reportSpamByIds: (emailIds: readonly string[]) => void;
    deleteEmailsByIds: (emailIds: readonly string[]) => void;
    onReply: (emailId: string) => void;
    onReplyAll: (emailId: string) => void;
    onForward: (emailId: string) => void;
    undoLast: () => void;
};

// A key acts on the open message first, then the selection, then the cursor, except a key with a batch form, such
// as archive, flag or mark, where a selection naming anything but the open message wins (`openWins`).
export function useMailShortcuts({
    orderedEmails,
    selection,
    surfaceRef,
    isComposing,
    helpOpen,
    shortcutsEnabled,
    openEmailId,
    onRowClick,
    closeDetail,
    navigateToMailbox,
    onCompose,
    focusSearch,
    openHelp,
    actOnOpenEmail,
    requestDeleteById,
    moveEmailByIdOnly,
    setReadByIds,
    setFlaggedByIds,
    archiveEmailsByIds,
    reportSpamByIds,
    deleteEmailsByIds,
    onReply,
    onReplyAll,
    onForward,
    undoLast,
}: UseMailShortcutsOptions): void {
    // Every key here listens on the document, so the set stands down while a dialog is open, or it would act on the
    // message behind it.
    const dialogOpen = useDialogOpen();
    const enabled = shortcutsEnabled && !isComposing && !helpOpen && !dialogOpen;

    // Recomputed each render; useHotkey re-syncs its callbacks, so none reads a stale value.
    const open = !!openEmailId && !isComposing;
    const cursorIndex = currentRowIndex(orderedEmails, (e) => e.id, selection, openEmailId);
    const cursorId = orderedEmails[cursorIndex]?.id;
    // `o` and `x` move independently, so a one-row selection can name a different message than the open one.
    const selectedRows = selection.selectedItems;
    const selectionIsOpenOnly = selectedRows.length === 1 && selectedRows[0].id === openEmailId;
    const openWins = open && (selectedRows.length === 0 || selectionIsOpenOnly);

    // Letters register uppercase, and the matcher ignores case, so 'J' fires on j.
    useHotkey(
        'J',
        () => {
            if (orderedEmails.length > 0) {
                selection.setCursor(orderedEmails[Math.min(cursorIndex + 1, orderedEmails.length - 1)].id);
            }
        },
        { enabled },
    );
    useHotkey(
        'K',
        () => {
            if (orderedEmails.length > 0) selection.setCursor(orderedEmails[Math.max(cursorIndex - 1, 0)].id);
        },
        { enabled },
    );
    useHotkey(
        'O',
        () => {
            if (cursorId) onRowClick(cursorId);
        },
        { enabled },
    );
    useHotkey('U', () => closeDetail(), { enabled });
    useHotkey(
        'X',
        () => {
            if (!cursorId) return;
            selection.toggle(cursorId);
            // j goes on from this row, also when x let it go.
            selection.setCursor(cursorId);
        },
        { enabled },
    );
    useHotkey('C', () => onCompose(), { enabled });
    useHotkey('/', () => focusSearch(), { enabled });
    // It stays on while the help, itself a dialog, is open, so a second `?` closes it.
    useHotkey('?', () => openHelp(), {
        enabled: shortcutsEnabled && !isComposing && (helpOpen || !dialogOpen),
    });

    const runDestructive = (action: 'archive' | 'spam' | 'delete') => {
        const targetId = openWins ? openEmailId : selectedRows.length > 0 ? undefined : cursorId;
        const target = orderedEmails.find((e) => e.id === targetId);
        if (action !== 'delete' && target && !canMoveOneClick(target.mailbox, action)) return;
        if (openWins) {
            actOnOpenEmail(action);
            return;
        }
        if (selectedRows.length > 0) {
            const ids = selectedRows.map((e) => e.id);
            // The cursor's own row when it stays, else the nearest one after it, else before it.
            const stays = (e: EmailSummary) => !selection.isSelected(e.id);
            const next =
                orderedEmails.slice(cursorIndex).find(stays) ?? orderedEmails.slice(0, cursorIndex).findLast(stays);
            if (action === 'archive') archiveEmailsByIds(ids);
            else if (action === 'spam') reportSpamByIds(ids);
            else deleteEmailsByIds(ids);
            selection.clearSelection();
            selection.setCursor(next?.id ?? null);
            return;
        }
        if (cursorId) {
            // The neighbor is picked before the row goes.
            const nextId = orderedEmails[cursorIndex + 1]?.id ?? orderedEmails[cursorIndex - 1]?.id ?? null;
            if (action === 'delete') {
                if (requestDeleteById(cursorId)) selection.setCursor(nextId);
            } else {
                selection.setCursor(nextId);
                moveEmailByIdOnly(cursorId, action);
            }
        }
    };
    useHotkey('E', () => runDestructive('archive'), { enabled });
    useHotkey('#', () => runDestructive('delete'), { enabled });
    useHotkey('!', () => runDestructive('spam'), { enabled });
    // Delete and Backspace listen only on surfaceRef: every dialog portals to the body, so a key there never deletes
    // the message behind it.
    const platformKeysEnabled = !isComposing && !helpOpen;
    useHotkey('Delete', () => runDestructive('delete'), { enabled: platformKeysEnabled, target: surfaceRef });
    useHotkey('Backspace', () => runDestructive('delete'), { enabled: platformKeysEnabled, target: surfaceRef });

    // ] and [ archive and move to a fixed neighbor, whatever autoAdvance says.
    const archiveAndAdvance = (direction: 'newer' | 'older') => {
        const delta = direction === 'newer' ? -1 : 1;
        const target = orderedEmails.find((e) => e.id === (open ? openEmailId : cursorId));
        if (target && !canMoveOneClick(target.mailbox, 'archive')) return;
        if (open) {
            const idx = orderedEmails.findIndex((e) => e.id === openEmailId);
            // An open email missing from the list goes back to the list, not to the top row.
            const neighborId = idx < 0 ? undefined : orderedEmails[idx + delta]?.id;
            moveEmailByIdOnly(openEmailId, 'archive');
            if (neighborId) onRowClick(neighborId);
            else closeDetail();
            return;
        }
        if (cursorId) {
            selection.setCursor(orderedEmails[cursorIndex + delta]?.id ?? null);
            moveEmailByIdOnly(cursorId, 'archive');
        }
    };
    useHotkey(']', () => archiveAndAdvance('newer'), { enabled });
    useHotkey('[', () => archiveAndAdvance('older'), { enabled });

    // The list's rows, never the open message, whose flags can be stale.
    const targets = (): readonly EmailSummary[] => {
        if (openWins) return orderedEmails.filter((e) => e.id === openEmailId);
        if (selectedRows.length > 0) return selectedRows;
        return orderedEmails.filter((e) => e.id === cursorId);
    };
    useHotkey(
        'S',
        () => {
            const rows = targets();
            // One direction for the batch, so one Undoable covers it: flag all if any is unflagged.
            const flagged = rows.some((e) => !e.isFlagged);
            if (rows.length > 0) setFlaggedByIds(rows, flagged);
        },
        { enabled },
    );
    const setRead = (isRead: boolean) => {
        const rows = targets();
        if (rows.length > 0) setReadByIds(rows, isRead);
    };
    useHotkey('Shift+I', () => setRead(true), { enabled });
    useHotkey('Shift+U', () => setRead(false), { enabled });

    useHotkey('Z', () => undoLast(), { enabled });
    // The platform's undo key works without the opt-in, as Delete does. A text field keeps its own undo, which the
    // library would otherwise take for a Mod key.
    useHotkey(UNDO_HOTKEY, () => undoLast(), { enabled: platformKeysEnabled, target: surfaceRef, ignoreInputs: true });

    const reply = (handler: (emailId: string) => void) => {
        const id = open ? openEmailId : cursorId;
        if (id) handler(id);
    };
    useHotkey('R', () => reply(onReply), { enabled });
    useHotkey('A', () => reply(onReplyAll), { enabled });
    useHotkey('F', () => reply(onForward), { enabled });

    // The second key of a sequence is the sequence's alone: after `*`, `a` selects all and replies to nobody.
    const selectWhere = (matches: (email: EmailSummary) => boolean) =>
        selection.setSelection(orderedEmails.filter(matches).map((e) => e.id));
    useHotkeys(
        [
            { hotkey: ['G', 'I'], callback: () => navigateToMailbox(mailboxRouteSegment(MAILBOX_INBOX)) },
            { hotkey: ['G', 'T'], callback: () => navigateToMailbox(mailboxRouteSegment(MAILBOX_SENT)) },
            { hotkey: ['G', 'D'], callback: () => navigateToMailbox(mailboxRouteSegment(MAILBOX_DRAFTS)) },
            { hotkey: afterStar('A'), callback: () => selectWhere(() => true) },
            { hotkey: afterStar('N'), callback: () => selection.clearSelection() },
            { hotkey: afterStar('R'), callback: () => selectWhere((e) => e.isRead) },
            { hotkey: afterStar('U'), callback: () => selectWhere((e) => !e.isRead) },
            { hotkey: afterStar('S'), callback: () => selectWhere((e) => e.isFlagged) },
            { hotkey: afterStar('T'), callback: () => selectWhere((e) => !e.isFlagged) },
        ],
        { enabled },
    );
}

// `*` is typed with Shift, which is often still down for the letter, and the matcher is strict about Shift on a letter.
function afterStar(letter: LetterKey) {
    return { default: ['*', letter], alternates: [['*', `Shift+${letter}`]] } as const;
}
