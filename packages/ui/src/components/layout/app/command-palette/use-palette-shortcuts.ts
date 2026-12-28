// Opens and closes the command palette on Mod+K, from anywhere on the page, a text field included. The app shell's
// palette runner calls it, for a signed-in user only.

import { useHotkey } from '@tanstack/react-hotkeys';
import { useCommandPalette } from '@workspace/lib/command-palette';

export function usePaletteShortcuts(): void {
    const { setOpen } = useCommandPalette();
    useHotkey('Mod+K', () => setOpen((open) => !open));
}
