import { describe, expect, test } from 'bun:test';
import { undoChord } from '@workspace/ui/lib/undoChord';
import { installHappyDom } from '../happy-dom';

installHappyDom();

// The shortcut modifier: ⌘ on a Mac, Ctrl elsewhere, as the hotkey matcher reads the platform.
const isMac = /mac/i.test(`${navigator.platform} ${navigator.userAgent}`);
const MOD = { ctrlKey: !isMac, metaKey: isMac };
const OTHER_MOD = { ctrlKey: isMac, metaKey: !isMac };

const press = (init: KeyboardEventInit) => undoChord(new KeyboardEvent('keydown', init));

describe('undoChord', () => {
    for (const { layout, z, y } of [
        { layout: 'a Latin', z: 'z', y: 'y' },
        { layout: 'a Russian', z: 'я', y: 'н' },
    ]) {
        test(`reads undo and both redo keys on ${layout} layout`, () => {
            expect(press({ key: z, code: 'KeyZ', ...MOD })).toBe('undo');
            expect(press({ key: z.toUpperCase(), code: 'KeyZ', shiftKey: true, ...MOD })).toBe('redo');
            expect(press({ key: y, code: 'KeyY', ...MOD })).toBe('redo');
        });
    }

    test('follows the letter, not the position, on a German layout', () => {
        expect(press({ key: 'z', code: 'KeyY', ...MOD })).toBe('undo');
        expect(press({ key: 'y', code: 'KeyZ', ...MOD })).toBe('redo');
    });

    test("leaves the keys alone without the platform's own modifier", () => {
        expect(press({ key: 'z', code: 'KeyZ' })).toBeNull();
        expect(press({ key: 'z', code: 'KeyZ', ...OTHER_MOD })).toBeNull();
        expect(press({ key: 'a', code: 'KeyA', ...MOD })).toBeNull();
    });
});
