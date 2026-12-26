import { matchesKeyboardEvent } from '@tanstack/react-hotkeys';
import { REDO_ALT_HOTKEY, REDO_HOTKEY, UNDO_HOTKEY } from '@workspace/lib/constants/hotkeys';

// ⌘Z or Ctrl+Z is undo; ⇧⌘Z, ⇧Ctrl+Z, ⌘Y or Ctrl+Y is redo, each with the platform's own modifier and also on a
// non-Latin layout. For a field outside the editor that hands the key to the document's history instead of the
// browser's own field undo. The matcher needs the browser's event, so a React handler passes `e.nativeEvent`.
export function undoChord(e: KeyboardEvent): 'undo' | 'redo' | null {
    if (matchesKeyboardEvent(e, UNDO_HOTKEY)) return 'undo';
    if (matchesKeyboardEvent(e, REDO_HOTKEY) || matchesKeyboardEvent(e, REDO_ALT_HOTKEY)) return 'redo';
    return null;
}
