// Binds undo and redo to a Yjs UndoManager for an editor without its own keymap, such as a canvas or a Stickies
// board. The keys work anywhere on the page, for as long as the caller says the user may write.

import { useHotkey } from '@tanstack/react-hotkeys';
import { REDO_ALT_HOTKEY, REDO_HOTKEY, UNDO_HOTKEY } from '@workspace/lib/constants/hotkeys';
import type * as Y from 'yjs';

export function useYjsUndoHotkeys(undoManager: Y.UndoManager | null, canWrite: boolean): void {
    const enabled = canWrite && !!undoManager;
    useHotkey(UNDO_HOTKEY, () => undoManager?.undo(), { enabled });
    useHotkey({ default: REDO_HOTKEY, alternates: [REDO_ALT_HOTKEY] }, () => undoManager?.redo(), { enabled });
}
