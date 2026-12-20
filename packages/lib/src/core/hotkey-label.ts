// A hotkey as the interface shows it, such as ⇧⌘Z on a Mac and Ctrl+Shift+Z elsewhere. Text that names a
// key, such as a menu row or a tooltip, takes it from here, so the key reads the same in each.

import type { HotkeyChord } from '@tanstack/react-hotkeys';
import { detectPlatform, formatForDisplay } from '@tanstack/react-hotkeys';

// The library puts a space between a Mac's symbols, and macOS writes none.
export function hotkeyLabel(hotkey: HotkeyChord): string {
    return formatForDisplay(hotkey, { separatorToken: detectPlatform() === 'mac' ? '' : '+' });
}
