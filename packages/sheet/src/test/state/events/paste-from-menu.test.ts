// A menu row has no paste event, so pasteFromClipboard reads the clipboard itself and hands the paste what a ⌘V would
// have had. Where the browser refuses the read, the row pastes nothing and says to press the key, as Google Sheets does.

import { afterAll, afterEach, describe, expect, spyOn, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { toast } = await import('sonner');
const { pasteFromClipboard } = await import('../../../state/events/paste');

const toastError = spyOn(toast, 'error');
// The spy goes when the file ends, so a later file's spy starts with no calls of this one's.
afterAll(() => toastError.mockRestore());
afterEach(() => toastError.mockClear());

// A clipboard that holds one item of these types and texts.
const clipboardItem = (held: Record<string, string>): ClipboardItem => ({
    presentationStyle: 'unspecified',
    types: Object.keys(held),
    getType: async (type: string) => new Blob([held[type]], { type }),
});

describe('a paste from a menu row', () => {
    test('a refused read pastes nothing and says to press the key', async () => {
        const read = spyOn(navigator.clipboard, 'read').mockRejectedValue(
            new DOMException('Denied', 'NotAllowedError'),
        );
        const pasted: DataTransfer[] = [];
        await pasteFromClipboard((data) => pasted.push(data));
        expect(pasted).toEqual([]);
        expect(toastError).toHaveBeenCalledTimes(1);
        expect(String(toastError.mock.calls[0][0])).toStartWith('Your browser blocks Paste from a menu. Press ');
        read.mockRestore();
    });

    test('a read the browser allows hands the paste its html and text', async () => {
        const item = clipboardItem({ 'text/html': '<b>1</b>', 'text/plain': '1' });
        const read = spyOn(navigator.clipboard, 'read').mockResolvedValue([item]);
        const pasted: DataTransfer[] = [];
        await pasteFromClipboard((data) => pasted.push(data));
        expect(pasted.map((data) => [data.getData('text/html'), data.getData('text/plain')])).toEqual([
            ['<b>1</b>', '1'],
        ]);
        expect(toastError).not.toHaveBeenCalled();
        read.mockRestore();
    });
});
