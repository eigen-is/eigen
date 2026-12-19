// A hotkey's label reads as its platform writes it: a Mac's symbols with no space between them, and key names joined by
// a plus elsewhere. A key named by its place on the keyboard shows the character it types.
import { afterAll, expect, test } from 'bun:test';
import { hotkeyLabel } from '../../core/hotkey-label';

const realNavigator = globalThis.navigator;
const setNavigator = (value: object) => Object.defineProperty(globalThis, 'navigator', { value, configurable: true });
afterAll(() => setNavigator(realNavigator));

test.each([
    ['Mod+Z', '⌘Z', 'Ctrl+Z'],
    ['Mod+Shift+Z', '⇧⌘Z', 'Ctrl+Shift+Z'],
    ['Mod+Alt+M', '⌥⌘M', 'Ctrl+Alt+M'],
    ['Mod+\\', '⌘\\', 'Ctrl+\\'],
    ['Mod+[BracketRight]', '⌘]', 'Ctrl+]'],
    ['Mod+Shift+[Period]', '⇧⌘.', 'Ctrl+Shift+.'],
] as const)('%s reads %s on a Mac and %s on Windows', (hotkey, mac, windows) => {
    setNavigator({ platform: 'MacIntel', userAgent: 'Mozilla/5.0 (Macintosh)' });
    expect(hotkeyLabel(hotkey)).toBe(mac);
    setNavigator({ platform: 'Win32', userAgent: 'Mozilla/5.0 (Windows NT 10.0)' });
    expect(hotkeyLabel(hotkey)).toBe(windows);
});
