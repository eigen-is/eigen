// A paste from a menu row: it has no paste event, so pasteFromClipboard reads the clipboard and hands the Workbook's
// paste what a ⌘V would have had. The open cell editor takes its own paste, so none of it comes here.

import { formatForDisplay } from '@tanstack/react-hotkeys';
import { toast } from 'sonner';
import { SHEET_HOTKEYS } from './keyboard';

// A menu row has no paste event, so it reads the clipboard itself and hands the paste what a ⌘V would have had. Where
// the browser refuses the read, or has no such read, it says to press the key, as Google Sheets does.
export async function pasteFromClipboard(paste: (clipboardData: DataTransfer) => void) {
    const clipboardData = new DataTransfer();
    try {
        for (const item of await navigator.clipboard.read()) {
            for (const type of item.types) {
                const blob = await item.getType(type);
                if (type === 'text/html' || type === 'text/plain') clipboardData.setData(type, await blob.text());
                else if (type.startsWith('image/')) clipboardData.items.add(new File([blob], 'image', { type }));
            }
        }
    } catch {
        toast.error(`Your browser blocks Paste from a menu. Press ${formatForDisplay(SHEET_HOTKEYS.paste)} instead.`);
        return;
    }
    paste(clipboardData);
}
