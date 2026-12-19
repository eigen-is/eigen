// A hotkey as the interface shows it, such as ⇧⌘Z on a Mac and Ctrl+Shift+Z elsewhere. Every menu row, tooltip and
// toast that names a key goes through it, so one key reads the same everywhere.

import type { HotkeyChord } from '@tanstack/react-hotkeys';
import { detectPlatform, formatForDisplay } from '@tanstack/react-hotkeys';

// The library puts a space between a Mac's symbols, and macOS writes none.
export function hotkeyLabel(hotkey: HotkeyChord): string {
    return formatForDisplay(hotkey, { separatorToken: detectPlatform() === 'mac' ? '' : '+' });
}
