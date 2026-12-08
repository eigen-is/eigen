// Mail's Gmail-style keyboard shortcuts, such as `j`/`k`, `e` to archive and `g i` for Inbox. The mail route calls
// it, so every key acts on the rows, cursor and selection the list shows. The set is off unless the user turned it
// on, and while composing or with a dialog open. Delete, Backspace and the platform's undo key work without the
// opt-in.

import { useHotkey, useHotkeySequence } from '@tanstack/react-hotkeys';
import { UNDO_HOTKEY } from '@workspace/lib/constants/hotkeys';
import { MAILBOX_DRAFTS, MAILBOX_INBOX, MAILBOX_SENT, mailboxRouteSegment } from '@workspace/lib/constants/mailboxes';
import type { EmailSummary } from '@workspace/lib/types/mail';
import { useDialogOpen } from '@workspace/ui/hooks/use-dialog-open';
import type { UseListSelectionReturn } from '@workspace/ui/hooks/use-list-selection';
import type { RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';
import type { OneClickMove } from './use-mail-actions';
import { canMoveOneClick } from './use-mail-actions';

// The `*`-select chords skip useHotkeySequence, which the Shift keydown before a '*' trips up, and run in one
// capture-phase listener instead.
type MailSequence = Parameters<typeof useHotkeySequence>[0];
const SEQ_JUMP_INBOX: MailSequence = ['G', 'I'];
const SEQ_JUMP_SENT: MailSequence = ['G', 'T'];
const SEQ_JUMP_DRAFTS: MailSequence = ['G', 'D'];
const CHORD_TIMEOUT_MS = 1000;

// The hotkey library's own input check, for the chords: unlike single keys, sequences have none.
function isEditableTarget(el: Element | null): boolean {
    if (el instanceof HTMLInputElement) {
        const type = el.type.toLowerCase();
        return type !== 'button' && type !== 'submit' && type !== 'reset';
    }
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
    return el instanceof HTMLElement && el.isContentEditable;
}

type UseMailShortcutsOptions = {
    orderedEmails: EmailSummary[];
    cursorIndex: number;
    setCursorIndex: (index: number) => void;
    setCursorById: (id: string | undefined) => void;
    selection: UseListSelectionReturn<EmailSummary>;
    surfaceRef: RefObject<HTMLElement | null>;
    isComposing: boolean;
    helpOpen: boolean;
    shortcutsEnabled: boolean;
    openEmailId: string | undefined;
    onRowClick: (emailId: string) => void;
    closeDetail: () => void;
    navigateToMailbox: (filterId: string) => void;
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
    cursorIndex,
    setCursorIndex,
    setCursorById,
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

    // The sequence matcher fires inside inputs too, so typing "git" in search would otherwise jump to the Inbox.
    const [inputFocused, setInputFocused] = useState(false);
    useEffect(() => {
        if (!enabled) return;
        const sync = () => setInputFocused(isEditableTarget(document.activeElement));
        sync();
        document.addEventListener('focusin', sync);
        document.addEventListener('focusout', sync);
        return () => {
            document.removeEventListener('focusin', sync);
            document.removeEventListener('focusout', sync);
        };
    }, [enabled]);
    const chordsEnabled = enabled && !inputFocused;

    // `*` and then a key within CHORD_TIMEOUT_MS sets the selection, as Gmail's `* a` does; the single keys a tail
    // shadows check starTail. Refs give the listener the current rows without registering it again each render.
    const orderedRef = useRef(orderedEmails);
    orderedRef.current = orderedEmails;
    const selectionRef = useRef(selection);
    selectionRef.current = selection;
    const starTail = useRef(false);
    const lastStarAt = useRef(0);
    useEffect(() => {
        if (!chordsEnabled) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === '*') {
                lastStarAt.current = Date.now();
                starTail.current = false;
                return;
            }
            starTail.current = Date.now() - lastStarAt.current <= CHORD_TIMEOUT_MS;
            lastStarAt.current = 0; // only the key immediately after a `*` is a tail
            if (!starTail.current) return;
            const sel = selectionRef.current;
            const rows = orderedRef.current;
            switch (e.key.toLowerCase()) {
                case 'a':
                    sel.setSelection(rows.map((m) => m.id));
                    break;
                case 'n':
                    sel.clearSelection();
                    break;
                case 'r':
                    sel.setSelection(rows.filter((m) => m.isRead).map((m) => m.id));
                    break;
                case 'u':
                    sel.setSelection(rows.filter((m) => !m.isRead).map((m) => m.id));
                    break;
                case 's':
                    sel.setSelection(rows.filter((m) => m.isFlagged).map((m) => m.id));
                    break;
                case 't':
                    sel.setSelection(rows.filter((m) => !m.isFlagged).map((m) => m.id));
                    break;
            }
        };
        document.addEventListener('keydown', onKeyDown, true);
        return () => document.removeEventListener('keydown', onKeyDown, true);
    }, [chordsEnabled]);

    // Recomputed each render; useHotkey re-syncs its callbacks, so none reads a stale value.
    const open = !!openEmailId && !isComposing;
    const cursorId = cursorIndex >= 0 && cursorIndex < orderedEmails.length ? orderedEmails[cursorIndex].id : undefined;
    // `o` and `x` move independently, so a one-row selection can name a different message than the open one.
    const selectedRows = selection.selectedItems;
    const selectionIsOpenOnly = selectedRows.length === 1 && selectedRows[0].id === openEmailId;
    const openWins = open && (selectedRows.length === 0 || selectionIsOpenOnly);

    // Letters register uppercase, and the matcher ignores case, so 'J' fires on j.

    useHotkey(
        'J',
        () => {
            if (orderedEmails.length > 0) {
                setCursorIndex(cursorIndex < 0 ? 0 : Math.min(cursorIndex + 1, orderedEmails.length - 1));
            }
        },
        { enabled },
    );
    useHotkey(
        'K',
        () => {
            if (orderedEmails.length > 0) setCursorIndex(cursorIndex < 0 ? 0 : Math.max(cursorIndex - 1, 0));
        },
        { enabled },
    );
    useHotkey(
        'O',
        () => {
            if (cursorIndex >= 0 && cursorIndex < orderedEmails.length) onRowClick(orderedEmails[cursorIndex].id);
        },
        { enabled },
    );
    useHotkey(
        'U',
        () => {
            if (starTail.current) return;
            closeDetail();
        },
        { enabled },
    );
    useHotkey(
        'X',
        () => {
            if (cursorIndex >= 0 && cursorIndex < orderedEmails.length) selection.toggle(orderedEmails[cursorIndex].id);
        },
        { enabled },
    );
    useHotkey('C', () => onCompose(), { enabled });
    useHotkey('/', () => focusSearch(), { enabled });
    // A RawHotkey, since '?' sits on another key per layout. It stays on while the help, itself a dialog, is open, so
    // a second `?` closes it.
    useHotkey({ key: '?', shift: true }, () => openHelp(), {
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
            if (action === 'archive') archiveEmailsByIds(ids);
            else if (action === 'spam') reportSpamByIds(ids);
            else deleteEmailsByIds(ids);
            selection.clearSelection();
            return;
        }
        if (cursorId) {
            // The neighbor is picked before the row goes.
            const nextId = orderedEmails[cursorIndex + 1]?.id ?? orderedEmails[cursorIndex - 1]?.id;
            if (action === 'delete') {
                if (requestDeleteById(cursorId)) setCursorById(nextId);
            } else {
                setCursorById(nextId);
                moveEmailByIdOnly(cursorId, action);
            }
        }
    };
    useHotkey('E', () => runDestructive('archive'), { enabled });
    // RawHotkeys: '#' is Shift+3 and '!' is Shift+1.
    useHotkey({ key: '#', shift: true }, () => runDestructive('delete'), { enabled });
    useHotkey({ key: '!', shift: true }, () => runDestructive('spam'), { enabled });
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
        if (open && openEmailId) {
            const idx = orderedEmails.findIndex((e) => e.id === openEmailId);
            // An open email missing from the list goes back to the list, not to the top row.
            const neighborId = idx < 0 ? undefined : orderedEmails[idx + delta]?.id;
            moveEmailByIdOnly(openEmailId, 'archive');
            if (neighborId) onRowClick(neighborId);
            else closeDetail();
            return;
        }
        if (cursorIndex >= 0 && cursorIndex < orderedEmails.length) {
            const id = orderedEmails[cursorIndex].id;
            setCursorById(orderedEmails[cursorIndex + delta]?.id);
            moveEmailByIdOnly(id, 'archive');
        }
    };
    useHotkey(']', () => archiveAndAdvance('newer'), { enabled });
    useHotkey('[', () => archiveAndAdvance('older'), { enabled });

    // It acts on the list's row, since the open message's flags can be stale.
    const toggleFlag = () => {
        if (openWins && openEmailId) {
            const row = orderedEmails.find((e) => e.id === openEmailId);
            if (row) setFlaggedByIds([row], !row.isFlagged);
            return;
        }
        if (selectedRows.length > 0) {
            // One direction for the batch, so one Undoable covers it: flag all if any is unflagged.
            const flagged = selectedRows.some((e) => !e.isFlagged);
            setFlaggedByIds(selectedRows, flagged);
            return;
        }
        if (cursorId) {
            const row = orderedEmails.find((e) => e.id === cursorId);
            if (row) setFlaggedByIds([row], !row.isFlagged);
        }
    };
    useHotkey(
        'S',
        () => {
            if (starTail.current) return;
            toggleFlag();
        },
        { enabled },
    );

    // It acts on the list's row, since the open message's flags can be stale.
    const setRead = (isRead: boolean) => {
        if (openWins && openEmailId) {
            const row = orderedEmails.find((e) => e.id === openEmailId);
            if (row) setReadByIds([row], isRead);
            return;
        }
        if (selectedRows.length > 0) {
            setReadByIds(selectedRows, isRead);
            return;
        }
        if (cursorId) {
            const row = orderedEmails.find((e) => e.id === cursorId);
            if (row) setReadByIds([row], isRead);
        }
    };
    useHotkey({ key: 'I', shift: true }, () => setRead(true), { enabled });
    useHotkey({ key: 'U', shift: true }, () => setRead(false), { enabled });

    useHotkey('Z', () => undoLast(), { enabled });
    // The platform's undo key works without the opt-in, as Delete does. A text field keeps its own undo, which the
    // library would otherwise take for a Mod key.
    useHotkey(UNDO_HOTKEY, () => undoLast(), { enabled: platformKeysEnabled, target: surfaceRef, ignoreInputs: true });

    const reply = (handler: (emailId: string) => void) => {
        const id = open && openEmailId ? openEmailId : cursorId;
        if (id) handler(id);
    };
    useHotkey(
        'R',
        () => {
            if (starTail.current) return;
            reply(onReply);
        },
        { enabled },
    );
    useHotkey(
        'A',
        () => {
            if (starTail.current) return;
            reply(onReplyAll);
        },
        { enabled },
    );
    useHotkey('F', () => reply(onForward), { enabled });

    useHotkeySequence(SEQ_JUMP_INBOX, () => navigateToMailbox(mailboxRouteSegment(MAILBOX_INBOX)), {
        enabled: chordsEnabled,
        timeout: CHORD_TIMEOUT_MS,
    });
    useHotkeySequence(SEQ_JUMP_SENT, () => navigateToMailbox(mailboxRouteSegment(MAILBOX_SENT)), {
        enabled: chordsEnabled,
        timeout: CHORD_TIMEOUT_MS,
    });
    useHotkeySequence(SEQ_JUMP_DRAFTS, () => navigateToMailbox(mailboxRouteSegment(MAILBOX_DRAFTS)), {
        enabled: chordsEnabled,
        timeout: CHORD_TIMEOUT_MS,
    });
}
