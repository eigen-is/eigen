// ⌘[ and ⌘] step the selection back and forward, and Shift sends it all the way, though Shift makes a US bracket key
// type a brace. The keys go by their place on the keyboard, so a layout without brackets there has them too. A text
// field keeps them, and nothing happens while the host has them off.
import { afterEach, expect, test } from 'bun:test';
import type { ZOp } from '@workspace/lib/vector';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const { detectPlatform } = await import('@tanstack/react-hotkeys');
const { useZOrderHotkeys } = await import('../../../components/properties-panel');

const applied: ZOp[] = [];
let unmount = async () => {};
afterEach(async () => {
    applied.length = 0;
    await unmount();
});

async function mount(enabled = true) {
    function Host() {
        useZOrderHotkeys(enabled, (op) => applied.push(op));
        return createElement('input');
    }
    ({ unmount } = await renderInDocument(createElement(Host)));
}

const mod = detectPlatform() === 'mac' ? { metaKey: true } : { ctrlKey: true };
const press = (key: string, code: string, shiftKey = false) =>
    act(async () => {
        const target = document.activeElement ?? document.body;
        target.dispatchEvent(new KeyboardEvent('keydown', { key, code, shiftKey, ...mod, bubbles: true }));
    });

test.each([
    ['[', 'BracketLeft', false, 'backward'],
    [']', 'BracketRight', false, 'forward'],
    ['{', 'BracketLeft', true, 'toBack'],
    ['}', 'BracketRight', true, 'toFront'],
    ['ü', 'BracketLeft', false, 'backward'],
    ['Ü', 'BracketLeft', true, 'toBack'],
] as const)('%s on %s, Shift %j, sends the selection %s once', async (key, code, shift, op) => {
    await mount();
    await press(key, code, shift);
    expect(applied).toEqual([op]);
});

test('a text field keeps the keys', async () => {
    await mount();
    const field = document.querySelector('input');
    field?.focus();
    await press('[', 'BracketLeft');
    expect(applied).toEqual([]);
    field?.blur();
    await press('[', 'BracketLeft');
    expect(applied).toEqual(['backward']);
});

test('the keys do nothing while the host has them off', async () => {
    await mount(false);
    await press('[', 'BracketLeft');
    expect(applied).toEqual([]);
});
