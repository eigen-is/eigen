// Reads undo or redo from a key pressed in a field outside the editor, such as a panel's or the find bar's, which then
// runs the document's history instead of the browser's undo of the typing. It matches the keys every editor binds, so a
// field and the page agree on each platform and keyboard layout.

import { matchesKeyboardEvent } from '@tanstack/react-hotkeys';
import { REDO_ALT_HOTKEY, REDO_HOTKEY, UNDO_HOTKEY } from '@workspace/lib/constants/hotkeys';

export function undoChord(e: KeyboardEvent): 'undo' | 'redo' | null {
    if (matchesKeyboardEvent(e, UNDO_HOTKEY)) return 'undo';
    if (matchesKeyboardEvent(e, REDO_HOTKEY) || matchesKeyboardEvent(e, REDO_ALT_HOTKEY)) return 'redo';
    return null;
}
