// Binds undo and redo to a Yjs UndoManager anywhere on the page, for as long as the caller says the user may write. A
// canvas or a Stickies board has no other undo. An editor whose own keymap undoes, such as Docs, has these keys for when
// the focus is elsewhere on its page, and its options keep one press from undoing twice.

import type { UseHotkeyOptions } from '@tanstack/react-hotkeys';
import { useHotkey } from '@tanstack/react-hotkeys';
import { REDO_ALT_HOTKEY, REDO_HOTKEY, UNDO_HOTKEY } from '@workspace/lib/constants/hotkeys';
import type * as Y from 'yjs';

export function useYjsUndoHotkeys(
    undoManager: Y.UndoManager | null,
    canWrite: boolean,
    options?: Pick<UseHotkeyOptions, 'ignoreInputs' | 'ignoreDefaultPrevented'>,
): void {
    const enabled = canWrite && !!undoManager;
    useHotkey(UNDO_HOTKEY, () => undoManager?.undo(), { ...options, enabled });
    useHotkey({ default: REDO_HOTKEY, alternates: [REDO_ALT_HOTKEY] }, () => undoManager?.redo(), {
        ...options,
        enabled,
    });
}
